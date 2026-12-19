import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnalysisContext, type AnalysisStore, type LastAnalysis, type Photo } from './analysisContext'

/**
 * 새 분석 ↔ 결과 화면이 함께 쓰는 사진 · 결과 상태 (메모리에만 보관).
 * 로그인한 화면(Layout) 안에 두므로 로그아웃하면 사라진다. 새로고침해도 사라진다 (사진을 서버에 남기지 않음).
 */
export function AnalysisProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Photo | null>(null)
  const [owned, setOwned] = useState<Photo[]>([])
  const [problems, setProblems] = useState<Record<string, string>>({})
  const [last, setLast] = useState<LastAnalysis | null>(null)
  const urls = useRef<string[]>([])

  useEffect(() => {
    const created = urls.current
    return () => created.forEach((u) => URL.revokeObjectURL(u))
  }, [])

  const store = useMemo<AnalysisStore>(
    () => ({
      target,
      owned,
      problems,
      last,
      setTarget,
      setOwned,
      setProblems,
      setLast,
      createPhoto(blob, name) {
        const url = URL.createObjectURL(blob)
        urls.current.push(url)
        return { id: crypto.randomUUID(), blob, name, url }
      },
      reset() {
        setTarget(null)
        setOwned([])
        setProblems({})
        setLast(null)
      },
    }),
    [target, owned, problems, last],
  )

  return <AnalysisContext.Provider value={store}>{children}</AnalysisContext.Provider>
}
