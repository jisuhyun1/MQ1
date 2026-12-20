# 2. 기술명세서 (TECH SPEC)

> 상태: **v0.9 (WU-05: AI 오류 시 횟수 결정 19 · 수동 배포 기록)** · 작성일 2026-12-18
> 요구사항은 `1_PRD.md` 기준.

---

## 1. 전체 구조

```
[브라우저 (모바일)]
   │  ① 가입/로그인 ──────────────────────────► [Supabase Auth]
   │     (공개 키만 사용, 로그인 토큰(JWT) 받음)
   │
   │  ② API 호출 (Authorization: Bearer <JWT>)
   ▼
[front: React 정적 사이트] ──► [back: API 서버] ──► [Gemini API]  (AI 분석)
                                     │
                                     ├──► [Supabase DB (Postgres)]  (사용자 토큰으로 접근 → RLS 적용)
                                     └──► [Supabase Storage]       (사진, 비공개 버킷)
```

**원칙**
- 로그인은 직접 만들지 않고 **Supabase Auth**에 맡긴다.
- 프론트는 **인증만** Supabase와 직접 통신한다. 데이터·사진·AI는 **모두 백엔드를 거친다.**
- 백엔드는 DB·Storage에 접근할 때 **사용자 본인의 토큰**을 사용한다 → RLS가 항상 적용되어 다른 사람 데이터에 접근 불가.
- 백엔드에서도 **service_role(비밀) 키를 사용하지 않는다.** (새어 나가도 우회될 권한 자체가 없도록)

## 2. 실행 환경 단계

| 단계 | front | back | DB·인증·사진 |
|---|---|---|---|
| ① 로컬 개발 | 내 PC (`localhost:5173`) | 내 PC (`localhost:8000`) | Supabase 클라우드 (무료 플랜) |
| ② 배포 | Render **Static Site** | Render **Web Service** | Supabase 클라우드 |

**DB를 처음부터 클라우드에 두는 이유**
- 로컬 Supabase는 Docker가 필요한데 이 PC에는 Docker·WSL이 없음 (설치에 재부팅 포함 30분~1시간).
- 그래서 **DB·인증·사진 저장은 처음부터 Supabase 클라우드(무료 플랜)**, front·back만 로컬 → 배포 때는 front·back만 Render로 옮김.
- 무료 플랜 한도(DB 500MB, Storage 1GB, 월 활성 사용자 5만 명)는 MVP에 충분. 단, 7일간 사용이 없으면 프로젝트가 일시정지됨.
- 이식을 고려한 설계: 접속 정보는 전부 **환경변수**로만 주입 → 로컬/배포 전환 시 코드 수정 없이 환경변수만 바꿈.

## 3. 기술 스택

| 영역 | 선택 | 이유 |
|---|---|---|
| front | **React + Vite + TypeScript** | 빌드 결과가 정적 파일 → Render Static Site에 그대로 배포 |
| front 라우팅 | React Router | 로그인/분석/결과/저장목록/옷장 화면 |
| front 인증 | `@supabase/supabase-js` | 가입·로그인·토큰 갱신 |
| back | **Node.js + Express + TypeScript** | front와 언어 통일 |
| AI | Google Gemini API (`@google/genai`), 비전 지원 모델 | 무료 사용량, 이미지 입력, JSON 응답 형식 지정 가능 |
| AI 모델명 | 환경변수 `GEMINI_MODEL`로 지정 | 구현 시점의 최신 Flash 계열 모델 확인 후 결정 |
| DB | Supabase Postgres | RLS(행 수준 보안) |
| 사진 저장 | Supabase Storage (비공개 버킷) | 서명 URL로만 조회 |
| 배포 | Render (MCP 우선, 불가피할 때 CLI) | |
| DB 작업 | Supabase (MCP 우선, 불가피할 때 CLI) | 마이그레이션 적용, 보안 점검(advisor) |

## 4. 폴더 구조

