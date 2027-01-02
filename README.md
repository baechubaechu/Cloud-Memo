# Cloud Memo (Personal Self-Host)

옵시디언 풍 마크다운 에디터를 가진 **개인 메모**입니다.  
한 사용자(=한 인스턴스)를 전제로 하며, **벤더 메모 SaaS가 아닙니다.** 데이터는 사용자가 통제하는 VPS·집 허브·PC에만 둡니다.

**배포 프로필:** [`deploy/README.md`](./deploy/README.md) — VPS / 집 허브(저전력) / 데스크톱 로컬 / 기존 Caddy 뒤  
**시험하고 서버에 올리기:** [`docs/RELEASE.md`](./docs/RELEASE.md)  
**앞으로 할 일:** [`docs/ROADMAP.md`](./docs/ROADMAP.md)

| 모드 | 문서 | 요약 |
|---|---|---|
| **VPS** | [deploy/vps](./deploy/vps/) | 본인 서버·클라우드 VM, 도메인 + HTTPS, 24/7 |
| **집 허브** | [deploy/hub](./deploy/hub/) | Pi·NAS, Tailscale 권장 |
| **데스크톱** | [deploy/desktop-local](./deploy/desktop-local/) | 개발·PC 허브 |
| **기존 Caddy 뒤** | [deploy/behind-caddy](./deploy/behind-caddy/) | 이미 다른 서비스가 80·443 을 쓰는 서버 |

> **중요**: 이 앱은 SaaS가 아닙니다. 사용자는 각자 자기 인스턴스를 띄워 자기 DB를 가집니다.  
> 다른 사람의 데이터가 당신 인스턴스로 들어오지 않습니다(반대도 마찬가지).

## 스택

- 프런트: Next.js 15 (App Router, 정적 내보내기) + React 19 + Tailwind + CodeMirror 6 + PWA
- 백엔드: FastAPI + SQLAlchemy 2 + Alembic + Pydantic v2
- DB: PostgreSQL 16
- 웹 서버: Caddy 2 — 정적 화면을 직접 주고 `/api/*` 만 API 로 넘김 (자동 HTTPS). 실행 중 Node 서버 없음
- 인증: 이름과 비밀번호 로그인, 초대 링크로 계정 추가 (JWT 토큰 기반 세션, `docs/ACCOUNTS.md`)

## 디렉터리 구조

```
cloud-memo/
├── deploy/                    # 배포 프로필 (vps / hub / desktop-local / behind-caddy)
├── docker-compose.yml         # 루트 compose (개발·호환)
├── .env.example
├── caddy/Caddyfile            # /api/* → memo-api, 그 외는 정적 화면 (+ 보안 헤더). 허브용은 Caddyfile.hub
├── api/                       # FastAPI
├── web/                       # Next.js
├── desktop/                   # Windows 앱과 바탕화면 위젯
├── mac/                       # 맥 앱과 바탕화면 위젯
├── android/                   # 안드로이드 앱
├── docs/                      # 로드맵, 기능별 설명, 직접 확인 목록
├── scripts/                   # 개발·백업·가져오기 스크립트와 테스트
└── data/                      # 호스트 마운트 (DATA_DIR)
    ├── postgres/              # DB 영속 볼륨
    └── uploads/               # 첨부파일 (이미지/오디오/일반파일/썸네일)
```

## 빠른 시작

상세는 **[`deploy/README.md`](./deploy/README.md)** 를 보세요.

### VPS (본인 서버 + 도메인)

```bash
git clone https://github.com/baechubaechu/Cloud-Memo.git /opt/cloud-memo
cd /opt/cloud-memo
cp deploy/vps/.env.example deploy/vps/.env
nano deploy/vps/.env
bash deploy/vps/setup.sh
```

### 집 허브 (라즈베리 파이 / NAS)

```bash
cp deploy/hub/.env.example deploy/hub/.env
nano deploy/hub/.env
bash deploy/hub/setup.sh
```

