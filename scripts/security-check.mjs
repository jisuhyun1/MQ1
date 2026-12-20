// 보안 점검 스크립트 (docs/4_FINAL_CHECKLIST.md 🔑 항목). 사용자가 자기 테스트 계정으로 직접 실행한다.
// 토큰 · 비밀번호는 화면 · 파일에 출력하지 않는다. 채팅에 붙여 넣지 말 것.
//
//   node scripts/security-check.mjs            # 기본 점검 (AI 호출 없음, 횟수 차감 없음)
//   node scripts/security-check.mjs --quota    # + S-37 · S-38: B 계정의 오늘 분석 횟수를 모두 써 버림 (24시간 0회)
//
// 계정 정보: 환경변수 TEST_A_EMAIL / TEST_A_PASSWORD / TEST_B_EMAIL / TEST_B_PASSWORD, 없으면 물어본다(비밀번호는 안 보임).
// Supabase URL · 공개 키는 front/.env 에서 읽는다. API 주소는 API_BASE (기본: 배포 주소).

import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const env = Object.fromEntries(
  readFileSync(join(root, 'front/.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const SB = env.VITE_SUPABASE_URL
const KEY = env.VITE_SUPABASE_ANON_KEY
const API = process.env.API_BASE ?? 'https://outfit-mvp-api.onrender.com'
const QUOTA = process.argv.includes('--quota')
const fixture = (name) => new Blob([readFileSync(join(root, 'back/test/fixtures', name))], { type: mime(name) })
function mime(n) {
  return n.endsWith('.png') ? 'image/png' : n.endsWith('.webp') ? 'image/webp' : 'image/jpeg'
}

const results = []
function record(id, ok, detail) {
  results.push({ id, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${id}  ${detail}`)
}

// ---------- 입력 ----------
async function ask(question, hidden = false) {
  if (hidden && process.stdin.isTTY) return askHidden(question)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise((r) => rl.question(question, r))
  rl.close()
  return answer.trim()
}
// 비밀번호 입력: 글자 대신 * 를 보여 준다 (raw 모드로 한 글자씩 읽음).
function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          process.stdout.write('\n')
          return resolve(value)
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false)
          process.stdout.write('\n')
          process.exit(130)
        }
        if (ch === '\b' || ch === '\u007f') {
          if (value.length) {
            value = value.slice(0, -1)
            process.stdout.write('\b \b')
          }
          continue
        }
        if (ch >= ' ') {
          value += ch
          process.stdout.write('*')
        }
      }
    }
    stdin.on('data', onData)
  })
}
async function creds(who) {
  const email = process.env[`TEST_${who}_EMAIL`] || (await ask(`${who} 계정 이메일: `))
  let password = process.env[`TEST_${who}_PASSWORD`] || (await ask(`${who} 계정 비밀번호(* 로 표시): `, true))
  while (/[^\x20-\x7e]/.test(password)) {
    console.log('  비밀번호에 한글 등 영문이 아닌 글자가 들어갔어요. 한/영 키를 영문으로 바꾸고 다시 입력해 주세요.')
    password = await ask(`${who} 계정 비밀번호(* 로 표시): `, true)
  }
  return { email, password }
}

// ---------- Supabase 직접 호출 ----------
async function signIn({ email, password }) {
  const r = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`로그인 실패 (${email}): ${j.error_description ?? j.msg ?? r.status}`)
  return { token: j.access_token, id: j.user.id }
}
const sbHeaders = (token, extra = {}) => ({ apikey: KEY, Authorization: `Bearer ${token}`, ...extra })
const rest = (token, path, init = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: sbHeaders(token, { 'Content-Type': 'application/json', Prefer: 'return=representation', ...(init.headers ?? {}) }) })
const api = (token, path, init = {}) =>
  fetch(`${API}${path}`, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } })

function okResult(owned = 1) {
  const checks = [{ index: 0, status: 'ok', item: '흰 셔츠' }]
  for (let i = 1; i <= owned; i++) checks.push({ index: i, status: 'ok', item: `가진 옷 ${i}` })
  return {
    recognized: true,
    image_checks: checks,
    score: 80,
    sub_scores: { color: 80, style: 80, balance: 80 },
    summary: '보안 점검용 테스트 항목',
    good_points: ['테스트'],
    weak_points: ['테스트'],
    best_combination: { owned_indexes: [1], reason: '테스트' },
    recommendations: [{ suggestion: '테스트', reason: '테스트' }],
  }
}
function saveForm(result, { target = 'target.jpg', owned = ['owned-pants.png'] } = {}) {
  const f = new FormData()
  f.append('target', fixture(target), target)
  for (const o of owned) f.append('owned', fixture(o), o)
  f.append('result', typeof result === 'string' ? result : JSON.stringify(result))
  return f
}

// ---------- 점검 ----------
async function main() {
  console.log(`API: ${API}\nSupabase: ${SB}\n`)
  const A = await signIn(await creds('A'))
  const B = await signIn(await creds('B'))
  if (A.id === B.id) throw new Error('A와 B는 서로 다른 계정이어야 합니다.')
  console.log('\n로그인 완료 (토큰은 출력하지 않음)\n')

  // B 저장 항목 만들기 (AI 호출 없음)
  let r = await api(B.token, '/api/saved', { method: 'POST', body: saveForm(okResult()) })
  const bItem = await r.json()
  if (r.status !== 201 && r.status !== 200) throw new Error(`B 저장 항목 생성 실패: ${r.status} ${JSON.stringify(bItem)}`)
  const bId = bItem.id
  const bFolder = `${B.id}/saved/${bId}`

  // S-12 · S-13 · S-14 IDOR
  r = await api(A.token, `/api/saved/${bId}`)
  record('S-12', r.status === 404, `A가 B 항목 조회 → ${r.status}`)
  r = await api(A.token, `/api/saved/${bId}`, { method: 'DELETE' })
  const stillThere = (await api(B.token, `/api/saved/${bId}`)).status === 200
  record('S-13', r.status === 404 && stillThere, `A가 B 항목 삭제 → ${r.status}, B 항목 남아 있음=${stillThere}`)
  const listA = await (await api(A.token, '/api/saved')).json()
  const listB = await (await api(B.token, '/api/saved')).json()
  record('S-14', !listA.items.some((i) => i.id === bId) && listB.items.some((i) => i.id === bId), `A 목록 ${listA.items.length}개에 B 항목 없음, B 목록에 있음`)

  // S-19 ~ S-22 REST 직접
  r = await rest(A.token, 'saved_results?select=id,user_id')
  let rows = await r.json()
  record('S-19', Array.isArray(rows) && rows.every((x) => x.user_id === A.id), `A 토큰 REST 조회 ${Array.isArray(rows) ? rows.length : r.status}행, 모두 A 것`)
  r = await rest(A.token, 'saved_results', {
    method: 'POST',
    body: JSON.stringify({ user_id: B.id, score: 1, result: {}, target_image_path: 'x', owned_image_paths: ['y'] }),
  })
  const insErr = r.ok ? null : (await r.json()).code
  // 42501 = 권한 · RLS 거절 (형식 오류가 아니라 정책 때문에 막혔는지 확인)
  record('S-20', !r.ok && insErr === '42501', `user_id=B로 insert → ${r.status} (${insErr})`)
  r = await rest(A.token, `ai_usage?user_id=eq.${A.id}`, { method: 'DELETE' })
  rows = r.ok ? await r.json() : null
  record('S-21', !r.ok || rows.length === 0, `ai_usage DELETE → ${r.status}, 삭제 ${rows ? rows.length : 0}건`)
  r = await rest(A.token, `saved_results?user_id=eq.${A.id}`, { method: 'PATCH', body: JSON.stringify({ score: 100 }) })
  rows = r.ok ? await r.json() : null
  record('S-22', !r.ok || rows.length === 0, `saved_results 점수 수정 → ${r.status}, 수정 ${rows ? rows.length : 0}건`)

  // S-25 · S-26 Storage
  r = await fetch(`${SB}/storage/v1/object/list/outfit-images`, {
    method: 'POST',
    headers: sbHeaders(A.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefix: bFolder }),
  })
  const listed = r.ok ? await r.json() : []
  const dl = await fetch(`${SB}/storage/v1/object/authenticated/outfit-images/${bFolder}/target.jpg`, { headers: sbHeaders(A.token) })
  record('S-25', listed.length === 0 && !dl.ok, `A가 B 폴더 목록 ${listed.length}개, 다운로드 → ${dl.status}`)
  const up = await fetch(`${SB}/storage/v1/object/outfit-images/${B.id}/saved/evil.jpg`, {
    method: 'POST',
    headers: sbHeaders(A.token, { 'Content-Type': 'image/jpeg' }),
    body: fixture('target.jpg'),
  })
  await fetch(`${SB}/storage/v1/object/outfit-images`, {
    method: 'DELETE',
    headers: sbHeaders(A.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: [`${bFolder}/target.jpg`] }),
  })
  const bStill = await fetch(`${SB}/storage/v1/object/authenticated/outfit-images/${bFolder}/target.jpg`, { headers: sbHeaders(B.token) })
  record('S-26', !up.ok && bStill.ok, `A가 B 폴더에 업로드 → ${up.status}, A 삭제 시도 후 B 사진 남아 있음=${bStill.ok}`)

  // S-30 · S-31 업로드 검증 (검증이 횟수 차감보다 먼저라 횟수 안 씀)
  const html = new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/jpeg' })
  const exe = new Blob([Buffer.from('MZ\x90\x00\x03\x00\x00\x00 this is not an image')], { type: 'image/jpeg' })
  for (const [label, blob] of [['HTML', html], ['실행 파일', exe]]) {
    const f = new FormData()
    f.append('target', blob, 'photo.jpg')
    f.append('owned', fixture('owned-pants.png'), 'owned-pants.png')
    r = await api(A.token, '/api/analyze', { method: 'POST', body: f })
    record('S-30', r.status === 400, `${label}을 .jpg로 업로드 → ${r.status}`)
  }
  let f = new FormData()
  f.append('target', fixture('target.jpg'), 'target.jpg')
  for (let i = 0; i < 4; i++) f.append('owned', fixture('owned-pants.png'), `o${i}.png`)
  r = await api(A.token, '/api/analyze', { method: 'POST', body: f })
  record('S-31', r.status === 400, `사진 5장 → ${r.status}`)
  f = new FormData()
  const big = Buffer.concat([readFileSync(join(root, 'back/test/fixtures/target.jpg')), Buffer.alloc(10 * 1024 * 1024)])
  f.append('target', new Blob([big], { type: 'image/jpeg' }), 'big.jpg')
  f.append('owned', fixture('owned-pants.png'), 'owned-pants.png')
  r = await api(A.token, '/api/analyze', { method: 'POST', body: f })
  record('S-31', r.status === 400 || r.status === 413, `10MB 사진 → ${r.status}`)

  // S-32 · S-33 저장 결과 조작
  const bad = [
    ['점수 150', { ...okResult(), score: 150 }],
    ['recognized=false', { ...okResult(), recognized: false }],
    ['이상한 필드', { ...okResult(), admin: true }],
    ['JSON 아님', 'not json{'],
  ]
  for (const [label, res] of bad) {
    r = await api(A.token, '/api/saved', { method: 'POST', body: saveForm(res) })
    if (r.ok) await api(A.token, `/api/saved/${(await r.json()).id}`, { method: 'DELETE' })
    record('S-32', r.status === 400, `${label} 저장 → ${r.status}`)
  }
  r = await api(A.token, '/api/saved', { method: 'POST', body: saveForm({ ...okResult(), summary: '<script>alert(1)</script><img src=x onerror=alert(1)>' }) })
  if (r.ok) {
    const it = await r.json()
    const back = await (await api(A.token, `/api/saved/${it.id}`)).json()
    record('S-33', back.result.summary.includes('<script>'), `<script> 결과 저장 → ${r.status}, 글자 그대로 저장됨 (화면은 React가 글자로 표시, innerHTML 0건)`)
    await api(A.token, `/api/saved/${it.id}`, { method: 'DELETE' })
  } else {
    record('S-33', r.status === 400, `<script> 결과 저장 → ${r.status}`)
  }

  // S-29 B 항목 삭제 → Storage 비워짐
  r = await api(B.token, `/api/saved/${bId}`, { method: 'DELETE' })
  const left = await (
    await fetch(`${SB}/storage/v1/object/list/outfit-images`, {
      method: 'POST',
      headers: sbHeaders(B.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: bFolder }),
    })
  ).json()
  record('S-29', r.status === 204 && left.length === 0, `B 항목 삭제 → ${r.status}, 폴더에 남은 사진 ${left.length}장`)

  // S-37 · S-38 (선택) — B 계정 횟수를 모두 씀
  if (QUOTA) {
    const rpc = async () => (await rest(B.token, 'rpc/consume_analysis_quota', { method: 'POST', body: JSON.stringify({ p_limit: 10 }) })).json()
    const me = await (await api(B.token, '/api/me')).json()
    for (let i = 0; i < me.remainingAnalyses - 1; i++) await rpc()
    const burst = await Promise.all(Array.from({ length: 5 }, rpc))
    const wins = burst.filter((n) => n >= 0).length
    record('S-38', wins <= 1, `남은 1회에서 동시 5번 → 성공 ${wins}번 (응답 ${JSON.stringify(burst)})`)
    f = new FormData()
    f.append('target', fixture('target.jpg'), 'target.jpg')
    f.append('owned', fixture('owned-pants.png'), 'owned-pants.png')
    r = await api(B.token, '/api/analyze', { method: 'POST', body: f })
    const body = await r.json()
    record('S-37', r.status === 429, `횟수 0에서 분석 → ${r.status} "${body.error}"`)
  }

  // S-15 로그아웃 후 이전 토큰 (마지막에)
  await fetch(`${SB}/auth/v1/logout?scope=local`, { method: 'POST', headers: sbHeaders(A.token) })
  r = await api(A.token, '/api/me')
  console.log(`ℹ️  S-15  로그아웃 후 이전 토큰으로 /api/me → ${r.status} (401이면 즉시 차단, 200이면 만료(1시간)까지 유효 — 기록만)`)

  const fails = results.filter((x) => !x.ok)
  console.log(`\n결과: ${results.length - fails.length}/${results.length} 통과${fails.length ? ` — 실패: ${fails.map((x) => x.id).join(', ')}` : ''}`)
  console.log('이 결과 화면(✅/❌ 줄)만 채팅에 붙여 넣어 주세요. 토큰 · 비밀번호는 출력되지 않습니다.')
}

main().catch((e) => {
  console.error(`\n중단: ${e.message}`)
  process.exit(1)
})
