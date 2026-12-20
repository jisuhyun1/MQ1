import { GoogleGenAI } from '@google/genai'
import type { UploadedImage } from '../middleware/upload.js'
import type { AiProvider } from './provider.js'
import { AiResponseError, validateAnalysisResult } from './schema.js'

// Gemini 공급자 (기술명세서 7.1 · 7.2).
// - 사진 순서대로 이미지를 넣고, JSON 스키마로 응답 형식을 강제한다.
// - 응답이 스키마 · 사진 수와 맞지 않으면 1회 재시도한다.
// - 모델이 혼잡(503 등)하면 GEMINI_MODEL에 적힌 다음 모델로 바꿔 시도한다.
// - 재시도를 포함한 전체 시간이 timeoutMs(기본 30초)를 넘으면 중단한다.
// API 키는 로그 · 오류 메시지에 절대 넣지 않는다.

/** generateContent 호출 부분만 떼어 낸 함수 (테스트에서 가짜로 바꾼다). */
export type GenerateFn = (params: {
  model: string
  contents: unknown
  config: Record<string, unknown>
}) => Promise<{ text?: string | undefined }>

export interface GeminiOptions {
  apiKey: string
  model: string
  timeoutMs?: number
  fallbackDelayMs?: number
  generate?: GenerateFn
}

export class AiTimeoutError extends Error {}

/** 잠깐 기다리거나 다른 모델로 바꾸면 될 수 있는 오류 (혼잡 503, 서버 500, 모델별 한도 429). */
function isTransient(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  return status === 429 || status === 500 || status === 503
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })
const scoreSchema = { type: 'integer', minimum: 0, maximum: 100 }
const textSchema = { type: 'string' }
const textList = { type: 'array', items: textSchema, minItems: 1, maxItems: 5 }

const VISIBILITY = ['none', 'partial', 'full']

/**
 * 전신 사진 판정은 AI의 status 대신 코드로 한다 (모델이 전신 사진을 ok로 넘기는 일이 있어서).
 * AI는 사진마다 상의 · 하의가 보이는 정도(none/partial/full)만 답하고,
 * 둘 다 full이면 여기서 top_and_bottom으로 바꾼다. 보이는 정도 필드는 지우고 돌려준다.
 */
export function applyFullBodyRule(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { image_checks?: unknown }).image_checks)) return raw
  const r = raw as { image_checks: unknown[] }
  return {
    ...r,
    image_checks: r.image_checks.map((c) => {
      if (!c || typeof c !== 'object') return c
      const { top_visible, bottom_visible, ...rest } = c as Record<string, unknown>
      if (top_visible === 'full' && bottom_visible === 'full') return { ...rest, status: 'top_and_bottom', item: null }
      return rest
    }),
  }
}

/** Gemini에 넘기는 응답 JSON 스키마 (backend의 zod 스키마와 같은 모양). */
export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    image_checks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 0, maximum: 3 },
          top_visible: { type: 'string', enum: VISIBILITY },
          bottom_visible: { type: 'string', enum: VISIBILITY },
          status: { type: 'string', enum: ['ok', 'not_clothing', 'top_and_bottom', 'multiple_items', 'unclear'] },
          item: nullable(textSchema),
        },
        required: ['index', 'top_visible', 'bottom_visible', 'status', 'item'],
      },
    },
    recognized: { type: 'boolean' },
    score: nullable(scoreSchema),
    sub_scores: nullable({
      type: 'object',
      properties: { color: scoreSchema, style: scoreSchema, balance: scoreSchema },
      required: ['color', 'style', 'balance'],
    }),
    summary: nullable(textSchema),
    good_points: nullable(textList),
    weak_points: nullable(textList),
    best_combination: nullable({
      type: 'object',
      properties: {
        owned_indexes: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 3 }, minItems: 1, maxItems: 3 },
        reason: textSchema,
      },
      required: ['owned_indexes', 'reason'],
    }),
    recommendations: nullable({
      type: 'array',
      items: {
        type: 'object',
        properties: { suggestion: textSchema, reason: textSchema },
        required: ['suggestion', 'reason'],
      },
      minItems: 1,
      maxItems: 5,
    }),
  },
  required: [
    'image_checks',
    'recognized',
    'score',
    'sub_scores',
    'summary',
    'good_points',
    'weak_points',
    'best_combination',
    'recommendations',
  ],
}

