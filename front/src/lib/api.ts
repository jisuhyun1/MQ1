import { supabase } from './supabase'

// 백엔드 API 호출 함수. 모든 요청에 Authorization: Bearer <로그인 토큰>을 붙인다.

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:8000').replace(
  /\/+$/,
  '',
)

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}

/**
 * 백엔드 API를 호출한다.
 * - path: '/api/me' 처럼 '/'로 시작하는 경로
 * - body가 FormData면 Content-Type을 브라우저에 맡기고, 객체면 JSON으로 보낸다.
 * - 401이면 로그아웃 처리 후 ApiError(401)을 던진다 (화면은 로그인으로 이동).
 */
export async function apiFetch<T>(
  path: string,
  options: { method?: string; body?: FormData | object; signal?: AbortSignal } = {},
): Promise<T> {
  const token = await getAccessToken()
  if (!token) {
    throw new ApiError(401, '로그인이 필요합니다.')
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  let body: BodyInit | undefined
  if (options.body instanceof FormData) {
    body = options.body
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  let res: Response
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? (body ? 'POST' : 'GET'),
      headers,
      body,
      signal: options.signal,
    })
  } catch {
        if (options.signal?.aborted) throw new ApiError(0, '요청이 취소되었습니다.')
    throw new ApiError(0, '서버에 연결할 수 없습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.')
  }

  if (res.status === 401) {
    await supabase.auth.signOut()
    throw new ApiError(401, '로그인이 만료되었습니다. 다시 로그인해 주세요.')
  }

  const data: unknown = res.status === 204 ? null : await res.json().catch(() => null)

  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    throw new ApiError(res.status, message)
  }

  return data as T
}
