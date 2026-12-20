import { useEffect, useState } from 'react'

// 분석 중(20~40초) 기다리는 동안 띄우는 팝업: 단계 문구 · 진행 막대 · 경과 시간 · 돌아가는 팁.
// 진행 막대는 실제 진행률이 아니라 예상 시간 기준의 추정치라 95%에서 멈춘다.

const TIPS = [
  '📸 옷을 바닥이나 침대에 펴 놓고 위에서 찍으면 인식이 잘 돼요.',
  '💡 밝은 곳에서 찍으면 색을 더 정확하게 평가해요. 형광등보다 자연광이 좋아요.',
  '👕 입고 찍을 땐 평가할 옷 한 벌이 사진의 대부분을 차지하게 찍어 주세요.',
  '🚫 머리부터 발끝까지 상의 · 하의가 다 나온 전신 사진은 인식할 수 없어요.',
  '🛍️ 쇼핑몰 상품 사진을 캡처해서 올려도 돼요. 옷이 크게 보이게 잘라 주면 더 좋아요.',
  '🧺 가진 옷을 2~3장 올리면 그중 가장 잘 어울리는 조합을 골라 줘요.',
  '🎨 상의와 하의 중 한쪽에 디테일이 많으면, 다른 쪽은 심플한 게 잘 어울려요.',
  '🧥 계절이 다른 옷끼리는 점수가 낮게 나올 수 있어요. 같은 계절 옷끼리 비교해 보세요.',
  '⭐ 마음에 드는 결과는 [저장]해 두면 저장 목록에서 다시 볼 수 있어요.',
]

const STAGES: { from: number; text: string }[] = [
  { from: 0, text: '사진을 살펴보는 중이에요' },
  { from: 4, text: '가장 잘 어울리는 조합을 고르는 중이에요' },
  { from: 10, text: '색 · 소재 · 실루엣을 꼼꼼히 비교하는 중이에요' },
  { from: 18, text: '평가와 추천을 정리하는 중이에요' },
  { from: 28, text: '점수를 매기고 있어요. 거의 다 됐어요' },
  { from: 40, text: '평소보다 오래 걸리고 있어요. 조금만 더 기다려 주세요' },
]

export default function AnalyzingDialog() {
  const [seconds, setSeconds] = useState(0)
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length))

  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    const tipTimer = setInterval(() => setTip((t) => (t + 1) % TIPS.length), 6000)
    return () => {
      clearInterval(timer)
      clearInterval(tipTimer)
    }
  }, [])

  const stage = [...STAGES].reverse().find((s) => seconds >= s.from)!.text
  const percent = Math.round(95 * (1 - Math.exp(-seconds / 12)))

  return (
    <div className="overlay">
      <div className="dialog card" role="dialog" aria-modal="true" aria-labelledby="analyzing-title">
        <h2 id="analyzing-title">AI가 코디를 분석하고 있어요</h2>
        <p className="stage" aria-live="polite">
          {stage}
        </p>
        <div
          className="progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label="예상 진행률"
        >
          <div className="progress-bar" style={{ width: `${percent}%` }} />
        </div>
        <p className="muted small">
          {seconds}초 지났어요 · 보통 20~40초 걸려요
        </p>
        <div className="tip">
          <strong>기다리는 동안 팁</strong>
          <p key={tip}>{TIPS[tip]}</p>
        </div>
        <p className="muted small">이 화면을 나가지 말고 기다려 주세요.</p>
      </div>
    </div>
  )
}
