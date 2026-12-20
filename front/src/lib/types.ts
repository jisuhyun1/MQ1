// 백엔드 응답 형식 (기술명세서 7, 7.1)

export type ImageStatus = 'ok' | 'not_clothing' | 'top_and_bottom' | 'multiple_items' | 'unclear'

export interface ImageCheck {
  index: number
  status: ImageStatus
  item: string | null
}

export interface AnalysisResult {
  recognized: boolean
  image_checks: ImageCheck[]
  score: number | null
  sub_scores: { color: number; style: number; balance: number } | null
  summary: string | null
  good_points: string[] | null
  weak_points: string[] | null
  best_combination: { owned_indexes: number[]; reason: string } | null
  recommendations: { suggestion: string; reason: string }[] | null
}

export interface AnalyzeResponse {
  result: AnalysisResult
  remainingAnalyses: number
}

export interface Me {
  userId: string
  email: string | null
  remainingAnalyses: number
}

export interface SavedDetail {
  id: string
  score: number
  result: AnalysisResult
  createdAt: string
  targetImageUrl: string | null
  ownedImageUrls: (string | null)[]
}

export interface SavedListItem {
  id: string
  score: number
  summary: string | null
  createdAt: string
  thumbnailUrl: string | null
}

/** 인식 실패 이유 (기술명세서 7.1 표) */
export const STATUS_REASON: Record<Exclude<ImageStatus, 'ok'>, string> = {
  not_clothing: '옷이 보이지 않아요.',
  top_and_bottom: '상의와 하의가 둘 다 전부 보여요. 평가할 옷 한 벌이 주로 보이게 찍어 주세요.',
  multiple_items: '옷이 여러 벌이라 어떤 옷을 평가할지 알 수 없어요. 한 벌만 올려 주세요.',
  unclear: '사진이 흐리거나 잘려서 알아볼 수 없어요.',
}

export function statusReason(status: ImageStatus): string | null {
  return status === 'ok' ? null : STATUS_REASON[status]
}

/** 사진 번호 → 이름. 0 = 사고 싶은 옷, 1~3 = 가진 옷 */
export function photoLabel(index: number): string {
  return index === 0 ? '사고 싶은 옷' : `가진 옷 ${index}`
}

export function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
