import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createMockProvider } from '../src/ai/mock.js'
import { USER, USER_B, VALID_TOKEN, VALID_TOKEN_B, buildApp, fixture } from './helpers.js'

const auth = { Authorization: `Bearer ${VALID_TOKEN}` }
const authB = { Authorization: `Bearer ${VALID_TOKEN_B}` }

// mock AI가 돌려주는 정상 결과 (가진 옷 2장 기준)를 그대로 저장 요청에 쓴다.
async function okResult(ownedCount = 2) {
  const images = Array.from({ length: 1 + ownedCount }, (_, i) => ({
    role: i === 0 ? 'target' : 'owned',
    buffer: Buffer.alloc(0),
    mimeType: 'image/jpeg',
    originalName: `p${i}.jpg`,
  })) as never
  return (await createMockProvider({ delayMs: 0 }).analyzeOutfit(images)) as Record<string, unknown>
}

function saveReq(app: Parameters<typeof request>[0], result: unknown, headers = auth) {
  return request(app)
    .post('/api/saved')
    .set(headers)
    .field('result', typeof result === 'string' ? result : JSON.stringify(result))
    .attach('target', fixture('target.jpg'), 'target.jpg')
    .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    .attach('owned', fixture('owned-skirt.webp'), 'owned-skirt.webp')
}

describe('저장 API 정상 흐름', () => {
  it('저장 → 목록 → 상세 → 삭제 (Storage 사진도 삭제)', async () => {
    const { app, fake } = buildApp()
    const result = await okResult()

    // 저장
    const saved = await saveReq(app, result)
    expect(saved.status).toBe(201)
    const id = saved.body.id as string
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(saved.body.score).toBe(78)
    expect(saved.body.result).toEqual(result)
    expect(saved.body.targetImageUrl).toContain(`${USER.id}/saved/${id}/target.jpg`)
    expect(saved.body.ownedImageUrls).toHaveLength(2)
    // Storage 경로 규칙 {user_id}/saved/{saved_id}/ + 형식에 맞는 확장자
    expect([...fake.store.objects.keys()].sort()).toEqual(
      [
        `${USER.id}/saved/${id}/owned-1.png`,
        `${USER.id}/saved/${id}/owned-2.webp`,
        `${USER.id}/saved/${id}/target.jpg`,
      ].sort(),
    )
    expect(fake.store.objects.get(`${USER.id}/saved/${id}/owned-1.png`)?.contentType).toBe('image/png')

    // 목록
    const list = await request(app).get('/api/saved').set(auth)
    expect(list.status).toBe(200)
    expect(list.body.items).toHaveLength(1)
    expect(list.body.items[0]).toMatchObject({ id, score: 78, summary: result.summary })
    expect(list.body.items[0].thumbnailUrl).toContain('target.jpg')
    expect(typeof list.body.items[0].createdAt).toBe('string')

    // 상세
    const detail = await request(app).get(`/api/saved/${id}`).set(auth)
    expect(detail.status).toBe(200)
    expect(detail.body.result).toEqual(result)
    expect(detail.body.ownedImageUrls).toHaveLength(2)

    // 삭제
    const del = await request(app).delete(`/api/saved/${id}`).set(auth)
    expect(del.status).toBe(204)
    expect(fake.store.objects.size).toBe(0)
    expect((await request(app).get(`/api/saved/${id}`).set(auth)).status).toBe(404)
    expect((await request(app).get('/api/saved').set(auth)).body.items).toEqual([])
    expect((await request(app).delete(`/api/saved/${id}`).set(auth)).status).toBe(404)
  })

  it('목록은 최신순', async () => {
    const { app } = buildApp()
    const result = await okResult()
    const first = await saveReq(app, result)
    const second = await saveReq(app, result)
    const list = await request(app).get('/api/saved').set(auth)
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([second.body.id, first.body.id])
  })

  it('저장은 AI · 하루 횟수를 쓰지 않음', async () => {
    const ai = { name: 'spy', analyzeOutfit: vi.fn() }
    const { app, fake } = buildApp({ ai })
    const res = await saveReq(app, await okResult())
    expect(res.status).toBe(201)
    expect(ai.analyzeOutfit).not.toHaveBeenCalled()
    expect(fake.state.consumeCalls).toBe(0)
  })
})

