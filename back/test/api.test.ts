import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { analysisResultSchema } from '../src/ai/schema.js'
import { ConfigError, loadConfig } from '../src/config.js'
import { createMockProvider } from '../src/ai/mock.js'
import { createApp } from '../src/app.js'
import { UpstreamError, type UserDataFactory } from '../src/lib/userData.js'
import { ORIGIN, USER, VALID_TOKEN, buildApp, createFakeSupabase, fixture, testConfig } from './helpers.js'

const auth = { Authorization: `Bearer ${VALID_TOKEN}` }

describe('GET /api/health', () => {
  it('인증 없이 200 { ok: true }', async () => {
    const { app } = buildApp()
    const res = await request(app).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
  })

  it('보안 헤더(helmet) 있음, X-Powered-By 없음', async () => {
    const { app } = buildApp()
    const res = await request(app).get('/api/health')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toBeDefined()
    expect(res.headers['x-powered-by']).toBeUndefined()
  })
})

describe('CORS', () => {
  it('FRONTEND_ORIGIN은 허용', async () => {
    const { app } = buildApp()
    const res = await request(app).options('/api/me').set('Origin', ORIGIN).set('Access-Control-Request-Method', 'GET')
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN)
  })

  it('허용 안 된 출처는 허용 헤더 없음', async () => {
    const { app } = buildApp()
    const pre = await request(app)
      .options('/api/me')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET')
    expect(pre.headers['access-control-allow-origin']).toBeUndefined()
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example')
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
  })
})

describe('인증', () => {
  it.each([
    ['GET', '/api/me'],
    ['POST', '/api/analyze'],
  ])('토큰 없이 %s %s → 401 { error }', async (method, path) => {
    const { app } = buildApp()
    const res = await request(app)[method === 'GET' ? 'get' : 'post'](path)
    expect(res.status).toBe(401)
    expect(typeof res.body.error).toBe('string')
  })

  it('잘못된 토큰 → 401', async () => {
    const { app } = buildApp()
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer not-a-real-token-xyz')
    expect(res.status).toBe(401)
  })

  it('Bearer 형식이 아니면 401', async () => {
    const { app } = buildApp()
    const res = await request(app).get('/api/me').set('Authorization', VALID_TOKEN)
    expect(res.status).toBe(401)
  })

  it('잘못된 토큰으로 업로드하면 AI·횟수 함수를 부르지 않음', async () => {
    const ai = { name: 'spy', analyzeOutfit: vi.fn() }
    const { app, fake } = buildApp({ ai })
    const res = await request(app)
      .post('/api/analyze')
      .set('Authorization', 'Bearer not-a-real-token-xyz')
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(res.status).toBe(401)
    expect(ai.analyzeOutfit).not.toHaveBeenCalled()
    expect(fake.state.consumeCalls).toBe(0)
  })
})

describe('GET /api/me', () => {
  it('사용자 id · 이메일 · 남은 횟수 (차감하지 않음)', async () => {
    const { app, fake } = buildApp({ used: 3 })
    const res = await request(app).get('/api/me').set(auth)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ userId: USER.id, email: USER.email, remainingAnalyses: 7 })
    expect(fake.state.consumeCalls).toBe(0)
  })
})