```
project1/
├─ CLAUDE.md
├─ docs/                  # 계획 문서
├─ front/                 # 프론트엔드 (React + Vite)
│  ├─ src/
│  │  ├─ pages/           # Login, Signup, Analyze, Result, SavedList, SavedDetail, Closet
│  │  ├─ components/
│  │  ├─ lib/             # supabase 클라이언트, api 호출 함수
│  │  └─ main.tsx
│  ├─ .env.example
│  └─ package.json
├─ back/                  # 백엔드 API 서버
│  ├─ src/
│  │  ├─ routes/          # analyze, saved, closet, health
│  │  ├─ middleware/      # 인증 확인, 업로드 검증, 에러 처리
│  │  ├─ ai/              # AI 공급자 인터페이스 + gemini / mock 구현
│  │  └─ server.ts
│  ├─ .env.example
│  └─ package.json
└─ DB/                    # DB 정의 (Supabase에 적용할 SQL)
   ├─ migrations/         # 001_tables.sql, 002_rls.sql, 003_storage.sql ...
   └─ README.md           # 적용 방법 (MCP apply_migration)
```

## 5. 인증 흐름
1. 프론트에서 `supabase.auth.signUp / signInWithPassword` 호출 (공개 키 사용).
2. 로그인 성공 시 받은 **access token(JWT)** 을 API 호출마다 `Authorization: Bearer` 헤더로 전송.
3. 백엔드 인증 미들웨어가 `supabase.auth.getUser(token)`으로 토큰 검증 → 실패 시 `401`.
4. 검증된 토큰으로 사용자 전용 Supabase 클라이언트를 만들어 DB·Storage 접근 (RLS 적용).
5. 프론트는 로그인 상태가 아니면 보호된 화면 접근 시 로그인 화면으로 이동.

**Supabase Auth 설정 (MVP)**
- 이메일 확인: **끔** (운영 전에는 켜야 함 → 8절 체크리스트)
- 비밀번호 정책: 최소 8자 + 영문 소문자·대문자·숫자 포함 (프론트에서도 같은 규칙으로 미리 검사)
- Site URL / Redirect 허용 목록: 로컬 주소 → 배포 후 Render 주소로 변경
- 유출 비밀번호 차단(HaveIBeenPwned): **끔** — PRD 8절 범위 밖이고 Pro 플랜 기능. 그래서 `get_advisors`(security)에 `auth_leaked_password_protection` 경고 1건이 남는 것은 **허용된 예외**로 본다.
- 실제 프로젝트: `outfit-mvp` (ref `ywbkawfbretjinaiswwy`, 서울). Auth 설정은 MCP로 바꿀 수 없어 대시보드에서 설정 (`DB/README.md` 4절)

## 6. 데이터 설계

### 6.1 테이블
**`saved_results`** — 저장한 분석 결과
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | `gen_random_uuid()` |
| user_id | uuid | `auth.users(id)` 참조, 기본값 `auth.uid()`, ON DELETE CASCADE |
| score | int | 총점 0~100 (CHECK) — 목록 정렬·표시용 |
| result | jsonb | AI 결과 전체 (세부 점수, 평가, 추천, 최적 조합) |
| target_image_path | text | 사고 싶은 옷 사진 경로 (Storage) |
| owned_image_paths | text[] | 가진 옷 사진 경로 1~3개 |
| created_at | timestamptz | 기본값 `now()` |

**`closet_items`** — 내 옷장 (2순위)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid | `auth.users(id)` 참조, 기본값 `auth.uid()` |
| image_path | text | Storage 경로 |
| created_at | timestamptz | |

**`ai_usage`** — AI 호출 기록 (하루 사용 횟수 제한용)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | bigint PK | identity |
| user_id | uuid | 기본값 `auth.uid()` |
| created_at | timestamptz | |

### 6.2 행 수준 보안 (RLS) — 모든 테이블에 켬
| 테이블 | select | insert | update | delete |
|---|---|---|---|---|
| saved_results | 본인만 | 본인만 | 없음 | 본인만 |
| closet_items | 본인만 | 본인만 | 없음 | 본인만 |
| ai_usage | 본인만 | 본인만 | 없음 | **없음** (기록을 지워 횟수 제한을 피하지 못하게) |

