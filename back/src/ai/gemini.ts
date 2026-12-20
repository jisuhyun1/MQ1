import { GoogleGenAI } from '@google/genai'
import type { UploadedImage } from '../middleware/upload.js'
import type { AiProvider } from './provider.js'
import { AiResponseError, validateAnalysisResult } from './schema.js'

// Gemini 공급자 (기술명세서 7.1 · 7.2).
// - 사진 순서대로 이미지를 넣고, JSON 스키마로 응답 형식을 강제한다.
// - 응답이 스키마 · 사진 수와 맞지 않거나 모델이 혼잡(503 등)하면 1회 더 시도한다:
//   GEMINI_MODEL에 모델이 여러 개면 다음 모델로, 하나면 같은 모델로.
// - 재시도를 포함한 전체 시간이 timeoutMs(기본 60초)를 넘으면 중단한다.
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
    // 가장 잘 어울리는 조합을 먼저 고르고, 이어지는 평가는 그 조합만 다룬다.
    best_combination: nullable({
      type: 'object',
      properties: {
        owned_indexes: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 3 }, minItems: 1, maxItems: 3 },
        reason: textSchema,
      },
      required: ['owned_indexes', 'reason'],
    }),
    summary: nullable(textSchema),
    good_points: nullable(textList),
    weak_points: nullable(textList),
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
    // 점수는 평가 글을 다 쓴 뒤에 매기도록 맨 뒤에 둔다 (모델은 속성 순서대로 답을 만든다).
    sub_scores: nullable({
      type: 'object',
      properties: { color: scoreSchema, style: scoreSchema, balance: scoreSchema },
      required: ['color', 'style', 'balance'],
    }),
    score: nullable(scoreSchema),
  },
  required: [
    'image_checks',
    'recognized',
    'best_combination',
    'summary',
    'good_points',
    'weak_points',
    'recommendations',
    'sub_scores',
    'score',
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
  - full: 그 옷이 처음부터 끝까지 빠짐없이 다 보임 (상의는 목선 · 어깨부터 밑단까지 전부, 하의는 허리부터 밑단까지 전부). 머리~발까지 나온 전신 착장 사진이 이 경우야.
  - partial: 조금이라도 잘려 있으면 partial. 예: 바지가 주로 나온 사진에서 상의가 가슴 아래부터만 보임 → 상의 partial / 상의 사진 아래로 바지 허리만 보임 → 하의 partial / 얼굴 · 어깨가 잘린 사진 → 상의 partial.
  - 한 옷이 사진의 대부분을 차지하고 다른 옷은 조금 걸쳐 보이면, 다른 옷은 반드시 partial.
  - none: 안 보임.
  - 아우터와 그 안의 이너는 둘 다 상의로 본다. 원피스 · 점프수트는 top_visible에만 적고 bottom_visible은 none.
- 사진마다 평가할 옷 한 벌을 정해. 다른 옷이 일부만 같이 보이면(예: 상의 사진에 바지 허리가 조금 보임, 하의 착용 사진에 상의 끝자락이 보임) 실패로 하지 말고 가장 크고 잘 보이는 옷 한 벌을 골라. 고르기 애매하면 사고 싶은 옷(사진 0)과 조합이 되는 쪽(사진 0이 상의면 하의, 하의면 상의)을 골라.
- ok: 평가할 옷(상의 · 하의 · 아우터 · 원피스) 한 벌을 알아볼 수 있음. 입고 있는 사진도 ok. 원피스는 한 벌로 보고 ok.
- top_and_bottom: top_visible과 bottom_visible이 둘 다 full인 사진. 한쪽이 partial이면 top_and_bottom이 아니라 잘 보이는 쪽으로 ok.
- not_clothing: 옷이 없음, 또는 신발 · 가방 · 모자 · 악세사리만 있음.
- multiple_items: 비슷한 크기의 옷이 여러 벌 놓여 있어 주된 옷 한 벌을 고를 수 없음.
- unclear: 흐림 · 어두움 · 잘림 등으로 옷을 알아볼 수 없음.
- 옷 자체를 알아볼 수 없을 만큼 확신이 없을 때만 ok가 아닌 상태로 판정해. 억지로 추측하지 마.
- item: 그 사진에 실제로 보이는 특징만으로 이름을 지어 (다른 사진 옷의 특징을 섞지 마. 예: 프린지는 프린지가 달린 옷에만). ok인 사진만 고른 옷 이름을 짧은 한국어로 (예: "크롭 니트 가디건", "연청 와이드 데님"). ok가 아니면 null. 평가는 이 item 옷끼리의 조합으로만 해.
- 옷만 평가해: 사진에 벨트 · 신발 · 가방 · 모자 · 목걸이 등 소품이 같이 있어도 item 이름과 평가에 넣지 마 (예: 벨트를 찬 청바지 사진 → item은 "와이드 청바지", 벨트는 없는 것처럼).

[2단계: 조합 평가]
- 사진 중 하나라도 ok가 아니면 recognized=false로 하고 score, sub_scores, summary, good_points, weak_points, best_combination, recommendations는 모두 null.
- 모든 사진이 ok일 때만 recognized=true로 하고 아래 순서대로 써.
  - best_combination (가장 먼저): ${ownedCount > 1 ? `가진 옷 ${ownedCount}벌 하나하나를 사고 싶은 옷과 입었을 때를 머릿속으로 비교한 뒤, 사고 싶은 옷과 함께 입기 가장 좋은 조합을 골라. owned_indexes는 1~${ownedCount} 중에서(1벌, 또는 함께 입을 수 있으면 여러 벌 · 예: 하의 + 아우터) 같은 번호 없이. reason에는 왜 다른 가진 옷보다 이 조합이 나은지 다른 옷과 비교해서 2~3문장으로 (여기서만 고르지 않은 옷을 언급해).` : '가진 옷이 1벌이므로 owned_indexes는 [1], reason에는 이 두 벌을 함께 입을 때의 핵심 포인트를 한 문장으로.'}
  - 그다음 summary · good_points · weak_points · recommendations · 점수는 모두 best_combination으로 고른 조합(사고 싶은 옷 + 고른 가진 옷)만 평가해.${ownedCount > 1 ? ' 고르지 않은 가진 옷은 이 항목들에서 언급하지 마.' : ''}
  - 옷을 말할 때는 "사고 싶은 옷(○○)", ${ownedCount > 1 ? '"가진 옷 2(○○)"처럼 번호와 item 이름을 함께' : '"가진 옷(○○)"처럼 item 이름을 함께'} 써서 어느 옷인지 밝혀.
  - 정교하게 분석해: 색(톤 · 명도 · 채도의 대비나 통일), 소재 · 질감(광택 · 두께 · 비침), 핏 · 실루엣 · 기장(상하의 볼륨 밸런스, 허리선 위치), 디테일(레이스 · 프린지 · 절개 · 워싱 등)끼리 충돌하는지 살리는지, 계절감, 분위기와 유행 스타일을 하나씩 따져 보고 그 근거로 써.
  - 요즘 유행을 기준으로 평가해. 예: 란제리룩(캐미솔 · 슬립 탑을 통 넓은 데님이나 카디건과 레이어드), 와이드 · 배기 · 배럴 데님, 오버사이즈 상의 + 와이드 하의, 발레코어, Y2K, 미니멀 · 올드머니룩, 고프코어 등. 조합이 이런 유행 스타일에 맞으면 그 스타일 이름을 말하고 장점으로 평가해. "상의는 넣어 입어야 한다", "넓은 바지는 무조건 상체를 짧아 보이게 한다"처럼 유행 지난 규칙으로 감점하지 마.
  - 먼저 각 옷의 색(톤 · 채도), 소재 · 질감, 핏 · 실루엣 · 기장, 분위기(캐주얼 · 페미닌 · 미니멀 등)를 살펴본 뒤 평가해. 모든 글은 실제 사진 속 옷의 특징(색 이름, 소재, 디테일)을 꼭 언급해서 그 사진에만 맞는 말로 써. "잘 어울려요"처럼 어느 옷에나 쓸 수 있는 뻔한 말은 쓰지 마.
  - summary: 2~3문장 총평. 이 조합의 전체 인상과 어떤 자리(출근 · 데이트 · 주말 나들이 등)에 어울리는지, 살지 말지 판단에 도움이 되는 한마디까지.
  - good_points: 잘 어울리는 점 2~5개. 항목마다 "무엇이 + 왜 좋은지"를 1~2문장으로 (예: "아이보리 니트의 부드러운 질감이 딱딱한 생지 데님과 대비돼서 편안하면서도 정돈돼 보여요.").
  - weak_points: 아쉬운 점 1~5개. 항목마다 "무엇이 + 왜 아쉬운지 + 어떻게 입으면 덜한지"를 1~2문장으로.
  - recommendations: 더 나은 코디 추천 2~3개. suggestion은 가진 옷이나 사고 싶은 옷과 함께 입을 다른 옷(색 · 소재 · 핏이 드러나게)이나 레이어드 아이템(예: "연청 데님 대신 크림색 와이드 코튼 팬츠", "캐미솔 위에 회색 크롭 가디건 레이어드"). 이미 유행 스타일에 맞는 아이템을 덜 유행하는 아이템으로 바꾸라고 하지 마 (예: 와이드 데님을 로우웨이스트 · 스키니로 바꾸기 금지), reason은 그렇게 하면 무엇이 어떻게 좋아지는지 1~2문장.
  - 점수는 위 글(특히 weak_points)을 다 쓴 다음, 그 내용을 근거로 마지막에 매겨. sub_scores: color(색 조화), style(스타일 통일감), balance(실루엣 · 비율 밸런스), score: 총점. 모두 0~100 정수.
    - 기준: 95~100 흠잡을 데 없이 완벽(아주 드묾) / 85~94 아주 잘 어울리고 아쉬운 점이 사소함 / 70~84 무난하지만 분명한 아쉬움이 있음 / 50~69 어색한 부분이 커서 바꾸는 게 나음 / 30~49 잘 안 어울림 / 0~29 함께 입기 어려움(예: 계절이 정반대, 둘 다 하의).
    - 너는 까다로운 심사위원이야. 점수는 70점에서 시작해서 근거마다 더하고 빼: 색 · 소재 · 실루엣이 확실히 잘 맞으면 +3~+8씩, weak_points 하나마다 -3~-12 (가볍게 넘길 수 있는 아쉬움은 -3, 코디를 망칠 수준이면 -12). 결과적으로 대부분의 조합은 60~82점 사이가 돼야 해. 85점 이상은 열 번에 한 번 나올 만큼 드물게.
    - 기준 예시: 무난한 흰 티 + 연청 와이드 데님 → 74 / 색 · 무드가 딱 맞고 유행 스타일도 살린 조합 → 86 / 디테일이 강한 옷끼리 만나 산만한 조합 → 63 / 두꺼운 겨울 니트 + 린넨 반바지 → 35 / 상의 + 상의, 하의 + 하의처럼 함께 입을 수 없는 조합 → 15~30 (평가 글은 똑같이 써).
    - 80, 85, 90처럼 5의 배수로만 주지 말고 77, 83, 68처럼 근거에 맞는 정확한 숫자로 줘. 세부 점수 3개도 서로 다르게, 각 항목을 따로 판단해.
    - score는 세부 점수의 단순 평균이 아니라 전체 인상까지 반영한 값이지만, 세부 점수와 크게 어긋나지 않게.
- 현실적인 조언만 해:
  - 각 옷의 계절감(패딩 · 코트 · 두꺼운 니트 = 겨울, 린넨 · 민소매 · 반바지 = 여름 등)을 먼저 파악하고, 계절이 크게 다른 옷끼리면 아쉬운 점에 솔직히 적어. 추천도 그 옷의 계절에 맞게 해.
  - 착용법(입는 방법) 조언은 하지 마: 상의를 하의에 넣어 입기 · 빼서 입기, 하의를 넣거나 빼기, 소매 · 바짓단 걷기, 묶어 입기 같은 말은 모든 항목에서 금지. 추천은 옷을 바꾸거나 더하는 것만.
  - 실제로 사람들이 흔히 하는 무난한 코디 방법 위주로 추천해.
- 모든 글은 친한 스타일리스트가 말하듯 쉬운 한국어 존댓말(~해요)로, 항목마다 250자 이내. 신발 · 가방 · 악세사리 추천(범위 밖), 가격 · 브랜드 · 제품 링크는 쓰지 마.`
}

function defaultGenerate(apiKey: string): GenerateFn {
  const ai = new GoogleGenAI({ apiKey })
  return (params) => ai.models.generateContent(params as Parameters<typeof ai.models.generateContent>[0])
}

export function createGeminiProvider(options: GeminiOptions): AiProvider {
  const timeoutMs = options.timeoutMs ?? 60_000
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
        // 짧게 생각하고 답하게 한다: 점수가 한 값에 몰리지 않고, 함께 입기 어려운 조합도 평가를 포기하지 않는다.
        thinkingConfig: { thinkingLevel: 'LOW' },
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

      // 시도 순서: 모델이 여러 개면 각 모델을 한 번씩, 하나면 그 모델로 두 번.
      // 형식이 틀린 응답(재시도) · 혼잡(503 등)이면 다음 시도로 넘어가고, 그 밖의 오류는 바로 실패.
      const attempts = models.length > 1 ? models : [models[0]!, models[0]!]
      const run = async () => {
        let lastError: unknown
        for (const [i, model] of attempts.entries()) {
          if (i > 0 && isTransient(lastError)) {
            await new Promise((r) => setTimeout(r, fallbackDelayMs))
          }
          if (timedOut) break
          try {
            const raw = await callOnce(model, images, controller.signal)
            return validateAnalysisResult(raw, images.length)
          } catch (err) {
            if (timedOut) throw new AiTimeoutError(`timed out after ${timeoutMs}ms`)
            if (err instanceof AiResponseError) {
              console.warn(`[ai] gemini ${model} invalid response (attempt ${i + 1}): ${err.message}`)
            } else if (isTransient(err)) {
              console.warn(`[ai] gemini ${model} unavailable (status ${(err as { status?: number }).status})`)
            } else {
              throw err
            }
            lastError = err
          }
        }
        throw lastError ?? new AiTimeoutError(`timed out after ${timeoutMs}ms`)
      }

      try {
        return await Promise.race([run(), timeout])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
