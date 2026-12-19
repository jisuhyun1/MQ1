import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createMockProvider } from '../src/ai/mock.js'
import type { AiProvider } from '../src/ai/provider.js'
import { createApp } from '../src/app.js'
import type { AppConfig } from '../src/config.js'
import type { SavedRow, UserData, UserDataFactory } from '../src/lib/userData.js'

export const ORIGIN = 'http://localhost:5173'
export const VALID_TOKEN = 'valid.test.token-for-user-a'
export const USER = { id: '11111111-1111-4111-8111-111111111111', email: 'a@example.com' }
export const VALID_TOKEN_B = 'valid.test.token-for-user-b'
export const USER_B = { id: '22222222-2222-4222-8222-222222222222', email: 'b@example.com' }

export function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)))
}

export const testConfig: AppConfig = {
  port: 0,
  frontendOrigin: ORIGIN,
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'sb_publishable_test_key_not_real',
  aiProvider: 'mock',
  dailyAnalysisLimit: 10,
}

/** 가짜 Storage · saved_results 상태. 실제 RLS · Storage 정책처럼 "본인 것"만 보이게 흉내 낸다. */
export interface FakeStore {
  objects: Map<string, { data: Buffer; contentType: string }>
  saved: SavedRow[]
  /** 실패 흉내: n번째(1부터) 업로드에서 오류 */
  failUploadAt?: number
  failInsert?: boolean
  uploadCalls: number
}

/** Supabase 대신 쓰는 가짜. 하루 횟수는 메모리에서 센다 (DB 함수와 같은 규칙). 사용자 A · B 두 명. */
export function createFakeSupabase(options: { used?: number; limitOverride?: number } = {}) {
  const state = { used: options.used ?? 0, consumeCalls: 0 }
  const store: FakeStore = { objects: new Map(), saved: [], uploadCalls: 0 }
  const users: Record<string, { id: string; email: string }> = { [VALID_TOKEN]: USER, [VALID_TOKEN_B]: USER_B }

  const factory: UserDataFactory = (token) => {
    const me = users[token]
    const ownsPath = (path: string) => !!me && path.split('/')[0] === me.id
    const data: UserData = {
      async getUser() {
        return me ? { ...me } : null
      },
      async consumeAnalysisQuota(limit) {
        state.consumeCalls++
        if (state.used >= limit) return -1
        state.used++
        return limit - state.used
      },
      async countRecentAnalyses() {
        return state.used
      },
      async uploadImage(path, buf, contentType) {
        store.uploadCalls++
        if (store.failUploadAt === store.uploadCalls) throw new Error('fake upload failure')
        if (!ownsPath(path)) throw new Error('storage policy violation')
        if (store.objects.has(path)) throw new Error('already exists')
        store.objects.set(path, { data: buf, contentType })
      },
      async removeImages(paths) {
        for (const p of paths) if (ownsPath(p)) store.objects.delete(p)
      },
      async createSignedUrls(paths) {
        return paths.map((p) => (ownsPath(p) && store.objects.has(p) ? `https://signed.example/${p}?token=x` : null))
      },
      async insertSaved(row) {
        if (store.failInsert) throw new Error('fake insert failure')
        const full: SavedRow = { ...row, user_id: me!.id, created_at: new Date(Date.now() + store.saved.length).toISOString() }
        store.saved.push(full)
        return structuredClone(full)
      },
      async listSaved() {
        return store.saved
          .filter((r) => r.user_id === me?.id)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map((r) => structuredClone(r))
      },
      async getSaved(id) {
        const row = store.saved.find((r) => r.id === id && r.user_id === me?.id)
        return row ? structuredClone(row) : null
      },
      async deleteSaved(id) {
        const i = store.saved.findIndex((r) => r.id === id && r.user_id === me?.id)
        if (i < 0) return null
        return store.saved.splice(i, 1)[0]!
      },
    }
    return data
  }
  return { factory, state, store }
}

export function buildApp(opts: { used?: number; ai?: AiProvider } = {}) {
  const fake = createFakeSupabase({ used: opts.used })
  const ai = opts.ai ?? createMockProvider({ delayMs: 0 })
  const app = createApp({ config: testConfig, userDataFactory: fake.factory, ai })
  return { app, fake }
}