describe('POST /api/analyze', () => {
  function analyze(app: Parameters<typeof request>[0]) {
    return request(app).post('/api/analyze').set(auth)
  }

  it('정상 분석 → 스키마 일치 + 남은 횟수 1 감소', async () => {
    const { app } = buildApp()
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
      .attach('owned', fixture('owned-skirt.webp'), 'owned-skirt.webp')
    expect(res.status).toBe(200)
    expect(res.body.remainingAnalyses).toBe(9)
    const result = analysisResultSchema.parse(res.body.result)
    expect(result.recognized).toBe(true)
    expect(result.image_checks).toHaveLength(3)
    expect(result.score).toBeGreaterThanOrEqual(0)
    expect(result.score).toBeLessThanOrEqual(100)
    expect(result.best_combination?.owned_indexes.every((i) => i >= 1 && i <= 2)).toBe(true)
  })

  it('파일명에 fail → recognized=false, 점수 null, 문제 사진 표시, 횟수 차감', async () => {
    const { app, fake } = buildApp()
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('fail-fullbody.jpg'), 'fail-fullbody.jpg')
    expect(res.status).toBe(200)
    const r = analysisResultSchema.parse(res.body.result)
    expect(r.recognized).toBe(false)
    expect(r.score).toBeNull()
    expect(r.sub_scores).toBeNull()
    expect(r.image_checks[1]).toMatchObject({ index: 1, status: 'top_and_bottom' })
    expect(r.image_checks[0]?.status).toBe('ok')
    expect(fake.state.used).toBe(1)
  })

  it('AI가 ok 아닌 사진이 있는데 점수를 보내면 점수를 버림', async () => {
    const ai = {
      name: 'bad',
      analyzeOutfit: async () => ({
        recognized: true,
        image_checks: [
          { index: 0, status: 'ok', item: '니트' },
          { index: 1, status: 'unclear', item: '?' },
        ],
        score: 90,
        sub_scores: { color: 90, style: 90, balance: 90 },
        summary: '좋아요',
        good_points: ['a'],
        weak_points: ['b'],
        best_combination: { owned_indexes: [1], reason: 'r' },
        recommendations: [{ suggestion: 's', reason: 'r' }],
      }),
    }
    const { app } = buildApp({ ai })
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(res.status).toBe(200)
    expect(res.body.result.recognized).toBe(false)
    expect(res.body.result.score).toBeNull()
    expect(res.body.result.recommendations).toBeNull()
  })

  it('AI 응답이 스키마에 안 맞으면 502 + 일반 메시지', async () => {
    const ai = { name: 'broken', analyzeOutfit: async () => ({ recognized: true, score: 150 }) }
    const { app } = buildApp({ ai })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    err.mockRestore()
    expect(res.status).toBe(502)
    expect(res.body).toEqual({ error: expect.any(String) })
    expect(res.body.error).toContain('1회로 계산')
  })

  it('사진 0장 → 400', async () => {
    const { app, fake } = buildApp()
    const res = await analyze(app)
    expect(res.status).toBe(400)
    expect(typeof res.body.error).toBe('string')
    expect(fake.state.consumeCalls).toBe(0)
  })

  it('가진 옷 0장 → 400', async () => {
    const { app } = buildApp()
    const res = await analyze(app).attach('target', fixture('target.jpg'), 'target.jpg')
    expect(res.status).toBe(400)
  })

  it('가진 옷 4장 → 400', async () => {
    const { app, fake } = buildApp()
    let req = analyze(app).attach('target', fixture('target.jpg'), 'target.jpg')
    for (let i = 0; i < 4; i++) req = req.attach('owned', fixture('owned-pants.png'), `o${i}.png`)
    const res = await req
    expect(res.status).toBe(400)
    expect(fake.state.consumeCalls).toBe(0)
  })

  it('사고 싶은 옷 2장 → 400', async () => {
    const { app } = buildApp()
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'a.jpg')
      .attach('target', fixture('target.jpg'), 'b.jpg')
      .attach('owned', fixture('owned-pants.png'), 'o.png')
    expect(res.status).toBe(400)
  })

  it('6MB 사진 → 400', async () => {
    const { app, fake } = buildApp()
    const big = Buffer.concat([fixture('target.jpg'), Buffer.alloc(6 * 1024 * 1024)])
    const res = await analyze(app)
      .attach('target', big, 'big.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('5MB')
    expect(fake.state.consumeCalls).toBe(0)
  })

  it('확장자만 jpg인 텍스트 파일 → 400', async () => {
    const { app, fake } = buildApp()
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('not-image.jpg'), { filename: 'not-image.jpg', contentType: 'image/jpeg' })
    expect(res.status).toBe(400)
    expect(fake.state.consumeCalls).toBe(0)
  })

  it('허용 안 된 필드 이름의 파일 → 400', async () => {
    const { app } = buildApp()
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('other', fixture('owned-pants.png'), 'x.png')
    expect(res.status).toBe(400)
  })

  it('한도 초과 → 429, AI 호출 안 함', async () => {
    const ai = { name: 'spy', analyzeOutfit: vi.fn() }
    const { app } = buildApp({ used: 10, ai })
    const res = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(res.status).toBe(429)
    expect(typeof res.body.error).toBe('string')
    expect(ai.analyzeOutfit).not.toHaveBeenCalled()
  })

  it('10번째까지 성공, 11번째 429', async () => {
    const { app } = buildApp({ used: 9 })
    const ok = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(ok.status).toBe(200)
    expect(ok.body.remainingAnalyses).toBe(0)
    const over = await analyze(app)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    expect(over.status).toBe(429)
  })
})

