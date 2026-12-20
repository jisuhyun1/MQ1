import { Router } from 'express'
import type { AiProvider } from '../ai/provider.js'
import { AiResponseError, validateAnalysisResult } from '../ai/schema.js'
import { HttpError } from '../lib/httpError.js'
import { getAuth } from '../middleware/auth.js'
import { analyzeUpload, collectAnalyzeImages } from '../middleware/upload.js'

/**
 * POST /api/analyze (multipart: target 1장, owned 1~3장)
 * → { result: AI 결과(기술명세서 7.1), remainingAnalyses }
 * 사진은 메모리에서만 다루고 서버·Storage에 저장하지 않는다.
 */
export function analyzeRouter(options: { ai: AiProvider; dailyLimit: number }) {
  const router = Router()

  router.post('/analyze', analyzeUpload, async (req, res) => {
    const { userData } = getAuth(req)
    const images = collectAnalyzeImages(req.files as Record<string, Express.Multer.File[]> | undefined)

    // AI를 부르기 전에 하루 횟수를 차감한다 (확인+기록은 DB 함수 하나에서 → 동시 요청으로 우회 불가).
    const remaining = await userData.consumeAnalysisQuota(options.dailyLimit)
    if (remaining < 0) {
      throw new HttpError(429, `오늘 분석 횟수(${options.dailyLimit}회)를 모두 사용했습니다. 내일 다시 시도해 주세요.`)
    }

    let result
    try {
      const raw = await options.ai.analyzeOutfit(images)
      result = validateAnalysisResult(raw, images.length)
    } catch (err) {
      if (err instanceof AiResponseError) {
        console.error('[ai] invalid response:', err.message)
      } else {
        console.error('[ai] provider error:', err)
      }
      // 횟수는 AI 호출 전에 이미 차감됨 (돌려주지 않기로 결정: 되돌리기 함수는 남용 위험, WU-05).
      throw new HttpError(502, 'AI 분석에 실패했습니다. 잠시 후 다시 시도해 주세요. (이번 시도도 오늘 분석 횟수 1회로 계산돼요)')
    }

    res.json({ result, remainingAnalyses: remaining })
  })

  return router
}