- "본인만" = `(select auth.uid()) = user_id`
- 정책은 `authenticated` 역할에만 부여, `anon`에는 부여하지 않음.

### 6.3 Storage
- 버킷: `outfit-images` (**비공개**), 파일당 최대 5MB, 허용 형식 `image/jpeg, image/png, image/webp`
- 경로 규칙: `{user_id}/saved/{saved_id}/{파일}`, `{user_id}/closet/{item_id}.jpg`
- 정책: 첫 번째 폴더명이 `auth.uid()`와 같을 때만 읽기·쓰기·삭제 가능
- 조회: 백엔드가 **서명 URL(유효기간 1시간)** 을 만들어 프론트에 전달
- 저장 결과·옷장 항목 삭제 시 Storage 사진도 함께 삭제

### 6.4 하루 분석 횟수 차감 함수
동시에 여러 요청을 보내 하루 10회 제한을 넘지 못하도록, **확인과 기록을 DB 함수 하나에서** 처리한다.
- 함수: `consume_analysis_quota(p_limit int) returns int` (남은 횟수, 한도 초과면 `-1`)
- 동작: 사용자별 잠금(`pg_advisory_xact_lock`) → 최근 24시간 `ai_usage` 건수 확인 → 한도 미만이면 1건 기록 후 남은 횟수 반환
- **`SECURITY INVOKER`** (호출한 사용자 권한으로 실행 → RLS 그대로 적용), `search_path` 고정, 실행 권한은 `authenticated`에만
- 사용자가 이 함수를 직접 호출해도 자기 횟수만 줄어들 뿐 AI는 호출되지 않으므로 무해
- 백엔드는 AI 호출 **전에** 이 함수를 호출하고, `-1`이면 `429`

## 7. API 명세 (back)
모든 `/api/*` (health 제외)는 `Authorization: Bearer <JWT>` 필수.

| 메서드 | 경로 | 설명 | 요청 | 응답 |
|---|---|---|---|---|
| GET | `/api/health` | 서버 상태 확인 (인증 불필요) | – | `{ ok: true }` |
| GET | `/api/me` | 내 정보 + 오늘 남은 분석 횟수 (로그인 연동 확인 · 분석 화면 표시용) | – | `{ userId, email, remainingAnalyses }` |
| POST | `/api/analyze` | 코디 분석 | multipart: `target`(이미지 1), `owned`(이미지 0~3), `closetItemIds`(0~3, 2순위) — 가진 옷 합계 1~3 | `{ result: AI 결과(7.1), remainingAnalyses }` |
| POST | `/api/saved` | 결과 저장 | multipart: `target`(1), `owned`(1~3, 같은 이름 반복), `result`(JSON 문자열, 64KB 이하) | `201` 저장된 항목 (상세와 같은 형식) |
| GET | `/api/saved` | 저장 목록 (최신순, 최대 100개) | – | `{ items: [{ id, score, summary, createdAt, thumbnailUrl }] }` |
| GET | `/api/saved/:id` | 저장 상세 | – | `{ id, score, result, createdAt, targetImageUrl, ownedImageUrls }` |
| DELETE | `/api/saved/:id` | 저장 삭제 | – | `204` |
| GET | `/api/closet` | 옷장 목록 (2순위) | – | 항목 배열 |
| POST | `/api/closet` | 옷 등록 (2순위) | multipart: `image` | 항목 |
| DELETE | `/api/closet/:id` | 옷 삭제 (2순위) | – | `204` |

**공통 (WU-02 구현):** 오류 응답 본문은 항상 `{ error: "사용자용 한국어 메시지" }` (프론트 `api.ts`가 그대로 표시). 상태 코드: 400 입력 오류(장 수 · 5MB · 형식, 업로드 형식 오류), 401 인증, 404 없는 경로, 413 큰 본문, 429 횟수 초과, 502 AI 응답 오류, 500 그 외. health를 뺀 `/api/*`는 경로가 없어도 인증부터 확인(토큰 없으면 401).
`/api/me`의 남은 횟수는 차감하지 않고 사용자 토큰으로 `ai_usage` 최근 24시간 건수를 세서 계산한다(RLS로 본인 것만). `/api/analyze`는 인증 → 업로드(메모리) → 장 수 · 매직 바이트 검사 → `consume_analysis_quota` → AI → zod 검사 순서.

