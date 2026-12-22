# 코디 조합 평가 (Aiffel Agent 4기 MQ1)

**사고 싶은 옷 사진과 내가 가진 옷 사진을 올리면, AI가 조합 점수 · 평가 · 더 나은 코디를 알려 주는 모바일 웹 서비스**입니다.
매장 · 온라인에서 옷을 사기 전에 "이 옷, 내 옷이랑 어울릴까?"를 바로 확인해 쇼핑 실패를 줄이는 것이 목표입니다.

## 배포 주소

| 구분 | 주소 |
|---|---|
| 서비스 (프론트) | https://outfit-mvp-web.onrender.com |
| API (백엔드) | https://outfit-mvp-api.onrender.com (`/api/health`로 상태 확인) |

> Render 무료 플랜이라 한동안 안 쓰면 잠들어서 **첫 요청은 수십 초** 걸릴 수 있습니다.

## 주요 기능

- 이메일 가입 · 로그인 (가입한 사용자만 사용, 비밀번호 8자 이상 + 대문자 · 소문자 · 숫자)
- 사고 싶은 옷 1장 + 가진 옷 1~3장 업로드 (카메라 · 갤러리)
- AI(Google Gemini)가 가장 잘 어울리는 조합을 고르고 **총점 + 세부 점수 3개(색 조화 · 스타일 통일감 · 밸런스)**, 좋은 점 · 아쉬운 점, 더 나은 코디 추천을 한국어로 표시
- 사진 규칙에 맞지 않는 사진(옷이 아님, 전신 착장 등)은 점수 없이 "인식할 수 없습니다" + 어느 사진인지 · 이유 안내
- 결과 저장 · 저장 목록 · 상세 · 삭제
- 사용자당 하루 분석 10회 제한

## 구성

```
front/  React + Vite + TypeScript  → Render Static Site
back/   Node.js + Express + TypeScript → Render Web Service
DB/     Supabase SQL 마이그레이션 (테이블 · RLS · Storage · 횟수 함수)
docs/   계획 문서 (PRD, 기술명세서, 단위 작업, 최종 체크리스트, 인계 파일)
```

- DB · 인증 · 사진 저장: **Supabase** (서울 리전, 모든 테이블 RLS, 비공개 버킷)
- 백엔드는 **사용자 토큰 + RLS로만** DB에 접근합니다 (service_role 키 사용 안 함).
- 분석용 사진은 서버에 저장하지 않고 Gemini로만 전송합니다. 저장을 누른 결과의 사진만 Storage에 보관합니다.

## 로컬 실행 방법

필요한 것: Node.js 24 (배포와 같은 버전), Supabase 프로젝트(아래 `DB/README.md`대로 SQL 적용), (실제 AI를 쓰려면) Gemini API 키.

### 1. DB 준비
`DB/README.md`의 순서대로 `DB/migrations/001~004` SQL을 Supabase에 적용합니다.
Supabase Auth 설정: 이메일 확인 끔, 비밀번호 정책(8자 + 대문자 · 소문자 · 숫자), Site URL을 프론트 주소로.

### 2. 백엔드
```powershell
cd back
npm install
copy .env.example .env   # 값을 채운다
npm run dev              # http://localhost:8000
```

| 환경변수 | 설명 |
|---|---|
| `PORT` | 서버 포트 (기본 8000) |
| `FRONTEND_ORIGIN` | CORS 허용 출처 (프론트 주소 하나) |
| `SUPABASE_URL` | Supabase 프로젝트 URL |
| `SUPABASE_ANON_KEY` | Supabase **공개(publishable) 키** — 비밀 키는 넣으면 시작이 거부됨 |
| `AI_PROVIDER` | `mock`(키 없이 가짜 응답) 또는 `gemini` |
| `GEMINI_API_KEY` | `AI_PROVIDER=gemini`일 때 필요 (비밀 값, `.env`에만) |
| `GEMINI_MODEL` | 쉼표로 여러 개 = 대체 순서. 예: `gemini-3.6-flash,gemini-3.5-flash-lite` |
| `DAILY_ANALYSIS_LIMIT` | 사용자당 하루 분석 횟수 (기본 10) |

