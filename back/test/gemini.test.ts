import { describe, expect, it, vi } from 'vitest'
import { AiTimeoutError, buildPrompt, createGeminiProvider, type GenerateFn } from '../src/ai/gemini.js'
import { createAiProvider } from '../src/ai/index.js'
import { AiResponseError } from '../src/ai/schema.js'
import type { UploadedImage } from '../src/middleware/upload.js'

const img = (role: 'target' | 'owned', name: string): UploadedImage => ({
  role,
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]),
  mimeType: 'image/jpeg',
  originalName: name,
})
const images = [img('target', 't.jpg'), img('owned', 'a.jpg'), img('owned', 'b.jpg')]

const okResult = {
  recognized: true,
  image_checks: [
    { index: 0, status: 'ok', item: '니트' },
    { index: 1, status: 'ok', item: '데님' },
    { index: 2, status: 'ok', item: '슬랙스' },
  ],
  score: 80,
  sub_scores: { color: 80, style: 80, balance: 80 },
  summary: '잘 어울려요.',
  good_points: ['색이 차분해요.'],
  weak_points: ['조금 길어요.'],
  best_combination: { owned_indexes: [2], reason: '톤이 맞아요.' },
  recommendations: [{ suggestion: '베이지 슬랙스', reason: '깔끔해요.' }],
}

const reply = (v: unknown) => ({ text: typeof v === 'string' ? v : JSON.stringify(v) })