**저장 방식 메모:** 분석 단계에서는 사진을 서버에 남기지 않는다. 사용자가 [저장]을 누를 때 프론트가 사진과 결과를 다시 보내 저장한다.
**저장 API 구현 (WU-03):** 사진은 분석과 같은 검사(장 수 · 5MB · 매직 바이트), 결과는 `validateAnalysisResult`(7.1 스키마 + 사진 수 일치) 후 `recognized=true`만 허용 → 아니면 400. 서버가 `saved_id`(UUID)를 만들고 Storage `{user_id}/saved/{saved_id}/target.{jpg|png|webp}`, `owned-1..3.{…}`에 올린 뒤 행 추가. 업로드 · 추가 중 실패하면 올린 사진을 지우고 500. 삭제는 행을 먼저 지우고(지운 행의 경로 사용) 사진을 지운다(사진 삭제 실패는 로그만). `:id`가 UUID 형식이 아니거나 남의 것 · 없는 것은 모두 404. 사진 URL은 서명 URL 1시간.
**프론트 상태 (WU-03):** 올린 사진(1024px JPEG로 축소한 Blob)과 마지막 결과는 로그인 화면 안의 메모리(`front/src/analysis/`)에만 둔다 → 새로고침 · 로그아웃하면 사라진다. 결과 화면 새로고침 시 "결과가 없어요" 안내.
(결과 JSON은 백엔드에서 형식·범위를 다시 검사한다. 조작해도 본인 데이터에만 영향.)

### 7.1 AI 응답 형식 (Gemini에 JSON 스키마로 강제)
AI는 **① 사진 검사 → ② 조합 평가** 순서로 한 번의 호출에서 처리한다.
사진 순서: `0` = 사고 싶은 옷, `1~3` = 가진 옷.

**① 사진 검사 (`image_checks`)** — 사진마다 하나씩
| status | 뜻 | 사용자에게 보일 이유 |
|---|---|---|
| `ok` | 평가할 옷 한 벌을 알아볼 수 있음 (다른 옷이 일부 보이면 가장 잘 보이는 옷을 고름) | – |
| `not_clothing` | 옷이 없거나 신발·가방·악세사리만 있음 | 옷이 보이지 않아요 |
| `top_and_bottom` | 상의와 하의가 **둘 다 전부** 보이는 전신 착장 사진만 | 상의와 하의가 함께 보여요. 한 벌만 보이게 찍어 주세요 |
| `multiple_items` | 비슷한 크기의 옷이 여러 벌이라 주된 한 벌을 고를 수 없음 | 옷이 여러 벌 보여요. 한 벌만 올려 주세요 |
| `unclear` | 흐림·어두움·잘림 등으로 판단 불가 | 사진이 흐리거나 잘려서 알아볼 수 없어요 |

- 판정 원칙(프롬프트에 명시): **옷을 알아볼 수 없을 만큼 확신이 없으면 `ok`가 아닌 상태로 판정.** 억지로 평가하지 않는다.
- 다른 옷이 일부 같이 보이면 가장 크고 잘 보이는 옷 한 벌을 고른다. 애매하면 사고 싶은 옷(사진 0)과 조합이 되는 쪽(0이 상의면 하의). 평가는 고른 `item`끼리만 (WU-04 사용자 결정).
- 입고 있는 사진은 상의·하의 중 한쪽이 일부만 보이면 잘 보이는 쪽으로 `ok`.
- 원피스는 한 벌로 보고 `ok`.
- **하나라도 `ok`가 아니면** `recognized=false`, 평가 필드는 모두 `null` → 화면에 "인식할 수 없습니다" + 문제 사진과 이유 표시.
- 백엔드도 한 번 더 확인: `image_checks`에 `ok`가 아닌 항목이 있으면 AI가 점수를 보냈더라도 버린다.

