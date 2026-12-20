import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAnalysis, type Photo } from '../analysis/analysisContext'
import AnalyzingDialog from '../components/AnalyzingDialog'
import { ApiError, apiFetch } from '../lib/api'
import { ImageError, pickFiles, prepareImage } from '../lib/image'
import { statusReason, type AnalyzeResponse, type Me } from '../lib/types'

const MAX_OWNED = 3

/** 새 분석: 사진 규칙 안내 → 사고 싶은 옷 1장 + 가진 옷 1~3장 → [분석하기] */
export default function Analyze() {
  const navigate = useNavigate()
  const store = useAnalysis()
  const { target, owned, problems } = store

  const [remaining, setRemaining] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const inFlight = useRef(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch<Me>('/api/me', { signal: controller.signal })
      .then((me) => setRemaining(me.remainingAnalyses))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return
        if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
        setError(e instanceof ApiError ? e.message : '남은 분석 횟수를 불러오지 못했습니다.')
      })
    return () => {
      controller.abort()
      abortRef.current?.abort() // 분석 중에 화면을 떠나면 요청 취소
    }
  }, [navigate])

  /** 파일을 골라 축소한 사진으로 만든다. 실패한 파일은 안내만 하고 건너뛴다. */
  async function choose(options: { camera?: boolean; multiple?: boolean; max: number }): Promise<Photo[]> {
    const files = await pickFiles(options)
    if (files.length === 0) return []
    setError(null)
    setPreparing(true)
    const photos: Photo[] = []
    const messages: string[] = []
    if (files.length > options.max) messages.push(`가진 옷은 ${MAX_OWNED}장까지만 올릴 수 있어서 ${options.max}장만 골랐어요.`)
    try {
      for (const file of files.slice(0, options.max)) {
        try {
          const img = await prepareImage(file)
          photos.push(store.createPhoto(img.blob, img.name))
        } catch (e) {
          messages.push(e instanceof ImageError ? e.message : '사진을 처리할 수 없어요.')
        }
      }
    } finally {
      setPreparing(false)
    }
    if (messages.length) setError([...new Set(messages)].join(' '))
    return photos
  }

  async function addTarget(camera: boolean) {
    const [photo] = await choose({ camera, max: 1 })
    if (photo) store.setTarget(photo)
  }

  async function addOwned(camera: boolean) {
    const photos = await choose({ camera, multiple: !camera, max: MAX_OWNED - owned.length })
    if (photos.length) store.setOwned([...owned, ...photos].slice(0, MAX_OWNED))
  }

  async function replaceOwned(id: string) {
    const [photo] = await choose({ max: 1 })
    if (photo) store.setOwned(owned.map((p) => (p.id === id ? photo : p)))
  }

  async function handleAnalyze() {
    if (inFlight.current) return // 연타 방지
    if (!target) return setError('사고 싶은 옷 사진을 올려 주세요.')
    if (owned.length === 0) return setError('가진 옷 사진을 1장 이상 올려 주세요.')
    if (remaining === 0) return setError('오늘 분석 횟수를 모두 사용했어요. 내일 다시 이용해 주세요.')

    inFlight.current = true
    setAnalyzing(true)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller

    const form = new FormData()
    form.append('target', target.blob, target.name)
    owned.forEach((p) => form.append('owned', p.blob, p.name))

    try {
      const res = await apiFetch<AnalyzeResponse>('/api/analyze', { body: form, signal: controller.signal })
      setRemaining(res.remainingAnalyses)
      const photos = [target, ...owned]
      const nextProblems: Record<string, string> = {}
      for (const check of res.result.image_checks) {
        const reason = statusReason(check.status)
        const photo = photos[check.index]
        if (reason && photo) nextProblems[photo.id] = reason
      }
      store.setProblems(nextProblems)
      store.setLast({ result: res.result, target, owned, savedId: null })
      navigate('/result')
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true })
      if (e instanceof ApiError && e.status === 429) setRemaining(0)
      // AI 실패(502)도 서버에서 횟수 1회가 이미 차감됨 → 화면 숫자도 맞춘다.
      if (e instanceof ApiError && e.status === 502) setRemaining((r) => (r === null ? r : Math.max(0, r - 1)))
      setError(e instanceof ApiError ? e.message : '분석하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      inFlight.current = false
      if (!controller.signal.aborted) setAnalyzing(false)
    }
  }

  const busy = preparing || analyzing
  const noQuota = remaining === 0
  const canAnalyze = !!target && owned.length > 0 && !busy && !noQuota

  return (
    <section className="stack">
      <h1>새 분석</h1>

      <p className="quota">
        {remaining === null ? (
          <span className="muted">남은 횟수 불러오는 중…</span>
        ) : (
          <>
            오늘 남은 분석 <strong>{remaining}</strong>회
          </>
        )}
      </p>

      <div className="card rules-box">
        <h2>사진 규칙</h2>
        <ul>
          <li>평가할 옷 <strong>한 벌</strong>이 잘 보이게 올려 주세요. 다른 옷이 조금 같이 보이면 가장 잘 보이는 옷으로 평가해요.</li>
          <li>입고 찍은 사진도 괜찮지만, <strong>상의와 하의가 둘 다 전부 보이는 전신 사진</strong>은 인식할 수 없어요.</li>
          <li>옷이 사진 가운데에 또렷하게 보여야 해요. (흐리거나 잘린 사진 ✕)</li>
          <li>상의 · 하의 · 아우터 · 원피스만 돼요. 신발 · 가방 · 악세사리는 평가하지 않아요.</li>
          <li>JPG · PNG · WEBP 사진만, 한 장에 5MB 이하.</li>
        </ul>
        <p className="notice">사진은 AI 분석을 위해 Google로 전송됩니다.</p>
      </div>

      <div className="card">
        <h2>사고 싶은 옷 (1장)</h2>
        {target ? (
          <PhotoTile
            photo={target}
            problem={problems[target.id]}
            disabled={busy}
            onReplace={() => addTarget(false)}
            onRemove={() => store.setTarget(null)}
          />
        ) : (
          <AddButtons disabled={busy} onPick={addTarget} />
        )}
      </div>

      <div className="card">
        <h2>
          가진 옷 (1~3장) <span className="muted small">{owned.length}/{MAX_OWNED}</span>
        </h2>
        <div className="tiles">
          {owned.map((p) => (
            <PhotoTile
              key={p.id}
              photo={p}
              problem={problems[p.id]}
              disabled={busy}
              onReplace={() => replaceOwned(p.id)}
              onRemove={() => store.setOwned(owned.filter((o) => o.id !== p.id))}
            />
          ))}
        </div>
        {owned.length < MAX_OWNED && <AddButtons disabled={busy} onPick={addOwned} />}
      </div>

      {preparing && <p className="muted">사진 준비 중…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {noQuota && <p className="error">오늘 분석 횟수를 모두 사용했어요. 내일 다시 이용해 주세요.</p>}

      <button type="button" className="primary" onClick={handleAnalyze} disabled={!canAnalyze}>
        {analyzing ? '분석 중…' : '분석하기'}
      </button>
      {analyzing && <AnalyzingDialog />}
      {!target || owned.length === 0 ? (
        <p className="muted small center">사고 싶은 옷 1장과 가진 옷 1장 이상을 올리면 분석할 수 있어요.</p>
      ) : null}
    </section>
  )
}

function AddButtons({ disabled, onPick }: { disabled: boolean; onPick: (camera: boolean) => void }) {
  return (
    <div className="add-buttons">
      <button type="button" className="secondary" disabled={disabled} onClick={() => onPick(true)}>
        카메라로 찍기
      </button>
      <button type="button" className="secondary" disabled={disabled} onClick={() => onPick(false)}>
        갤러리에서 고르기
      </button>
    </div>
  )
}

function PhotoTile({
  photo,
  problem,
  disabled,
  onReplace,
  onRemove,
}: {
  photo: Photo
  problem?: string
  disabled: boolean
  onReplace: () => void
  onRemove: () => void
}) {
  return (
    <figure className={`tile${problem ? ' tile-problem' : ''}`}>
      <img src={photo.url} alt="올린 사진 미리보기" />
      {problem && <figcaption className="error small">{problem}</figcaption>}
      <div className="tile-actions">
        <button type="button" className="link" disabled={disabled} onClick={onReplace}>
          바꾸기
        </button>
        <button type="button" className="link danger" disabled={disabled} onClick={onRemove}>
          삭제
        </button>
      </div>
    </figure>
  )
}
