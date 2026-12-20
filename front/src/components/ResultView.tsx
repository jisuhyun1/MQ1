import { photoLabel, type AnalysisResult } from '../lib/types'

/**
 * 분석 결과 표시 (결과 화면 · 저장 상세 공용).
 * 글은 모두 React가 글자로만 넣는다 (HTML로 해석하지 않음).
 */
export default function ResultView({
  result,
  targetUrl,
  ownedUrls,
}: {
  result: AnalysisResult
  targetUrl: string | null
  ownedUrls: (string | null)[]
}) {
  const urls = [targetUrl, ...ownedUrls]
  const itemName = (index: number) => result.image_checks.find((c) => c.index === index)?.item ?? null
  // 가진 옷이 2장 이상일 때만 "가장 잘 어울리는 조합"을 보여 준다 (PRD F-08).
  const best = result.image_checks.length > 2 ? result.best_combination : null

  return (
    <div className="result">
      <div className="photos">
        {urls.map((url, i) => (
          <figure key={i} className="photo">
            {url ? <img src={url} alt={photoLabel(i)} /> : <div className="photo-missing">사진 없음</div>}
            <figcaption>
              <strong>{photoLabel(i)}</strong>
              {itemName(i) && <span className="muted"> · {itemName(i)}</span>}
            </figcaption>
          </figure>
        ))}
      </div>

      {result.score !== null && (
        <div className="card score-card">
          <div className="total">
            <span className="total-num">{result.score}</span>
            <span className="muted">/ 100점</span>
          </div>
          {result.summary && <p className="summary">{result.summary}</p>}
          {result.sub_scores && (
            <ul className="bars">
              <SubScore label="색 조화" value={result.sub_scores.color} />
              <SubScore label="스타일 통일감" value={result.sub_scores.style} />
              <SubScore label="밸런스" value={result.sub_scores.balance} />
            </ul>
          )}
        </div>
      )}

      {best && (
        <section className="card">
          <h2>가장 잘 어울리는 조합</h2>
          <div className="best">
            {[0, ...best.owned_indexes].map((i) => (
              <figure key={i} className="photo small-photo">
                {urls[i] ? <img src={urls[i]!} alt={photoLabel(i)} /> : <div className="photo-missing">사진 없음</div>}
                <figcaption>{photoLabel(i)}</figcaption>
              </figure>
            ))}
          </div>
          <p>{best.reason}</p>
        </section>
      )}

      {result.good_points && (
        <section className="card">
          <h2>잘 어울리는 점</h2>
          <ul>
            {result.good_points.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </section>
      )}

      {result.weak_points && (
        <section className="card">
          <h2>아쉬운 점</h2>
          <ul>
            {result.weak_points.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </section>
      )}

      {result.recommendations && (
        <section className="card">
          <h2>더 나은 코디 추천</h2>
          <ul>
            {result.recommendations.map((r, i) => (
              <li key={i}>
                <strong>{r.suggestion}</strong>
                <br />
                <span className="muted">{r.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="muted small">AI 평가는 참고용이에요. 같은 사진도 점수가 조금씩 달라질 수 있어요.</p>
    </div>
  )
}

function SubScore({ label, value }: { label: string; value: number }) {
  return (
    <li>
      <span className="bar-label">{label}</span>
      <span className="bar" aria-hidden="true">
        <span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </span>
      <span className="bar-value">{value}</span>
    </li>
  )
}