export function buildPrompt(imageCount: number): string {
  const ownedCount = imageCount - 1
  const ownedList = Array.from({ length: ownedCount }, (_, i) => `- 사진 ${i + 1}: 가진 옷 ${i + 1}`).join('\n')
  return `너는 요즘(2020년대 중반) 한국 20대 여성 패션 트렌드를 잘 아는 스타일리스트야. 20대 여성 고객의 쇼핑을 돕는다. 아래 사진 ${imageCount}장을 순서대로 본다.
- 사진 0: 사고 싶은 옷 (구매를 고민 중)
${ownedList}

[1단계: 사진 검사] 사진마다 image_checks에 하나씩, index 0부터 ${imageCount - 1}까지 순서대로 판정해.
- top_visible / bottom_visible: 사진에서 상의 · 하의가 보이는 정도를 먼저 적어. 사람이 입고 있든 놓여 있든 똑같이 판단해.
  - full: 그 옷이 처음부터 끝까지 거의 다 보임 (상의는 목선~밑단, 하의는 허리~밑단). 전신 착장 사진은 보통 상의 full + 하의 full.
  - partial: 일부만 보임 (예: 상의 사진 아래로 바지 허리만 보임, 하의 사진 위로 상의 끝자락만 보임).
  - none: 안 보임.
  - 아우터와 그 안의 이너는 둘 다 상의로 본다. 원피스 · 점프수트는 top_visible에만 적고 bottom_visible은 none.
- 사진마다 평가할 옷 한 벌을 정해. 다른 옷이 일부만 같이 보이면(예: 상의 사진에 바지 허리가 조금 보임, 하의 착용 사진에 상의 끝자락이 보임) 실패로 하지 말고 가장 크고 잘 보이는 옷 한 벌을 골라. 고르기 애매하면 사고 싶은 옷(사진 0)과 조합이 되는 쪽(사진 0이 상의면 하의, 하의면 상의)을 골라.
- ok: 평가할 옷(상의 · 하의 · 아우터 · 원피스) 한 벌을 알아볼 수 있음. 입고 있는 사진도 ok. 원피스는 한 벌로 보고 ok.
- top_and_bottom: top_visible과 bottom_visible이 둘 다 full인 사진. 한쪽이 partial이면 top_and_bottom이 아니라 잘 보이는 쪽으로 ok.
- not_clothing: 옷이 없음, 또는 신발 · 가방 · 모자 · 악세사리만 있음.
- multiple_items: 비슷한 크기의 옷이 여러 벌 놓여 있어 주된 옷 한 벌을 고를 수 없음.
- unclear: 흐림 · 어두움 · 잘림 등으로 옷을 알아볼 수 없음.
- 옷 자체를 알아볼 수 없을 만큼 확신이 없을 때만 ok가 아닌 상태로 판정해. 억지로 추측하지 마.
- item: ok인 사진만 고른 옷 이름을 짧은 한국어로 (예: "크롭 니트 가디건", "연청 와이드 데님"). ok가 아니면 null. 평가는 이 item 옷끼리의 조합으로만 해.
- 옷만 평가해: 사진에 벨트 · 신발 · 가방 · 모자 · 목걸이 등 소품이 같이 있어도 item 이름과 평가에 넣지 마 (예: 벨트를 찬 청바지 사진 → item은 "와이드 청바지", 벨트는 없는 것처럼).

[2단계: 조합 평가]
- 사진 중 하나라도 ok가 아니면 recognized=false로 하고 score, sub_scores, summary, good_points, weak_points, best_combination, recommendations는 모두 null.
- 모든 사진이 ok일 때만 recognized=true로 하고 사고 싶은 옷(사진 0)과 가진 옷들의 조합을 평가해.
  - 요즘 유행을 기준으로 평가해. 예: 란제리룩(캐미솔 · 슬립 탑을 통 넓은 데님이나 카디건과 레이어드), 와이드 · 배기 · 배럴 데님, 오버사이즈 상의 + 와이드 하의, 발레코어, Y2K, 미니멀 · 올드머니룩, 고프코어 등. 조합이 이런 유행 스타일에 맞으면 그 스타일 이름을 말하고 장점으로 평가해. "상의는 넣어 입어야 한다", "넓은 바지는 무조건 상체를 짧아 보이게 한다"처럼 유행 지난 규칙으로 감점하지 마.
  - 먼저 각 옷의 색(톤 · 채도), 소재 · 질감, 핏 · 실루엣 · 기장, 분위기(캐주얼 · 페미닌 · 미니멀 등)를 살펴본 뒤 평가해. 모든 글은 실제 사진 속 옷의 특징(색 이름, 소재, 디테일)을 꼭 언급해서 그 사진에만 맞는 말로 써. "잘 어울려요"처럼 어느 옷에나 쓸 수 있는 뻔한 말은 쓰지 마.
  - score: 총점 0~100 정수. sub_scores: color(색 조화), style(스타일 통일감), balance(실루엣 · 비율 밸런스) 각각 0~100 정수. 점수는 근거에 맞게 솔직하게 매기고, 아쉬운 조합이면 낮게 줘.
  - summary: 2~3문장 총평. 이 조합의 전체 인상과 어떤 자리(출근 · 데이트 · 주말 나들이 등)에 어울리는지, 살지 말지 판단에 도움이 되는 한마디까지.
  - good_points: 잘 어울리는 점 2~4개. 항목마다 "무엇이 + 왜 좋은지"를 1~2문장으로 (예: "아이보리 니트의 부드러운 질감이 딱딱한 생지 데님과 대비돼서 편안하면서도 정돈돼 보여요.").
  - weak_points: 아쉬운 점 1~3개. 항목마다 "무엇이 + 왜 아쉬운지 + 어떻게 입으면 덜한지"를 1~2문장으로.
  - best_combination: ${ownedCount > 1 ? `가진 옷 ${ownedCount}벌 중 사고 싶은 옷과 함께 입기 가장 좋은 조합. owned_indexes는 1~${ownedCount} 중에서 고르고(1벌 또는 함께 입을 수 있는 여러 벌) 같은 번호를 반복하지 마. reason에 다른 옷보다 이 조합이 나은 이유를 비교해서 2문장으로.` : '가진 옷이 1벌이므로 owned_indexes는 [1], reason에는 이 두 벌을 함께 입을 때의 핵심 포인트를 한 문장으로.'}
  - recommendations: 더 나은 코디 추천 2~3개. suggestion은 가진 옷이나 사고 싶은 옷과 함께 입을 다른 옷(색 · 소재 · 핏이 드러나게)이나 레이어드 아이템(예: "연청 데님 대신 크림색 와이드 코튼 팬츠", "캐미솔 위에 회색 크롭 가디건 레이어드"). 이미 유행 스타일에 맞는 아이템을 덜 유행하는 아이템으로 바꾸라고 하지 마 (예: 와이드 데님을 로우웨이스트 · 스키니로 바꾸기 금지), reason은 그렇게 하면 무엇이 어떻게 좋아지는지 1~2문장.
- 현실적인 조언만 해:
  - 각 옷의 계절감(패딩 · 코트 · 두꺼운 니트 = 겨울, 린넨 · 민소매 · 반바지 = 여름 등)을 먼저 파악하고, 계절이 크게 다른 옷끼리면 아쉬운 점에 솔직히 적어. 추천도 그 옷의 계절에 맞게 해.
  - 착용법(입는 방법) 조언은 하지 마: 상의를 하의에 넣어 입기 · 빼서 입기, 하의를 넣거나 빼기, 소매 · 바짓단 걷기, 묶어 입기 같은 말은 모든 항목에서 금지. 추천은 옷을 바꾸거나 더하는 것만.
  - 실제로 사람들이 흔히 하는 무난한 코디 방법 위주로 추천해.
- 모든 글은 친한 스타일리스트가 말하듯 쉬운 한국어 존댓말(~해요)로, 항목마다 250자 이내. 신발 · 가방 · 악세사리 추천, 가격 · 브랜드 · 제품 링크는 쓰지 마.`
}