### 로컬 개발 (Windows)

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\dev-all.ps1
```

→ [`deploy/desktop-local/README.md`](./deploy/desktop-local/README.md)

### 레거시: 루트 compose

```bash
cp .env.example .env
docker compose up -d --build
```

## 환경 변수 한눈에

| 변수 | 의미 | 기본값 |
|---|---|---|
| `APP_ENV` | `production` 이면 약한 기본값 사용 시 API 시작 차단 | `development` |
| `DATA_DIR` | 호스트의 데이터 루트 (DB / uploads) | `./data` |
| `JWT_SECRET` | 토큰 서명용 시크릿. **운영은 32자 이상** | `dev-change-me` |
| `INITIAL_USER_PASSWORD` | 잠금 해제 비밀번호 (DB 비어있을 때 1회 부트스트랩) | `1234` |
| `INITIAL_USER_EMAIL` | 내부 식별자(로그인엔 안 씀, 호환용) | `admin@localhost` |
| `CORS_ORIGINS` | 허용 origin 콤마 목록. 와일드카드 금지 | localhost |
| `NEXT_PUBLIC_API_URL` | 개발(next dev) 전용 — API 가 다른 포트일 때. 배포는 같은 주소의 `/api` 를 쓰므로 비워 둠 | (비움) |
| `MAX_UPLOAD_MB` | 첨부파일 1개 최대 크기 | `25` |
| `MAX_AUDIO_MB` | 녹음과 오디오 파일 1개 최대 크기 | `200` |
| `DOMAIN` | Caddy가 잡을 호스트명. 진짜 도메인이면 자동 HTTPS | `localhost` |

## 운영/유틸 스크립트

| 스크립트 | 용도 | 예시 |
|---|---|---|
| `scripts/dev-all.ps1` | 로컬 풀스택: Postgres(Docker) → API(새 창) → Web(현재 창), health 대기 | `powershell -ExecutionPolicy Bypass -File .\scripts\dev-all.ps1` |
| `scripts/deploy-vps.sh` | VPS 배포 (`deploy/vps/setup.sh` 위임) | `bash ./scripts/deploy-vps.sh` |
| `scripts/change-password.sh` | 잠금 비밀번호 변경 (docker/local/auto) | `bash ./scripts/change-password.sh --new-password "newpass"` |
| `scripts/change-password.ps1` | 잠금 비밀번호 변경 (Windows) | `powershell -ExecutionPolicy Bypass -File .\scripts\change-password.ps1 -NewPassword "newpass"` |
| `scripts/import-obsidian.ps1` | 옵시디언 볼트 가져오기 ([설명](./docs/OBSIDIAN_IMPORT.md)) | `powershell -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트" -DryRun` |
| `scripts/dev-firewall.ps1` | Windows 개발용 방화벽 인바운드(3000/8000) 등록 | `powershell -ExecutionPolicy Bypass -File .\scripts\dev-firewall.ps1` |

## 인증 — 이름과 비밀번호

- 부트스트랩으로 만들어진 첫 사용자가 서버 주인이다. 주인은 이름을 비우고 비밀번호만으로 들어갈 수 있다.
- 가입 화면은 없다. 주인이 "계정" 창에서 초대 링크를 만들어 준다 (`docs/ACCOUNTS.md`).
- 토큰은 클라이언트(localStorage)에 저장, 서버는 stateless JWT.
- 노트 사본은 기본적으로 기기에 남기지 않는다. 로그인 화면에서 「이 기기에 노트 보관」 을
  켠 기기에서만 암호화해 저장한다(오프라인 사용). 열쇠는 그 브라우저가 기억해서 다시 묻지 않고, 로그아웃하면 사본과 함께 지운다.

비밀번호를 바꾸려면 환경변수 `INITIAL_USER_PASSWORD` 를 바꿔도 **이미 부트스트랩된 인스턴스에는 적용되지 않습니다.**
아래 스크립트를 쓰세요. 바꾸면 이전에 로그인해 둔 모든 기기가 로그아웃됩니다.

