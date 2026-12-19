import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import ResultView from '../components/ResultView'
import { ApiError, apiFetch } from '../lib/api'
import { formatDate, type SavedDetail as Saved } from '../lib/types'

/** 저장 상세: 저장한 결과 전체 + [삭제] (확인 창) */
export default function SavedDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [item, setItem] = useState<Saved | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<Saved>(`/api/saved/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(setItem)
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
        if (e instanceof ApiError && e.status === 404) return setNotFound(true)
        setError(e instanceof ApiError ? e.message : '저장한 코디를 불러오지 못했습니다.')
      })
    return () => controller.abort()
  }, [id, navigate])

  async function handleDelete() {
    if (!item || deleting) return
    if (!window.confirm('이 코디를 삭제할까요? 삭제하면 되돌릴 수 없어요.')) return
    setDeleting(true)
    setError(null)
    try {
      await apiFetch<null>(`/api/saved/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
      navigate('/saved', { replace: true })
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
      if (e instanceof ApiError && e.status === 404) return navigate('/saved', { replace: true })
      setError(e instanceof ApiError ? e.message : '삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.')
      setDeleting(false)
    }
  }

  if (notFound) {
    return (
      <section className="stack">
        <h1>저장 상세</h1>
        <div className="card center">
          <p>찾을 수 없습니다. 삭제되었거나 없는 코디예요.</p>
          <Link to="/saved">저장 목록으로</Link>
        </div>
      </section>
    )
  }

  return (
    <section className="stack">
      <p className="small">
        <Link to="/saved">← 저장 목록</Link>
      </p>
      <h1>저장한 코디</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!item && !error && <p className="muted">불러오는 중…</p>}
      {item && (
        <>
          <p className="muted small">{formatDate(item.createdAt)} 저장</p>
          <ResultView result={item.result} targetUrl={item.targetImageUrl} ownedUrls={item.ownedImageUrls} />
          <button type="button" className="danger-button" onClick={handleDelete} disabled={deleting}>
            {deleting ? '삭제 중…' : '삭제'}
          </button>
        </>
      )}
    </section>
  )
}