function defaultGenerate(apiKey: string): GenerateFn {
  const ai = new GoogleGenAI({ apiKey })
  return (params) => ai.models.generateContent(params as Parameters<typeof ai.models.generateContent>[0])
}

export function createGeminiProvider(options: GeminiOptions): AiProvider {
  const timeoutMs = options.timeoutMs ?? 30_000
  const fallbackDelayMs = options.fallbackDelayMs ?? 1000
  const generate = options.generate ?? defaultGenerate(options.apiKey)
  // GEMINI_MODEL은 쉼표로 여러 개를 줄 수 있다: 첫 모델이 혼잡하면 다음 모델로 바꾼다.
  const models = options.model.split(',').map((m) => m.trim()).filter(Boolean)
  if (models.length === 0) throw new Error('GEMINI_MODEL is empty')

  async function callOnce(model: string, images: UploadedImage[], signal: AbortSignal): Promise<unknown> {
    const contents = [
      {
        role: 'user',
        parts: [
          { text: buildPrompt(images.length) },
          ...images.flatMap((img, i) => [
            { text: `사진 ${i}:` },
            { inlineData: { mimeType: img.mimeType, data: img.buffer.toString('base64') } },
          ]),
        ],
      },
    ]
    const response = await generate({
      model,
      contents,
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
        temperature: 0.4,
        abortSignal: signal,
      },
    })
    const text = response.text
    if (!text) throw new AiResponseError('empty response')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new AiResponseError('response is not JSON')
    }
    return applyFullBodyRule(parsed)
  }

  // 형식이 틀린 응답만 1회 재시도한다. 네트워크 · 키 · 한도 오류는 그대로 던진다.
  async function callWithRetry(model: string, images: UploadedImage[], signal: AbortSignal): Promise<unknown> {
    let lastError: unknown
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const raw = await callOnce(model, images, signal)
        return validateAnalysisResult(raw, images.length)
      } catch (err) {
        if (signal.aborted || !(err instanceof AiResponseError)) throw err
        console.warn(`[ai] gemini invalid response (attempt ${attempt}): ${err.message}`)
        lastError = err
      }
    }
    throw lastError
  }

  return {
    name: 'gemini',
    async analyzeOutfit(images) {
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
      // 시간 초과는 SDK가 abort를 무시하더라도 확실히 끝나도록 경쟁시킨다.
      const timeout = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new AiTimeoutError(`timed out after ${timeoutMs}ms`)))
      })

      const run = async () => {
        let lastError: unknown
        for (const [m, model] of models.entries()) {
          if (m > 0) {
            // 앞 모델이 혼잡(503 등)이면 잠깐 쉬고 다음 모델로 바꿔 시도한다.
            await new Promise((r) => setTimeout(r, fallbackDelayMs))
            if (timedOut) break
          }
          try {
            return await callWithRetry(model, images, controller.signal)
          } catch (err) {
            if (timedOut) throw new AiTimeoutError(`timed out after ${timeoutMs}ms`)
            if (!isTransient(err)) throw err
            console.warn(`[ai] gemini ${model} unavailable (status ${(err as { status?: number }).status})`)
            lastError = err
          }
        }
        throw lastError
      }

      try {
        return await Promise.race([run(), timeout])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