```bash
bash ./scripts/change-password.sh --new-password "새비번"          # Linux / 배포 서버
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\change-password.ps1   # Windows (입력 창이 뜸)
```

## 데이터 저장 위치

| 종류 | 위치 |
|---|---|
| 메모 본문 / 메타 / 태그 / 폴더 | Postgres `memo` 데이터베이스 |
| 이미지·오디오·일반 첨부 | `data/uploads/{kind}/{note_id}/...` |
| 썸네일 (이미지) | `data/uploads/thumbnails/{note_id}/...` |
| Markdown export 임시 | 메모리 (.zip 스트리밍) |
| Postgres 자체 | `data/postgres/` |

배포 프로필은 `memo-backup` 이 매일 `data/backups/` 에 DB 덤프와 첨부 묶음을 남깁니다. 로컬 Windows 는
`scripts/backup.ps1`. 복원은 [`deploy/README.md`](./deploy/README.md). 백업 폴더는 다른 기기로도 복사해 두세요.

## 핵심 기능

| 항목 | 상태 |
|---|---|
| 로그인 | ✅ 토큰 기반 세션. 계정마다 연속 5회 틀리면 잠금(최대 60초), 비밀번호 변경 시 모든 기기 로그아웃 |
| 메모 CRUD | ✅ |
| 자동 저장 (debounce 900ms) | ✅ |
| 옵시디언 풍 라이브 마크다운 | ✅ 커서가 닿은 기호만 원문으로 보임. 표는 칸에서 바로 고침 — [`docs/EDITOR.md`](./docs/EDITOR.md) |
| 폴더 / 태그 | ✅ 드래그앤드롭 이동 |
| 노트 암호화 | ✅ 계정마다 자기 비밀번호로 잠가 저장. DB 와 백업을 열어도 읽을 수 없음 — [`docs/ENCRYPTION.md`](./docs/ENCRYPTION.md) |
| 비밀번호로 여는 잠금 폴더 | ✅ 하위 폴더까지 목록·검색·AI 에서 숨김 — [`docs/LOCKED_FOLDERS.md`](./docs/LOCKED_FOLDERS.md) |
| 즐겨찾기 / 아카이브 | ✅ 아카이브는 폴더째 넣고 꺼내기, 아카이브 안에서만 검색 |
| 삭제 → 휴지통 | ✅ 30일 동안 되살리기 가능, 이후 자동으로 완전 삭제. 휴지통에서 바로 완전 삭제·비우기 |
| 노트 탭 | ✅ 탭마다 앞뒤 이동 |
| 위키링크 / 백링크 | ✅ 이름을 바꾸거나 옮기면 링크도 갱신 |
| 그래프 | ✅ 모든 노트를 탭에서, 지금 노트 주변은 우측 패널에서 |
| 템플릿 / 오늘 노트 | ✅ Templater 문법, 폴더별 자동 적용 — [`docs/TEMPLATES.md`](./docs/TEMPLATES.md) |
| 단축키 설정 | ✅ 명령·노트·템플릿 — [`docs/SHORTCUTS.md`](./docs/SHORTCUTS.md) |
| 녹음을 글로 바꾸기 | ✅ 한국어, 기기 안에서 — [`docs/TRANSCRIBE.md`](./docs/TRANSCRIBE.md) |
| 캘린더 | ✅ 데일리 노트, 할 일, 구글 일정 — [`docs/CALENDAR.md`](./docs/CALENDAR.md) |
| Windows 앱과 바탕화면 위젯 | ✅ [`desktop/`](./desktop/README.md) |
| 맥 앱과 바탕화면 위젯 | ✅ [`mac/`](./mac/README.md) |
| 앱 자동 업데이트 | ✅ Windows 앱, 맥 앱, 안드로이드 앱이 서버에서 새 버전을 받아 스스로 바뀐다 — [`docs/APP_UPDATES.md`](./docs/APP_UPDATES.md) |
| 안드로이드 앱과 홈 화면 위젯 | ✅ 연결이 없어도 열리고 쓸 수 있다. 위젯에서 오늘 할 일을 체크한다 — [`android/`](./android/README.md) |
| 버전 히스토리 | ✅ 편집 중 1시간마다 + 병합 직전 자동 스냅샷, 30일 보관, 되돌리기 |
| 검색 (제목·본문·태그·첨부 파일명) | ✅ ILIKE + pg_trgm 인덱스 |
| 이미지 첨부 + 썸네일 | ✅ Pillow 480px 자동 |
| 저장소 사용량 | ✅ `/api/storage/usage` |
| Markdown 일괄 export (.zip) | ✅ |
| PWA (홈 화면에 설치) | ✅ HTTPS 도메인일 때 |
| 여러 기기 동기화 | ✅ 3초 폴링 + 서버 자동 병합. 합치지 못한 내 수정은 「(충돌 사본)」 노트로 보존 — [`docs/SYNC.md`](./docs/SYNC.md) |
| 오프라인 편집 | 🟡 보관을 켠 기기에서 노트 열기·편집·새 노트·삭제·정리, 첨부, 연결되면 반영 |
| 기기 보관 | ✅ 기본 꺼짐. 켠 기기에서만 암호화해 저장, 로그아웃 시 삭제 |
| AI 가 쓰는 통로 | ✅ AI 연결별 토큰·허용 폴더, 찾기·새 노트·이어 쓰기만. API + MCP. 묶음 단위 취소 — [`docs/AI_CHANNEL.md`](./docs/AI_CHANNEL.md) |

