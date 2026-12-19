import { createContext, useContext } from 'react'
import type { AnalysisResult } from '../lib/types'

/** 화면에 올린 사진 하나 (축소된 JPEG + 미리보기 주소) */
export interface Photo {
  id: string
  blob: Blob
  name: string
  url: string
}

/** 마지막 분석 결과와, 그 분석에 쓴 사진들 */
export interface LastAnalysis {
  result: AnalysisResult
  target: Photo
  owned: Photo[]
  savedId: string | null
}

export interface AnalysisStore {
  target: Photo | null
  owned: Photo[]
  /** 인식 실패한 사진 id → 이유 (새 분석 화면에서 표시) */
  problems: Record<string, string>
  last: LastAnalysis | null
  setTarget(photo: Photo | null): void
  setOwned(photos: Photo[]): void
  setProblems(problems: Record<string, string>): void
  setLast(last: LastAnalysis | null): void
  createPhoto(blob: Blob, name: string): Photo
  /** 사진 · 결과를 모두 비운다 (새 분석 시작) */
  reset(): void
}

export const AnalysisContext = createContext<AnalysisStore | null>(null)

export function useAnalysis(): AnalysisStore {
  const store = useContext(AnalysisContext)
  if (!store) throw new Error('AnalysisProvider 밖에서 useAnalysis를 썼습니다.')
  return store
}