describe('공통 에러 · 크기 제한', () => {
  it('없는 경로 → 404 { error }', async () => {
    const { app } = buildApp()
    const res = await request(app).get('/nope')
    expect(res.status).toBe(404)
    expect(typeof res.body.error).toBe('string')
  })

  it('매우 큰 JSON → 413', async () => {
    const { app } = buildApp()
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(200 * 1024) }))
    expect(res.status).toBe(413)
    expect(res.body).toEqual({ error: expect.any(String) })
  })

  it('JSON 형식 오류 → 400 { error }', async () => {
    const { app } = buildApp()
    const res = await request(app).post('/api/health').set('Content-Type', 'application/json').send('{"bad json')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: expect.any(String) })
  })

  it('DB 오류는 500 + 일반 메시지 (내부 정보 없음)', async () => {
    const base = createFakeSupabase().factory(VALID_TOKEN)
    const factory: UserDataFactory = () => ({
      ...base,
      consumeAnalysisQuota: async () => {
        throw new UpstreamError('consume_analysis_quota failed: XX000 at /internal/path.ts')
      },
    })
    const app = createApp({ config: testConfig, userDataFactory: factory, ai: createMockProvider({ delayMs: 0 }) })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(app)
      .post('/api/analyze')
      .set(auth)
      .attach('target', fixture('target.jpg'), 'target.jpg')
      .attach('owned', fixture('owned-pants.png'), 'owned-pants.png')
    err.mockRestore()
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: expect.any(String) })
    expect(JSON.stringify(res.body)).not.toMatch(/XX000|\.ts|consume_/)
  })
})

describe('환경변수 검사', () => {
  const base = {
    FRONTEND_ORIGIN: 'http://localhost:5173',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'sb_publishable_test_key_not_real',
  }

  it('필수 값이 있으면 기본값과 함께 읽음', () => {
    const c = loadConfig(base)
    expect(c).toMatchObject({ port: 8000, aiProvider: 'mock', dailyAnalysisLimit: 10 })
  })

  it.each(['FRONTEND_ORIGIN', 'SUPABASE_URL', 'SUPABASE_ANON_KEY'])('%s 없으면 시작 거부', (name) => {
    const env: Record<string, string> = { ...base, [name]: '' }
    expect(() => loadConfig(env)).toThrow(ConfigError)
    expect(() => loadConfig(env)).toThrow(name)
  })

  it('gemini인데 키가 없으면 시작 거부', () => {
    expect(() => loadConfig({ ...base, AI_PROVIDER: 'gemini' })).toThrow('GEMINI_API_KEY')
  })

  it('비밀 키(sb_secret_)는 거부하고 값은 메시지에 넣지 않음', () => {
    const secret = 'sb_secret_should_not_be_printed_12345'
    try {
      loadConfig({ ...base, SUPABASE_ANON_KEY: secret })
      expect.unreachable()
    } catch (e) {
      expect((e as Error).message).not.toContain(secret)
    }
  })
})