## API 요약

```
POST   /api/auth/login          POST /api/auth/logout    GET /api/auth/me
GET    /api/folders             POST /api/folders        PATCH /api/folders/{id}    DELETE /api/folders/{id}
GET    /api/tags                POST /api/tags           DELETE /api/tags/{id}
GET    /api/notes               POST /api/notes
GET    /api/notes/{id}          PATCH /api/notes/{id}    DELETE /api/notes/{id}   (휴지통으로. ?permanent=true 면 완전 삭제)
POST   /api/notes/{id}/restore  DELETE /api/notes/trash  GET /api/notes?trash=true
GET    /api/notes/{id}/versions
POST   /api/notes/{id}/restore-version/{version_id}
POST   /api/notes/{id}/attachments
DELETE /api/attachments/{id}
GET    /api/attachments/{id}/download · /thumbnail
GET    /api/sync/changes?since=   (다른 기기의 변경 폴링)
GET    /api/search?q=
GET    /api/storage/usage
GET    /api/export/manifest · /api/export/markdown
GET    /api/agent/v1/notes · POST · POST /api/agent/v1/notes/{id}/append   (AI 연결 토큰)
POST   /mcp                     (AI 앱용 MCP — 같은 기능)
GET    /api/agent-tokens · POST · DELETE/{id}    GET /api/agent-writes · POST /{id}/undo
```

## 보안 / 운영 체크리스트 (배포 전)

- [ ] `APP_ENV=production`
- [ ] `JWT_SECRET` 32자 이상의 새 랜덤
- [ ] `INITIAL_USER_PASSWORD` 강한 비밀번호로 변경
- [ ] `DOMAIN=memo.example.com` (도메인 보유 시 자동 HTTPS)
- [ ] `CORS_ORIGINS` 에 와일드카드(`*`) 없이 실제 origin만
- [ ] `DATA_DIR/backups`(자동 백업) 를 다른 기기로 정기 복사
- [ ] Next.js / FastAPI 보안 패치 정기 업데이트

## 라이선스

MIT — 자세한 사항은 [LICENSE](./LICENSE), 의존성 라이선스는 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