describe('gemini provider', () => {
  it('sends prompt + images in order with JSON schema config', async () => {
    const generate = vi.fn<GenerateFn>(async () => reply(okResult))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm-flash', generate })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(okResult)

    expect(generate).toHaveBeenCalledTimes(1)
    const call = generate.mock.calls[0]![0]
    expect(call.model).toBe('m-flash')
    expect(call.config.responseMimeType).toBe('application/json')
    expect(call.config.responseJsonSchema).toBeTruthy()
    expect(call.config.abortSignal).toBeInstanceOf(AbortSignal)
    const parts = (call.contents as { parts: Record<string, unknown>[] }[])[0]!.parts
    const inline = parts.filter((p) => 'inlineData' in p)
    expect(inline).toHaveLength(3)
    expect(inline[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: images[0]!.buffer.toString('base64') } })
  })

  it('prompt is Korean, includes the uncertain → not ok rule and owned count', () => {
    const p = buildPrompt(3)
    expect(p).toContain('확신이 없을 때만')
    expect(p).toContain('둘 다 full')
    expect(p).toContain('top_and_bottom')
    expect(p).toContain('1~2')
  })

  it('retries once when the response does not match the schema', async () => {
    const generate = vi
      .fn<GenerateFn>()
      .mockResolvedValueOnce(reply({ ...okResult, score: 150 }))
      .mockResolvedValueOnce(reply(okResult))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(okResult)
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('retries once on non-JSON / empty text, then fails with AiResponseError', async () => {
    const generate = vi.fn<GenerateFn>().mockResolvedValueOnce(reply('not json')).mockResolvedValueOnce({ text: '' })
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate })
    await expect(ai.analyzeOutfit(images)).rejects.toBeInstanceOf(AiResponseError)
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('retries when image_checks count does not match the photos', async () => {
    const bad = { ...okResult, image_checks: okResult.image_checks.slice(0, 2) }
    const generate = vi.fn<GenerateFn>(async () => reply(bad))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate })
    await expect(ai.analyzeOutfit(images)).rejects.toBeInstanceOf(AiResponseError)
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('does not retry on API errors (key, quota, network)', async () => {
    const generate = vi.fn<GenerateFn>(async () => {
      throw new Error('429 RESOURCE_EXHAUSTED')
    })
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate })
    await expect(ai.analyzeOutfit(images)).rejects.toThrow('429')
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('falls back to the next model when the first is busy (503)', async () => {
    const busy = Object.assign(new Error('high demand'), { status: 503 })
    const generate = vi.fn<GenerateFn>().mockRejectedValueOnce(busy).mockResolvedValueOnce(reply(okResult))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'a-lite, b-lite', fallbackDelayMs: 0, generate })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(okResult)
    expect(generate.mock.calls.map((c) => c[0].model)).toEqual(['a-lite', 'b-lite'])
  })

  it('with two models, an invalid response from the first goes to the second (not the same model)', async () => {
    const generate = vi
      .fn<GenerateFn>()
      .mockResolvedValueOnce(reply({ ...okResult, summary: null }))
      .mockResolvedValueOnce(reply(okResult))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'a,b', fallbackDelayMs: 0, generate })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(okResult)
    expect(generate.mock.calls.map((c) => c[0].model)).toEqual(['a', 'b'])
  })

  it('asks the model to think briefly (LOW)', async () => {
    const generate = vi.fn<GenerateFn>(async () => reply(okResult))
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate })
    await ai.analyzeOutfit(images)
    expect(generate.mock.calls[0]![0].config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' })
  })

  it('fails with the last error when every model is busy', async () => {
    const busy = Object.assign(new Error('high demand'), { status: 503 })
    const generate = vi.fn<GenerateFn>(async () => {
      throw busy
    })
    const ai = createGeminiProvider({ apiKey: 'k', model: 'a,b', fallbackDelayMs: 0, generate })
    await expect(ai.analyzeOutfit(images)).rejects.toBe(busy)
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('does not fall back on non-transient errors (e.g. 400 bad key)', async () => {
    const bad = Object.assign(new Error('API key not valid'), { status: 400 })
    const generate = vi.fn<GenerateFn>(async () => {
      throw bad
    })
    const ai = createGeminiProvider({ apiKey: 'k', model: 'a,b', fallbackDelayMs: 0, generate })
    await expect(ai.analyzeOutfit(images)).rejects.toBe(bad)
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('full top + full bottom → top_and_bottom by code, even if the model said ok', async () => {
    const withVis = {
      ...okResult,
      image_checks: [
        { index: 0, top_visible: 'full', bottom_visible: 'partial', status: 'ok', item: '니트' },
        { index: 1, top_visible: 'full', bottom_visible: 'full', status: 'ok', item: '전신 착장' },
        { index: 2, top_visible: 'none', bottom_visible: 'full', status: 'ok', item: '슬랙스' },
      ],
    }
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate: async () => reply(withVis) })
    const r = (await ai.analyzeOutfit(images)) as typeof okResult
    expect(r.recognized).toBe(false)
    expect(r.score).toBeNull()
    expect(r.image_checks).toEqual([
      { index: 0, status: 'ok', item: '니트' },
      { index: 1, status: 'top_and_bottom', item: null },
      { index: 2, status: 'ok', item: '슬랙스' },
    ])
  })

  it('partial visibility keeps ok and strips the helper fields', async () => {
    const withVis = {
      ...okResult,
      image_checks: okResult.image_checks.map((c) => ({ ...c, top_visible: 'full', bottom_visible: 'partial' })),
    }
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate: async () => reply(withVis) })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(okResult)
  })

  it('prompt forbids unrealistic styling tips (season / outerwear sleeves)', () => {
    const p = buildPrompt(2)
    expect(p).toContain('계절감')
    expect(p).toContain('넣어 입기 · 빼서 입기')
    expect(p).toContain('란제리룩')
    expect(p).toContain('벨트')
    expect(p).not.toContain('앞자락만 살짝 넣어')
  })

  it('returns recognition failure results as-is (route normalizes)', async () => {
    const fail = {
      recognized: false,
      image_checks: [
        { index: 0, status: 'ok', item: '니트' },
        { index: 1, status: 'top_and_bottom', item: null },
        { index: 2, status: 'not_clothing', item: null },
      ],
      score: null,
      sub_scores: null,
      summary: null,
      good_points: null,
      weak_points: null,
      best_combination: null,
      recommendations: null,
    }
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', generate: async () => reply(fail) })
    await expect(ai.analyzeOutfit(images)).resolves.toEqual(fail)
  })

  it('times out (abort signal fired) even if the SDK never resolves', async () => {
    let signal: AbortSignal | undefined
    const generate: GenerateFn = (p) => {
      signal = p.config.abortSignal as AbortSignal
      return new Promise(() => {})
    }
    const ai = createGeminiProvider({ apiKey: 'k', model: 'm', timeoutMs: 50, generate })
    await expect(ai.analyzeOutfit(images)).rejects.toBeInstanceOf(AiTimeoutError)
    expect(signal?.aborted).toBe(true)
  })

  it('createAiProvider builds gemini when configured', () => {
    const ai = createAiProvider({
      port: 8000,
      frontendOrigin: 'http://localhost:5173',
      supabaseUrl: 'https://x.supabase.co',
      supabaseAnonKey: 'sb_publishable_xxxxxxxxxxxxxxxx',
      aiProvider: 'gemini',
      geminiApiKey: 'dummy-key-for-test',
      geminiModel: 'm',
      dailyAnalysisLimit: 10,
    })
    expect(ai.name).toBe('gemini')
  })
})
