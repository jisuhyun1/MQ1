import { randomUUID } from 'node:crypto'
import { Router, type Request } from 'express'
import { AiResponseError, validateAnalysisResult, type AnalysisResult } from '../ai/schema.js'
import { HttpError } from '../lib/httpError.js'
import type { SavedRow, UserData } from '../lib/userData.js'
import { getAuth } from '../middleware/auth.js'
import { EXT_BY_MIME, collectAnalyzeImages, savedUpload } from '../middleware/upload.js'

/**
 * 저장 API (기술명세서 7).
 * - POST   /api/saved      multipart: target 1, owned 1~3, result(JSON 문자열) → 저장된 항목
 * - GET    /api/saved      → { items: [{ id, score, summary, createdAt, thumbnailUrl }] } (최신순)
 * - GET    /api/saved/:id  → 저장된 항목 { id, score, result, createdAt, targetImageUrl, ownedImageUrls }
 * - DELETE /api/saved/:id  → 204 (Storage 사진도 삭제)
 * 사진은 Storage `{user_id}/saved/{saved_id}/` 에 올리고, 서명 URL(1시간)로만 보여 준다.
 * 남의 항목이나 없는 항목, 형식이 틀린 id는 모두 404 (존재 여부를 알려 주지 않는다).
 */
export const SIGNED_URL_TTL_SEC = 60 * 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOT_FOUND = '저장한 코디를 찾을 수 없습니다.'
const BAD_RESULT = '저장할 결과가 올바르지 않습니다. 다시 분석해 주세요.'

function parseResult(raw: unknown, imageCount: number): AnalysisResult & { recognized: true; score: number } {
  if (typeof raw !== 'string' || raw.length === 0) throw new HttpError(400, BAD_RESULT)
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new HttpError(400, BAD_RESULT)
  }
  let result: AnalysisResult
  try {
    result = validateAnalysisResult(json, imageCount)
  } catch (err) {
    if (err instanceof AiResponseError) throw new HttpError(400, BAD_RESULT)
    throw err
  }
  // 인식 실패 결과는 저장하지 않는다 (점수가 없음).
  if (!result.recognized || result.score === null) throw new HttpError(400, '인식에 실패한 결과는 저장할 수 없습니다.')
  return result as AnalysisResult & { recognized: true; score: number }
}

function savedId(req: Request): string {
  const id = String(req.params.id ?? '')
  if (!UUID.test(id)) throw new HttpError(404, NOT_FOUND)
  return id.toLowerCase()
}

async function toDetail(userData: UserData, row: SavedRow) {
  const paths = [row.target_image_path, ...row.owned_image_paths]
  const urls = await userData.createSignedUrls(paths, SIGNED_URL_TTL_SEC)
  return {
    id: row.id,
    score: row.score,
    result: row.result,
    createdAt: row.created_at,
    targetImageUrl: urls[0] ?? null,
    ownedImageUrls: urls.slice(1),
  }
}

export function savedRouter() {
  const router = Router()

  router.post('/saved', savedUpload, async (req, res) => {
    const { user, userData } = getAuth(req)
    const images = collectAnalyzeImages(req.files as Record<string, Express.Multer.File[]> | undefined)
    const result = parseResult((req.body as Record<string, unknown> | undefined)?.result, images.length)

    const id = randomUUID()
    const folder = `${user.id}/saved/${id}`
    const paths = images.map((img, i) =>
      i === 0 ? `${folder}/target.${EXT_BY_MIME[img.mimeType]}` : `${folder}/owned-${i}.${EXT_BY_MIME[img.mimeType]}`,
    )

    const uploaded: string[] = []
    let row: SavedRow
    try {
      for (const [i, img] of images.entries()) {
        await userData.uploadImage(paths[i]!, img.buffer, img.mimeType)
        uploaded.push(paths[i]!)
      }
      row = await userData.insertSaved({
        id,
        score: result.score,
        result,
        target_image_path: paths[0]!,
        owned_image_paths: paths.slice(1),
      })
    } catch (err) {
      // 중간에 실패하면 이미 올린 사진을 지워 Storage에 찌꺼기를 남기지 않는다.
      console.error('[saved] save failed, cleaning up:', err)
      await userData.removeImages(uploaded).catch((e: unknown) => console.error('[saved] cleanup failed:', e))
      throw new HttpError(500, '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    }

    res.status(201).json(await toDetail(userData, row))
  })

  router.get('/saved', async (req, res) => {
    const { userData } = getAuth(req)
    const rows = await userData.listSaved()
    const thumbs = await userData.createSignedUrls(
      rows.map((r) => r.target_image_path),
      SIGNED_URL_TTL_SEC,
    )
    res.json({
      items: rows.map((r, i) => ({
        id: r.id,
        score: r.score,
        summary: (r.result as { summary?: unknown } | null)?.summary ?? null,
        createdAt: r.created_at,
        thumbnailUrl: thumbs[i] ?? null,
      })),
    })
  })

  router.get('/saved/:id', async (req, res) => {
    const { userData } = getAuth(req)
    const row = await userData.getSaved(savedId(req))
    if (!row) throw new HttpError(404, NOT_FOUND)
    res.json(await toDetail(userData, row))
  })

  router.delete('/saved/:id', async (req, res) => {
    const { userData } = getAuth(req)
    const row = await userData.deleteSaved(savedId(req))
    if (!row) throw new HttpError(404, NOT_FOUND)
    // 행을 지운 뒤 사진도 지운다. 사진 삭제가 실패해도 사용자에게는 삭제 완료로 응답하고 서버 로그에 남긴다.
    await userData
      .removeImages([row.target_image_path, ...row.owned_image_paths])
      .catch((e: unknown) => console.error('[saved] image remove failed:', e))
    res.status(204).end()
  })

  return router
}