**② 조합 평가** — 모든 사진이 `ok`일 때만
```json
{
  "recognized": true,
  "image_checks": [
    { "index": 0, "status": "ok", "item": "크롭 니트 가디건" },
    { "index": 1, "status": "ok", "item": "연청 와이드 데님" }
  ],
  "score": 78,
  "sub_scores": {
    "color": 80,
    "style": 75,
    "balance": 78
  },
  "summary": "한 줄 총평",
  "good_points": ["잘 어울리는 점 1", "..."],
  "weak_points": ["아쉬운 점 1", "..."],
  "best_combination": {
    "owned_indexes": [1, 3],
    "reason": "이 조합이 가장 좋은 이유"
  },
  "recommendations": [
    { "suggestion": "청바지 대신 베이지 와이드 슬랙스", "reason": "톤이 정돈되어 더 깔끔해 보임" }
  ]
}
```
인식 실패 예시:
```json
{
  "recognized": false,
  "image_checks": [
    { "index": 0, "status": "ok", "item": "크롭 니트 가디건" },
    { "index": 1, "status": "top_and_bottom", "item": null }
  ],
  "score": null, "sub_scores": null, "summary": null, "good_points": null,
  "weak_points": null, "best_combination": null, "recommendations": null
}
```
- `score`는 총점, `sub_scores`는 세부 점수 3개(각 0~100): `color` 색 조화, `style` 스타일 통일감, `balance` 실루엣·비율 밸런스.
- 가진 옷이 1장이면 `best_combination`은 그 1장.
- 응답이 스키마에 맞지 않으면 1회 재시도 후 오류 반환.

**Gemini 구현 (WU-04, `back/src/ai/gemini.ts`):** `@google/genai` `models.generateContent`에 프롬프트 + 사진(순서대로 `사진 i:` 글 + `inlineData`)을 넣고 `responseMimeType: application/json`, `responseJsonSchema`(null 허용은 `anyOf [.., {type:null}]`)로 형식을 강제한다. `temperature 0.4`, `thinkingConfig.thinkingLevel: LOW`. 스키마 속성 순서 = 생성 순서라 `image_checks → recognized → best_combination → 평가 글 → sub_scores → score` 순으로 두어 **최적 조합을 먼저 고르고, 평가 · 점수는 그 조합만** 다루게 한다(고르지 않은 옷은 `best_combination.reason`에서만 비교로 언급). 점수는 70점 기준 가감 · 기준 예시로 보정. 공급자 안에서 `validateAnalysisResult`로 검사하고, 형식 오류(JSON 아님 · 빈 응답 포함) · 혼잡(503 · 500 · 429)이면 1회 더 시도한다: `GEMINI_MODEL`에 모델이 여러 개면 **다음 모델로**, 하나면 같은 모델로(혼잡일 때만 1초 쉼). 그 밖의 API 오류(키 등)는 바로 실패. 전체 **60초** 넘으면 abort + 실패 → 라우트에서 502. 라우트는 결과를 한 번 더 검사한다.
**전신 판정은 코드로 (WU-04):** 모델이 전신 사진을 `ok`로 넘기는 일이 있어, Gemini 스키마의 `image_checks`에만 `top_visible` · `bottom_visible`(`none|partial|full`)을 추가로 받는다. 둘 다 `full`이면 `applyFullBodyRule`이 `top_and_bottom`으로 바꾸고, 두 필드는 지운 뒤 7.1 형식으로 검사한다(API 응답 형식은 그대로). 프롬프트 규칙(사용자 피드백 반영): 요즘 20대 트렌드(란제리룩 · 와이드 데님 등) 기준으로 평가하고 유행 아이템을 덜 유행하는 것으로 바꾸라는 추천 금지 / 사진 속 벨트 · 신발 등 소품은 무시하고 옷만 평가(옷 이름에 다른 사진 특징 섞지 않기) / 넣어 입기 · 빼서 입기 · 걷기 등 착용법 조언 금지(추천은 옷을 바꾸거나 더하는 것만) / 계절감 고려.
**모델 (WU-04 확인, 2026-12-20):** `GEMINI_MODEL=gemini-3.6-flash,gemini-3.5-flash-lite`. 실사진 비교(같은 세트): `3.8-flash` 가장 정교하나 54~142초 → 제외 / `3.6-flash` 정교함, 17~25초 → 기본 / `3.5-flash-lite` 5초지만 점수가 85 근처로 몰리고 글이 뻔함 → 혼잡 대비 대체. `3.6-flash`는 무료 등급에서 503(혼잡)이 잦아 lite로 넘어가는 일이 많다. 무료 등급 분당 · 하루 한도 숫자는 공식 문서에 없고 AI Studio 대시보드(aistudio.google.com/rate-limit)에서만 보인다. 무료 등급 입력은 Google 제품 개선에 쓰일 수 있음(업로드 화면 안내와 일치).

