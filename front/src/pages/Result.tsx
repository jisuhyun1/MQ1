import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAnalysis } from '../analysis/analysisContext'
import ResultView from '../components/ResultView'
import { ApiError, apiFetch } from '../lib/api'
import { photoLabel, statusReason, type SavedDetail } from '../lib/types'

/** 분석 결과: 점수 · 평가 · 추천 · 최적 조합 + [저장]. 인식 실패면 문제 사진과 이유. */
export default function Result() {
  const navigate = useNavigate()
  const store = useAnalysis()
  const { last } = store
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)

  if (!last) {
    return (
      <section className="stack">
        <h1>분석 결과</h1>
        <p className="muted">표시할 분석 결과가 없어요. (새로고침하면 결과가 사라져요)</p>
        <Link to="/analyze" className="primary button-link">
          새 분석하기
        </Link>
      </section>
    )
  }

  const photos = [last.target, ...last.owned]

  if (!last.result.recognized) {
    const failed = last.result.image_checks.filter((c) => c.status !== 'ok')
    return (
      <section className="stack">
        <h1>분석 결과</h1>
        <div className="card fail-box">
          <h2>인식할 수 없습니다</h2>
          <p className="muted small">아래 사진이 사진 규칙에 맞지 않아 평가하지 않았어요. 이번 분석도 횟수에 포함돼요.</p>
          <ul className="fail-list">
            {failed.map((c) => (
              <li key={c.index}>
                {photos[c.index] && <img src={photos[c.index]!.url} alt={photoLabel(c.index)} />}
                <div>
                  <strong>{photoLabel(c.index)}</strong>
                  <p className="error small">{statusReason(c.status)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <button type="button" className="primary" onClick={() => navigate('/analyze')}>
          문제 사진만 바꾸고 다시 분석하기
        </button>
      </section>
    )
  }

  async function handleSave() {
    if (!last || last.savedId || inFlight.current) return // 중복 저장 방지
    inFlight.current = true
    setSaving(true)
    setError(null)
    const form = new FormData()
    form.append('result', JSON.stringify(last.result))
    form.append('target', last.target.blob, last.target.name)
    last.owned.forEach((p) => form.append('owned', p.blob, p.name))
    try {
      const saved = await apiFetch<SavedDetail>('/api/saved', { body: form })
      store.setLast({ ...last, savedId: saved.id })
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
      setError(e instanceof ApiError ? e.message : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  function handleNew() {
    store.reset()
    navigate('/analyze')
  }

  return (
    <section className="stack">
      <h1>분석 결과</h1>
      <ResultView result={last.result} targetUrl={last.target.url} ownedUrls={last.owned.map((p) => p.url)} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="primary" onClick={handleSave} disabled={saving || !!last.savedId}>
          {last.savedId ? '저장됨 ✓' : saving ? '저장 중…' : '저장'}
        </button>
        <button type="button" className="secondary" onClick={handleNew}>
          새 분석하기
        </button>
      </div>
      {last.savedId && (
        <p className="center small">
          <Link to={`/saved/${last.savedId}`}>저장한 코디 보기</Link>
        </p>
      )}
    </section>
  )
}
