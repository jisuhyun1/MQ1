import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError, apiFetch } from '../lib/api'
import { formatDate, type SavedListItem } from '../lib/types'

/** 저장 목록: 썸네일 + 총점 + 날짜 (최신순) */
export default function SavedList() {
  const navigate = useNavigate()
  const [items, setItems] = useState<SavedListItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<{ items: SavedListItem[] }>('/api/saved', { signal: controller.signal })
      .then((data) => setItems(data.items))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
        setError(e instanceof ApiError ? e.message : '저장 목록을 불러오지 못했습니다.')
      })
    return () => controller.abort()
  }, [navigate])

  return (
    <section className="stack">
      <h1>저장 목록</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!items && !error && <p className="muted">불러오는 중…</p>}
      {items && items.length === 0 && (
        <div className="card center">
          <p>저장한 코디가 없어요.</p>
          <Link to="/analyze">새 분석하러 가기</Link>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="saved-list">
          {items.map((item) => (
            <li key={item.id}>
              <Link to={`/saved/${item.id}`} className="saved-card">
                {item.thumbnailUrl ? (
                  <img src={item.thumbnailUrl} alt="사고 싶은 옷" />
                ) : (
                  <div className="photo-missing">사진 없음</div>
                )}
                <div>
                  <p className="saved-score">
                    <strong>{item.score}</strong>점
                  </p>
                  {item.summary && <p className="saved-summary">{item.summary}</p>}
                  <p className="muted small">{formatDate(item.createdAt)}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