### 7.2 AI 공급자 구조
- `AI_PROVIDER=mock | gemini` 환경변수로 선택.
- `mock`: 고정된 예시 결과를 1초 지연 후 반환 → **API 키 없이 전체 흐름 개발 가능.**
  - 인식 실패 화면도 시험할 수 있도록, mock은 파일명에 `fail`이 들어간 사진이 있으면 `top_and_bottom` 실패 결과를 반환.
- 공통 인터페이스(`analyzeOutfit(images) → Result`)로 만들어 추후 Claude 등으로 교체 쉽게.

## 8. 보안 설계

### 8.1 MVP 구현 항목
| 항목 | 구현 |
|---|---|
| 비밀 키 보관 | `GEMINI_API_KEY` 등은 back의 `.env`(로컬) / Render 환경변수(배포)에만. `.env`는 git 제외, `.env.example`만 커밋 |
| 공개 배포물 | front에는 Supabase URL + **공개(anon/publishable) 키**만 |
| service_role 키 | **사용하지 않음** |
| 인증 확인 | 모든 API에서 JWT 검증 |
| 접근 제어 | 전 테이블 RLS + Storage 정책 (6.2, 6.3) |
| 업로드 검증 | 파일 수(최대 4장), 용량(장당 5MB), 형식(jpeg/png/webp) — 확장자가 아닌 **파일 내용(매직 바이트)** 으로 확인 |
| 이미지 축소 | 프론트에서 긴 변 1024px JPEG로 줄여 전송 (속도·비용 절감) |
| AI 사용 제한 | 사용자당 하루 **10회** (6.4 함수로 최근 24시간 건수 확인 + 기록을 한 번에, 초과 시 `429`). 동시 요청으로 우회 불가. 인식 실패도 AI를 호출했으므로 포함 |
| CORS | 허용 출처 = `FRONTEND_ORIGIN` 환경변수 (로컬 주소 / Render 주소)만 |
| 보안 헤더 | `helmet` 적용 |
| 입력 검증 | 요청 본문·AI 응답 모두 스키마 검사 (`zod`) |
| 오류 메시지 | 사용자에게는 일반 메시지만, 상세 오류·스택은 서버 로그에만 |
| 비밀번호 정책 | Supabase Auth 길이·복잡도 규칙 + 프론트 사전 검사 |
| HTTPS | Render 기본 제공 주소(`*.onrender.com`) 사용 |