describe('저장 API 입력 검사', () => {
  it.each([
    ['점수 150', (r: Record<string, unknown>) => ({ ...r, score: 150 })],
    ['세부 점수 -1', (r: Record<string, unknown>) => ({ ...r, sub_scores: { color: -1, style: 50, balance: 50 } })],
    ['recognized=false', (r: Record<string, unknown>) => ({ ...r, recognized: false })],
    ['모르는 필드', (r: Record<string, unknown>) => ({ ...r, hacked: true })],
    ['평가 필드 없음', (r: Record<string, unknown>) => ({ ...r, summary: null })],
    ['사진 수와 image_checks 불일치', (r: Record<string, unknown>) => ({ ...r, image_checks: (r.image_checks as unknown[]).slice(0, 2) })],
    ['없는 사진을 가리키는 최적 조합', (r: Record<string, unknown>) => ({ ...r, best_combination: { owned_indexes: [3], reason: '이유' } })],
    ['아주 긴 글', (r: Record<string, unknown>) => ({ ...r, summary: 'a'.repeat(501) })],
  ])('%s → 400, 아무것도 저장 안 함', async (_name, mutate) => {
    const { app, fake } = buildApp()
    const res = await saveReq(app, mutate(await okResult()))
    expect(res.status).toBe(400)
    expect(typeof res.body.error).toBe('string')
    expect(fake.store.objects.size).toBe(0)
    expect(fake.store.saved).toHaveLength(0)
  })

  it('인식 실패 결과(ok 아닌 사진) → 400', async () => {
    const { app, fake } = buildApp()
    const r = await okResult()
    const checks = (r.image_checks as { index: number; status: string; item: string | null }[]).map((c) =>
      c.index === 1 ? { ...c, status: 'top_and_bottom', item: null } : c,
    )
    const res = await saveReq(app, { ...r, image_checks: checks })
    expect(res.status).toBe(400)
    expect(fake.store.saved).toHaveLength(0)
  })

  it('JSON이 아닌 result · result 없음 → 400', async () => {
    const { app } = buildApp()
    expect((await saveReq(app, '{not json')).status).toBe(400)
    const noResult = await request(app)
      .post('/api/saved')
      .set(auth)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(noResult.status).toBe(400)
  })

  it('<script>가 든 글은 그대로 문자열로만 저장 (실행 코드로 바꾸지 않음)', async () => {
    const { app } = buildApp()
    const r = { ...(await okResult()), summary: '<script>alert(1)</script>' }
    const res = await saveReq(app, r)
    expect(res.status).toBe(201)
    expect(res.body.result.summary).toBe('<script>alert(1)</script>')
    expect(res.headers['content-type']).toMatch(/application\/json/)
  })

  it('사진 검사도 다시 함: 확장자만 jpg인 텍스트 파일 → 400', async () => {
    const { app, fake } = buildApp()
    const res = await request(app)
      .post('/api/saved')
      .set(auth)
      .field('result', JSON.stringify(await okResult(1)))
      .attach('target', fixture('not-image.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(res.status).toBe(400)
    expect(fake.store.objects.size).toBe(0)
  })

  it('가진 옷 4장 · 6MB 사진 → 400', async () => {
    const { app } = buildApp()
    const result = JSON.stringify(await okResult(3))
    let req = request(app).post('/api/saved').set(auth).field('result', result).attach('target', fixture('target.jpg'), 't.jpg')
    for (let i = 0; i < 4; i++) req = req.attach('owned', fixture('owned-pants.png'), `o${i}.png`)
    expect((await req).status).toBe(400)

    const big = Buffer.concat([fixture('target.jpg'), Buffer.alloc(6 * 1024 * 1024)])
    const res = await request(app)
      .post('/api/saved')
      .set(auth)
      .field('result', JSON.stringify(await okResult(1)))
      .attach('target', big, 'big.jpg')
      .attach('owned', fixture('owned-pants.png'), 'o.png')
    expect(res.status).toBe(400)
  })

  it('토큰 없이 → 401', async () => {
    const { app } = buildApp()
    expect((await request(app).get('/api/saved')).status).toBe(401)
    expect((await request(app).post('/api/saved')).status).toBe(401)
  })
})

describe('저장 중 실패하면 정리', () => {
  it('두 번째 사진 업로드 실패 → 500, 먼저 올린 사진 삭제', async () => {
    const { app, fake } = buildApp()
    fake.store.failUploadAt = 2
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await saveReq(app, await okResult())
    err.mockRestore()
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: expect.any(String) })
    expect(fake.store.objects.size).toBe(0)
    expect(fake.store.saved).toHaveLength(0)
  })

  it('DB 추가 실패 → 500, 올린 사진 모두 삭제', async () => {
    const { app, fake } = buildApp()
    fake.store.failInsert = true
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await saveReq(app, await okResult())
    err.mockRestore()
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toMatch(/fake|insert/)
    expect(fake.store.objects.size).toBe(0)
  })
})

describe('다른 사용자 접근 차단', () => {
  it('B는 A의 항목을 목록 · 상세 · 삭제 모두 못 함 (404)', async () => {
    const { app, fake } = buildApp()
    const saved = await saveReq(app, await okResult())
    const id = saved.body.id as string

    expect((await request(app).get('/api/saved').set(authB)).body.items).toEqual([])
    const get = await request(app).get(`/api/saved/${id}`).set(authB)
    expect(get.status).toBe(404)
    expect(JSON.stringify(get.body)).not.toContain(USER.id)
    expect((await request(app).delete(`/api/saved/${id}`).set(authB)).status).toBe(404)

    // A의 항목과 사진은 그대로
    expect(fake.store.saved).toHaveLength(1)
    expect(fake.store.objects.size).toBe(3)
    expect((await request(app).get(`/api/saved/${id}`).set(auth)).status).toBe(200)
  })

  it('B가 저장하면 B 폴더에 저장되고 A 목록엔 안 보임', async () => {
    const { app, fake } = buildApp()
    const res = await saveReq(app, await okResult(), authB)
    expect(res.status).toBe(201)
    expect([...fake.store.objects.keys()].every((k) => k.startsWith(`${USER_B.id}/saved/`))).toBe(true)
    expect((await request(app).get('/api/saved').set(auth)).body.items).toEqual([])
  })
})

describe('이상한 id', () => {
  it.each(['abc', "1' OR 1=1", '../../etc', '11111111-1111-4111-8111-11111111111g'])('%s → 404, 500 아님', async (id) => {
    const { app } = buildApp()
    const res = await request(app).get(`/api/saved/${encodeURIComponent(id)}`).set(auth)
    expect(res.status).toBe(404)
    expect(typeof res.body.error).toBe('string')
    expect((await request(app).delete(`/api/saved/${encodeURIComponent(id)}`).set(auth)).status).toBe(404)
  })
})