테스트: `npm test` (vitest + supertest, Supabase · AI는 가짜로 대체)

### 3. 프론트엔드
```powershell
cd front
npm install
copy .env.example .env   # 값을 채운다
npm run dev              # http://localhost:5173
```

| 환경변수 | 설명 |
|---|---|
| `VITE_SUPABASE_URL` | Supabase 프로젝트 URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase 공개 키 (프론트에는 공개 값만) |
| `VITE_API_BASE_URL` | 백엔드 주소 (예: `http://localhost:8000`) |

`.env` 파일은 git에 올리지 않습니다 (`.env.example`만 커밋).

## 배포 (Render)

- back: Web Service, Root Directory `back`, Build `npm ci && npm run build`, Start `npm start`, 위 환경변수 설정 (`AI_PROVIDER=gemini`)
- front: Static Site, Root Directory `front`, Build `npm ci && npm run build`, Publish `dist`, Rewrite `/* → /index.html`
- 자세한 내용: `docs/2_TECH_SPEC.md` 10절

## 알려진 한계 (MVP)

- AI 평가는 참고용이며, 같은 사진도 점수가 조금씩 달라질 수 있습니다. 분석에 20~40초 걸립니다.
- AI 쪽 오류로 분석이 실패해도 하루 분석 횟수 1회가 차감됩니다 (안내 문구 표시).
- 이메일 확인 · 비밀번호 찾기 · CAPTCHA · 유출 비밀번호 차단은 MVP 범위 밖입니다 (`docs/4_FINAL_CHECKLIST.md` 5절 운영 전 점검).
- Gemini 무료 등급에서는 업로드한 사진이 Google 서비스 개선에 쓰일 수 있습니다 (업로드 화면에 안내).

## 제출 자료 (Main Quest 01)

| 항목 | 위치 |
|---|---|
| 실행 가능한 웹 서비스 | https://outfit-mvp-web.onrender.com |
| 기획 문서 (PRD) | [docs/1_PRD.md](docs/1_PRD.md) |
| 검증 기록 | [docs/1_PRD.md](docs/1_PRD.md) 11절 (요약) · [docs/4_FINAL_CHECKLIST.md](docs/4_FINAL_CHECKLIST.md) (전체) |
| 회고록 | [retrospective.md](retrospective.md) |
| AI와 나눈 대화 · 가장 효과적이었던 프롬프트 | [prompts.md](prompts.md) |
| 시연 | 시연 영상 대신 화면 캡처 (아래, 폴더 [docs/screenshots](docs/screenshots/)) |

### 시연 화면 (배포 사이트, 휴대폰 크기)

| 로그인 | 회원가입 | 새 분석 (사진 규칙 · Google 전송 안내) |
|---|---|---|
| <img src="docs/screenshots/01-login.png" width="220"> | <img src="docs/screenshots/01b-signup.png" width="220"> | <img src="docs/screenshots/02-analyze.png" width="220"> |

| 분석 중 팝업 | 분석 결과 | 저장 목록 |
|---|---|---|
| <img src="docs/screenshots/03-analyzing.png" width="220"> | <img src="docs/screenshots/04-result.png" width="220"> | <img src="docs/screenshots/05-saved-list.png" width="220"> |

| 저장 상세 | 인식할 수 없는 사진 | AI 오류 안내 (횟수 1회 계산) |
|---|---|---|
| <img src="docs/screenshots/06-saved-detail.png" width="220"> | <img src="docs/screenshots/07-not-recognized.png" width="220"> | <img src="docs/screenshots/08-ai-error.png" width="220"> |

> 캡처 속 이메일은 `user@example.com`으로 가렸습니다.