### 8.2 운영 전 점검 체크리스트
| 항목 | MVP | 비고 |
|---|---|---|
| 비밀 키·토큰 재발급과 서버 전용 보관 | ✅ 구현 | 공개 배포물엔 공개 키만. 유출 의심 시 즉시 재발급 |
| 이메일 확인 + 커스텀 SMTP | ⏸ 생략 | MVP는 이메일 확인 끔. 운영 전 켜고 Resend 등 SMTP 연결 |
| 비밀번호 정책 + 유출 검사 | 🔶 일부 | 길이·복잡도만. 유출 비밀번호 차단(HaveIBeenPwned)은 생략 |
| 남용 방어 (CAPTCHA, 가입 rate limit) | ⏸ 생략 | AI 호출 횟수 제한만 구현 (비용 보호) |
| 접근 제어 재점검 | ✅ 구현 | 전 테이블 RLS, Supabase advisor(MCP `get_advisors`) 실행해 경고 0건 확인 |
| 도메인·주소 설정 | 🔶 일부 | 자체 도메인 생략, Render HTTPS 주소 사용. Site URL·Redirect 허용 목록을 배포 주소로 맞춤 |
| 운영 기본기 (백업·로그·개인정보) | 🔶 일부 | Render·Supabase 기본 로그만. 백업·개인정보 보관/파기 정책은 문서로만 정리 |
| 무료 티어 한계 | ⏸ 인지 | Render Free 콜드 스타트(첫 요청 수십 초), Supabase Free 7일 미사용 시 일시정지 |

## 9. 환경변수

**back/.env**
| 이름 | 예시 | 설명 |
|---|---|---|
| PORT | 8000 | |
| FRONTEND_ORIGIN | http://localhost:5173 | CORS 허용 출처 |
| SUPABASE_URL | https://xxxx.supabase.co | |
| SUPABASE_ANON_KEY | (공개 키) | 사용자 토큰과 함께 사용. 새 publishable 키(`sb_publishable_...`) 사용 (legacy anon 키도 동작) |
| AI_PROVIDER | mock | `mock` 또는 `gemini` |
| GEMINI_API_KEY | (비밀) | **서버에만** |
| GEMINI_MODEL | gemini-3.6-flash,gemini-3.5-flash-lite | 쉼표 목록, 앞 모델이 혼잡하거나 형식이 틀리면 다음 모델 (7.2) |
| DAILY_ANALYSIS_LIMIT | 10 | |

**front/.env**
| 이름 | 설명 |
|---|---|
| VITE_SUPABASE_URL | Supabase 주소 |
| VITE_SUPABASE_ANON_KEY | 공개 키 |
| VITE_API_BASE_URL | 백엔드 주소 (`http://localhost:8000` → Render 주소) |

## 10. 배포 계획
1. **Supabase** (MCP): 프로젝트 생성 → `DB/migrations` 적용(`apply_migration`) → Auth 설정 → `get_advisors`로 보안 점검.
2. **Render** (MCP): back을 Web Service로, front를 Static Site로 생성 → 환경변수 등록.
3. 배포 주소 확정 후: back의 `FRONTEND_ORIGIN`, front의 `VITE_API_BASE_URL`, Supabase Site URL·Redirect 목록 갱신.
4. 배포 주소에서 모바일 브라우저로 완성 기준(PRD 3절) 전체 확인.
- Render는 GitHub 저장소(`jisuhyun1/MQ1`, 2026-12-20 `Aiffel_Agent4th_MQ1`에서 이름 변경 — Render 두 서비스의 저장소 주소도 새 주소로 바꿈. 바꿀 때 Static Site의 Build Command가 비워지니 다시 확인)와 연결해 배포 (모노레포: `rootDir`를 `front`, `back`으로 지정).
- MCP로 안 되는 작업(예: Static Site 생성이 MCP에 없을 경우 등)만 CLI 또는 대시보드 안내.

**실제 배포 (WU-04, 2026-12-20)**
| 서비스 | 종류 · 지역 | 주소 | 설정 |
|---|---|---|---|
| `outfit-mvp-api` (`srv-dcjb8mrncjis7381au8g`) | Web Service Free · singapore | https://outfit-mvp-api.onrender.com | rootDir `back`, build `npm ci && npm run build`, start `npm start`, health `/api/health`, `NODE_VERSION=24` |
| `outfit-mvp-web` (`srv-dcjb8quc6qcc73atm830`) | Static Site | https://outfit-mvp-web.onrender.com | rootDir `front`, build `npm ci && npm run build`, publish `dist`, rewrite `/* → /index.html` |
- `main` push로는 **자동 배포가 안 걸린다** (GitHub 앱 연결 없이 공개 저장소로 연결) → push 후 Render MCP `trigger_deploy`로 수동 배포. 환경변수 변경은 자동 재배포. 환경변수는 MCP로 넣되 **`GEMINI_API_KEY`만 사용자가 대시보드에서 직접 입력** (비밀 값이 채팅 · 도구 기록에 남지 않게).
- rewrite 규칙과 Supabase Auth Site URL · Redirect URLs는 MCP에 기능이 없어 사용자가 대시보드에서 설정.

