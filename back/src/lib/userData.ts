import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// 요청한 사용자 전용 데이터 접근 객체.
// 사용자 토큰을 Authorization 헤더로 붙인 Supabase 클라이언트를 요청마다 만든다 → DB·Storage에 RLS가 그대로 적용된다.
// service_role 키는 쓰지 않는다. 테스트에서는 이 인터페이스를 가짜로 바꿔 끼운다.

export interface AuthUser {
  id: string
  email: string | null
}

export interface UserData {
  /** 토큰을 검증하고 사용자를 돌려준다. 잘못된 토큰이면 null. Supabase 연결 오류면 예외. */
  getUser(): Promise<AuthUser | null>
  /** 하루 분석 횟수 1회 차감. 남은 횟수(차감 후), 한도 초과면 -1. */
  consumeAnalysisQuota(limit: number): Promise<number>
  /** 최근 24시간 분석 횟수 (차감하지 않음). */
  countRecentAnalyses(): Promise<number>

  // ── 저장 기능 (WU-03) ── 모두 사용자 토큰으로 접근 → RLS · Storage 정책이 본인 것만 허용한다.
  /** Storage(outfit-images)에 사진을 올린다. 같은 경로 덮어쓰기는 하지 않는다. */
  uploadImage(path: string, data: Buffer, contentType: string): Promise<void>
  /** Storage 사진을 지운다. */
  removeImages(paths: string[]): Promise<void>
  /** 경로마다 서명 URL(유효기간 expiresInSec)을 만든다. 순서는 paths와 같고, 실패한 항목은 null. */
  createSignedUrls(paths: string[], expiresInSec: number): Promise<(string | null)[]>
  /** saved_results 한 줄 추가 (user_id는 DB 기본값 auth.uid()). */
  insertSaved(row: NewSavedRow): Promise<SavedRow>
  /** 본인 저장 목록 (최신순). */
  listSaved(): Promise<SavedRow[]>
  /** 본인 저장 항목 하나. 없거나 남의 것이면 null. */
  getSaved(id: string): Promise<SavedRow | null>
  /** 본인 저장 항목을 지우고 지운 행을 돌려준다. 없거나 남의 것이면 null. */
  deleteSaved(id: string): Promise<SavedRow | null>
}

export interface NewSavedRow {
  id: string
  score: number
  result: unknown
  target_image_path: string
  owned_image_paths: string[]
}

export interface SavedRow extends NewSavedRow {
  user_id: string
  created_at: string
}

export const IMAGE_BUCKET = 'outfit-images'
const SAVED_COLUMNS = 'id, user_id, score, result, target_image_path, owned_image_paths, created_at'

export type UserDataFactory = (accessToken: string) => UserData

export class UpstreamError extends Error {}

export function createSupabaseUserDataFactory(supabaseUrl: string, anonKey: string): UserDataFactory {
  return (accessToken: string) => {
    const client: SupabaseClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    return {
      async getUser() {
        const { data, error } = await client.auth.getUser(accessToken)
        if (error) {
          // 네트워크·서버 오류는 401이 아니라 서버 오류로 처리한다.
          if (error.name === 'AuthRetryableFetchError' || (typeof error.status === 'number' && error.status >= 500)) {
            throw new UpstreamError(`supabase auth error: ${error.name} ${error.status ?? ''}`)
          }
          return null
        }
        if (!data.user) return null
        return { id: data.user.id, email: data.user.email ?? null }
      },

      async consumeAnalysisQuota(limit: number) {
        const { data, error } = await client.rpc('consume_analysis_quota', { p_limit: limit })
        if (error || typeof data !== 'number') {
          throw new UpstreamError(`consume_analysis_quota failed: ${error?.code ?? 'bad data'}`)
        }
        return data
      },

      async countRecentAnalyses() {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
        const { count, error } = await client
          .from('ai_usage')
          .select('id', { count: 'exact', head: true })
          .gt('created_at', since)
        if (error || count === null) {
          throw new UpstreamError(`ai_usage count failed: ${error?.code ?? 'no count'}`)
        }
        return count
      },

      async uploadImage(path, data, contentType) {
        const { error } = await client.storage.from(IMAGE_BUCKET).upload(path, data, { contentType, upsert: false })
        if (error) throw new UpstreamError(`storage upload failed: ${error.message}`)
      },

      async removeImages(paths) {
        if (paths.length === 0) return
        const { error } = await client.storage.from(IMAGE_BUCKET).remove(paths)
        if (error) throw new UpstreamError(`storage remove failed: ${error.message}`)
      },

      async createSignedUrls(paths, expiresInSec) {
        if (paths.length === 0) return []
        const { data, error } = await client.storage.from(IMAGE_BUCKET).createSignedUrls(paths, expiresInSec)
        if (error || !data) throw new UpstreamError(`storage signed urls failed: ${error?.message ?? 'no data'}`)
        const byPath = new Map(data.map((d) => [d.path, d.error ? null : d.signedUrl]))
        return paths.map((p) => byPath.get(p) ?? null)
      },

      async insertSaved(row) {
        const { data, error } = await client.from('saved_results').insert(row).select(SAVED_COLUMNS).single()
        if (error || !data) throw new UpstreamError(`saved_results insert failed: ${error?.code ?? 'no data'}`)
        return data as SavedRow
      },

      async listSaved() {
        const { data, error } = await client
          .from('saved_results')
          .select(SAVED_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(100)
        if (error || !data) throw new UpstreamError(`saved_results list failed: ${error?.code ?? 'no data'}`)
        return data as SavedRow[]
      },

      async getSaved(id) {
        const { data, error } = await client.from('saved_results').select(SAVED_COLUMNS).eq('id', id).maybeSingle()
        if (error) throw new UpstreamError(`saved_results get failed: ${error.code}`)
        return (data as SavedRow | null) ?? null
      },

      async deleteSaved(id) {
        const { data, error } = await client.from('saved_results').delete().eq('id', id).select(SAVED_COLUMNS)
        if (error || !data) throw new UpstreamError(`saved_results delete failed: ${error?.code ?? 'no data'}`)
        return (data[0] as SavedRow | undefined) ?? null
      },
    }
  }
}