## 11. 확정된 결정 (2026-12-18)
| # | 항목 | 결정 |
|---|---|---|
| 1 | DB 위치 | 처음부터 Supabase 클라우드 무료 플랜 (Docker 불필요) |
| 2 | 백엔드 언어 | Node.js + Express + TypeScript |
| 3 | 점수 형태 | 총점 + 세부 점수 3개 (색 조화 · 스타일 통일감 · 밸런스) |
| 4 | 하루 AI 분석 횟수 | 사용자당 10회 (인식 실패도 포함) |
| 5 | 비밀번호 규칙 | 8자 이상 + 영문 대문자 · 소문자 · 숫자 포함 |
| 6 | service_role 키 | 사용하지 않음 (사용자 토큰 + RLS로만 접근) |
| 7 | 사진 규칙 | 한 사진에 옷 한 벌, 상의·하의 동시 노출 불가, 불확실하면 인식 실패 (7.1) |
| 8 | 횟수 제한 동시 요청 | DB 함수에서 잠금 + 확인 + 기록 (6.4) |
| 9 | Google 전송 안내 | 업로드 화면에 한 줄 표시 |
| 10 | Supabase 공개 키 (2026-12-19) | 변수 이름은 `*_ANON_KEY` 그대로, 값은 publishable 키(`sb_publishable_...`) |
| 11 | 유출 비밀번호 차단 경고 (2026-12-19) | 범위 밖 · 무료 플랜 불가 → advisors 경고 1건은 허용된 예외 |
| 12 | 분석 응답 형식 (2026-12-19) | `{ result, remainingAnalyses }` — WU-03 저장 때 `result`를 그대로 다시 보냄 |
| 13 | 백엔드 의존성 주입 (2026-12-19) | Supabase 접근은 `UserData` 인터페이스(`back/src/lib/userData.ts`)로 감싸 테스트에서 가짜로 교체 |
| 14 | 저장 항목 접근 실패 (2026-12-19) | 잘못된 id · 남의 항목 · 없는 항목 모두 `404` (존재 여부를 알리지 않음) |
| 15 | 분석 사진 보관 (2026-12-19) | 프론트 메모리에만. 새로고침하면 결과 · 사진이 사라짐 (서버에 남기지 않는 원칙 유지) |
| 16 | Gemini 모델 · 분석 방식 (2026-12-20, 사용자 결정) | 최적 조합을 먼저 고르고 그 조합만 정교하게 평가. 시간이 더 걸려도 됨 → `gemini-3.6-flash`(약 15~25초, 제한 60초), 혼잡하면 `gemini-3.5-flash-lite` (7.2). 응답 목표 15초 → 20~40초 |
| 17 | 사진 규칙 완화 (2026-12-20, 사용자 결정) | 일부만 보이는 다른 옷은 무시하고 가장 잘 보이는 한 벌로 평가. 상의·하의 둘 다 전부 보이는 전신만 실패 (7번 대체) |
| 18 | 결과 화면 (2026-12-20) | 가진 옷 2장 이상일 때만 "가장 잘 어울리는 조합"을 점수 바로 아래에 표시 (PRD F-08). 사고 싶은 옷 여러 장은 만들지 않음 (사용자 결정) |
| 19 | AI 오류 시 횟수 (2026-12-20, 사용자 결정, WU-05) | AI 쪽 오류(502 · 503 · 시간 초과)로 실패해도 차감된 횟수를 **돌려주지 않음**. 되돌리기 함수는 사용자가 직접 불러 성공한 분석까지 되돌릴 수 있어(무제한 분석) 남용 위험. 대신 502 안내에 "이번 시도도 1회로 계산" 문구를 붙이고 화면 숫자도 1 줄임 |
