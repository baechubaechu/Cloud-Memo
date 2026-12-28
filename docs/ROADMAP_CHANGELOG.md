# 로드맵 변경 이력

본문 백로그는 역할별 파일로 나뉘어 있다. [`ROADMAP.md`](./ROADMAP.md) 인덱스 참고.

- 2026-05-07: 로드맵 파일 생성. Phase 1 (마커 기반 인라인 미디어 + 음성 녹음) 까지 구현됨.
- 2026-05-08: 위키링크 1차 구현이 cursor desync / 렌더 시점 문제로 회귀로 분류,
  회귀 섹션 신설. 숫자 제목 저장 안 됨 / 인라인 이미지 해상도 / `Workbench.tsx` 분리
  필요 항목을 회귀·기술 부채에 정리.
- 2026-05-10: `Workbench.tsx` 1차 분리 (`workbenchTypes`, `workbenchHelpers`,
  `CommandPalette`, `WorkbenchOverlays`) + 위키링크 자동완성 재설계
  (`wikilinkExtension`, CodeMirror autocomplete 기반) 완료. 위키링크 회귀 항목과
  우선순위에서 위키링크 재설계 항목을 닫고, 다음 단계는 backlinks 패널.
- 2026-05-10: `Workbench.tsx` 2차 분리 → `WorkbenchSidebar.tsx` (트리 + 검색 +
  DnD + 멀티선택). `Workbench.tsx` ≈3620 → ≈3028줄.
- 2026-05-10: `Workbench.tsx` 3차 분리 → `WorkbenchMobilePanels.tsx`,
  `workbenchCommands.ts`, `WorkbenchRightPanel.tsx`. `Workbench.tsx`
  ≈3028 → ≈2551줄.
- 2026-05-11: `Workbench.tsx` 4차 분리 → `WorkbenchEditor.tsx`.
  `Workbench.tsx` ≈2551 → ≈2136줄.
- 2026-05-11: `editor.ts` 단일 파일 → `editorGlobals` / `editorCursor` /
  `editorAttachmentLine` / `editorHydrate` / `editorWidgets` / `editorDecorations` /
  `editorMediaInput` / `editorMouseHandlers` / `editorKeymaps` / `editorTheme` +
  `editor.ts` 재export. 이어서 Facet 기반 컨텍스트 주입으로 전역 슬롯 제거.
- 2026-05-11: `ROADMAP_NEXT.md` 추가 — 짧은 컨텍스트로 다음 작업만 볼 때 사용.
- 2026-05-11: 로드맵 분할 — `ROADMAP_PRODUCT.md`, `ROADMAP_PHASES.md`,
  `ROADMAP_PLATFORM.md`, `ROADMAP_TECH.md`, `ROADMAP_CHANGELOG.md` 로 이전하고
  `ROADMAP.md` 는 인덱스 전용으로 정리.
- 2026-10-03: 자동 저장·노트 전환 데이터 손실 4건 수정(undo 히스토리 누출, 저장 응답
  덮어쓰기, 태그·폴더 되돌림, 그림 유실) + 태그 달린 노트 삭제 500 수정. 목록 쿼리
  `defer`, 업로드 스레드풀, 자동 저장의 용량 조회 제거.
- 2026-10-03: 휴지통 잔재 제거(삭제는 영구 삭제, 첨부도 행+파일 삭제), 노트 「+ 태그」
  에서 태그 생성. 체크리스트·할 일·명령 팔레트·슬래시·위키링크·데일리 노트·숫자 제목을
  브라우저에서 확인해 완료 처리. 남은 점검 결과(성능 2건, 배포 설정 등)는 `ROADMAP_TECH.md`.
- 2026-10-03: **동기화 1단계** — 노트 `revision`/`change_seq`, 서버 3-way 병합
  (`diff-match-patch`, `before_merge` 스냅샷), `GET /api/sync/changes` 3초 폴링,
  열린 노트에 원격 변경 반영. 방식은 Obsidian Sync 와 같은 노트 단위 버전 + 병합으로 결정
  (CRDT 아님). 오프라인 편집을 다음 단계로 구체화.
- 2026-10-03: **오프라인 편집 1·2단계** — 못 보낸 편집을 IndexedDB 에 보관·재시도,
  모든 노트 사본을 기기에 내려받아 오프라인에서 목록·검색·열기·편집. 남은 것(앱 셸,
  작업 큐, 그림·첨부)과 큰 파일 나누기 후보를 로드맵에 기록.
- 2026-10-04: 직접 확인에서 나온 문제 수정(제목 한글 자동 저장, 렌더된 줄 위 파일 드롭,
  첨부 제거 시 본문 마커 정리, 새 노트 포커스 가드). 버전 정책 변경 — 수동 체크포인트
  제거, 편집 중 1시간에 한 번 + 병합 직전 스냅샷, 7일 보관.
- 2026-10-04: **프라이버시** — 기기 보관을 기본 꺼짐 + 로그인 시 선택으로 바꾸고, 보관하는
  것은 전부 암호화(AES-GCM, 키는 비밀번호에서 만들어 메모리에만). 로그아웃 시 전부 삭제.
  API 응답 `no-store`, 서비스 워커가 `/api/*`·다른 출처 응답을 저장하지 않게 함.
- 2026-10-04: 백링크 패널(깨진 링크, 줄 이동), 사본 버전 비교를 본문 없이 하도록 색인 분리.
- 2026-10-08: 코드 리뷰 후 기기 초안은 IndexedDB 트랜잭션 완료를 확인해야 저장 성공으로
  처리하도록 수정. 여러 탭의 보관소 연결·키를 닫고 실제 삭제 완료를 기다리며 실패는 표시.
  앱 시작 시 이전 평문 API 캐시 정리, 탭 간 로그아웃 반영, 서버 백링크의 제목 앞뒤 공백
  처리 일치. 저장소 실패·트랜잭션 취소·다중 탭 삭제 및 백링크 회귀 테스트 추가.
- 항목을 추가/소진할 때마다 가능하면 같은 PR 안에서 관련 로드맵 파일도 같이 갱신.
- 2026-10-08: 위키링크 자동완성의 폴더 경로 표시·검색, 절대 경로 링크 생성·이동 구현.
  기존 제목 링크는 같은 폴더 우선 및 모호성 안내, 백링크·깨진 링크 해석도 통일.
  CodeMirror 자동완성 목록의 기본 monospace 상속을 제거해 본문 글꼴과 일치.
  클라이언트·서버 공통 경로 테스트, 실제 백링크 API, 브라우저 후보·선택·이동 검증 통과.
- 2026-10-08: 제목 편집 확정(다른 곳 클릭·사이드바 이름 편집 완료) 시 중복 제목을
  사용 가능한 `무제 노트` 이름으로 자동 변경. 본문 보존, 이동 시 중복 차단은 유지.
- 2026-10-08: 폴더별 노트 이름 중복 방지 및 무제 노트 번호 자동 배정 구현.
  생성·이름 변경·이동·복원·AI 제목 변경·폴더 삭제 경로 검증. 실제 로컬 API에서
  동시 생성·동시 이름 변경을 포함한 회귀 테스트 통과. 기존 중복 이름은 보존.
- 2026-10-08: 멀티선택한 노트·폴더를 드래그로 이동할 때 커서 옆에 총 이동 개수를
  표시하는 UX 항목 추가.
- 2026-10-08: 노트 템플릿 백로그 추가(폴더별 기본 템플릿, 지정 단축키로 양식·대상 폴더를
  선택해 생성). 최근 수정 확인용 `BROWSER_CHECKLIST.md` 추가. 직접 검증 결과는 아직 없음.
- 2026-05-11: `deploy/` 배포 프로필 분리 — VPS, 집 허브(저전력), 데스크톱 로컬, 본인 클라우드 VM. 제품 원칙: 벤더 메모 SaaS·제3자 동기화 저장소 없음.
- 2026-05-11: `ROADMAP_PRODUCT.md` **동기화 · 사용자 허브** 절 추가 — 허브 연결, **자동 동기화 켜기/끄기**, 수동 동기화·상태 표시, 오프라인 큐·충돌 UI 백로그.
- 2026-05-11: `ROADMAP_PRODUCT.md` 에 **모바일 · 태블릿 · 브라우저 호환** 절 신설
  (구현 백로그 + 수동 검증 표). 미디어 툴바 UX 잔여는 해당 절로 흡수.
  `ROADMAP_TECH.md` 다음 단계, `ROADMAP_NEXT.md`, `ROADMAP.md` 인덱스 표에 링크 반영.
- 2026-05-21: `ROADMAP_PRODUCT.md` **홈 · 바탕화면 위젯** 절에 **참고 서비스 분석
  (TickTick · 스케두)** 하위 절 추가 — 벤치마크·차이·CloudMemo 합성·구현 순서 재확인.
- 2026-05-11: `ROADMAP_PRODUCT.md` 에 **단축키 (기본 + 사용자 지정)** 절 추가.
  고정 기본(`Ctrl+Z` 등)·command id·노트/페이지 이동·scope·저장. §0·명령 팔레트·도움말 연동.
- 2026-05-11: `ROADMAP_PRODUCT.md` 에 **홈 · 바탕화면 위젯 (Rainmeter 스타일)** 절 추가.
  오늘 노트·빠른 메모·캘린더, Windows/macOS/iOS·Android 백로그. `ROADMAP_PLATFORM.md`
  캘린더·`ROADMAP.md`·`ROADMAP_NEXT.md` 링크.
- 2026-05-11: `ROADMAP_PRODUCT.md` 에 **Obsidian 볼트 이식 (import)** 절 추가.
  §0 우선순위 8번, MVP/2차 범위·기술 메모. `ROADMAP_NEXT.md` 우선순위 문구 반영.
- 2026-05-11: 동 절을 **웹(데스크톱) · 네이티브 앱(모바일·태블릿)** 으로 재정의.
  폰·태블릿은 별도 앱, 웹은 데스크톱 브라우저 검증 중심. 인덱스·`ROADMAP_NEXT`·
  `ROADMAP_TECH` 문구 갱신.
- 2026-12-28: **휴지통 복구** — 삭제는 휴지통으로(30일 뒤 자동 완전 삭제), 되살리기·완전 삭제·비우기.
  휴지통의 노트는 목록·읽기·저장에서 없는 것으로 취급(404)하고 이름을 비워 준다. 되살릴 때 같은 이름이
  있으면 「(복원)」 을 붙인다. 다른 기기에는 삭제 흔적(tombstone)으로 알리고, 되살리면 흔적을 지운다.
  **충돌 사본** — 서버 병합이 내 변경을 적용하지 못하면(이전에는 조용히 버려짐) 내가 보낸 본문 전체를
  「제목 (충돌 사본)」 노트로 남기고 화면에 알린다. 개발 스크립트는 기본으로 이 PC 에서만 접속
  (`MEMO_DEV_LAN=1` 일 때만 LAN 공개), `dev-all.ps1` 에 BOM 추가(Windows PowerShell 5.1 에서 구문 오류).
  `scripts/test_trash_and_conflict.py` 추가.
- 2026-12-28: **배포 포트·의존성** — VPS compose 에서 DB·API·웹 포트 공개 제거(Caddy 80·443 만), 루트 compose 는
  `127.0.0.1` 에만 공개, `setup.sh` 가 `POSTGRES_PASSWORD` 도 검사. Caddy 헤더가 녹음을 막던 것 수정
  (`microphone=(self)`, `media-src`). Next 15.1.8 → 15.5.31, FastAPI 0.169·Starlette 1.11·Pillow 13 등으로 올림.
  `passlib`·`python-jose` 를 `bcrypt`·`PyJWT` 직접 사용으로 교체(기존 비밀번호 해시·토큰 형식 그대로).
  `api/requirements-dev.txt`(httpx) 추가. 남은 감사 항목: Pillow 1건(수정판 없음), 프런트 빌드 도구 9건.
- 2026-12-28: **점검 보고 남은 항목** — (보안) 일반 파일 첨부는 새 탭으로 열지 않고 내려받기, 로그인 연속 5회 실패 시
  잠금(두 배씩, 최대 60초), 비밀번호 변경 시 이전 토큰 무효화(`token_version`). (웹) 정적 내보내기(`output: "export"`)로
  바꿔 Caddy 가 화면을 직접 주고 `/api/*` 만 넘김 — Node 웹 컨테이너와 별도 caddy 서비스가 `memo-web` 하나로 합쳐짐.
  API 주소는 같은 출처 상대 경로(빌드에 주소 안 넣음). Pretendard 글꼴을 앱에 포함(jsdelivr 제거).
  (허브) Caddy 가 80 포트 하나만 열고 HTTPS 는 `tailscale serve --bg 80` — 실제 허브에서는 미확인.
  (백업) compose 의 `memo-backup` 이 매일 DB 덤프·첨부 묶음, 로컬은 `scripts/backup.ps1`.
  (도구) ESLint 설정, `scripts/test-live.sh`(임시 DB 에서 전체 테스트), `scripts/test_auth.py`, GitHub Actions CI.
- 2026-12-28: **AI 가 노트를 쓰는 통로** — AI 연결(토큰·허용 폴더·폐기), 찾기·새 노트·끝에 이어 쓰기 API
  (`/api/agent/v1`), 중복 방지 키, 요청·크기 제한, 요청 기록, 묶음 단위 취소. 같은 함수를 감싼 MCP 주소(`/mcp`)와
  ChatGPT 용 OAuth(`/oauth/*`). 앱에 「AI 연결」 창. 쓰이지 않던 `ai_jobs` 큐와 `worker/` 는 제거(마이그레이션 006).
  상세는 `docs/AI_CHANNEL.md`. 실제 Claude·ChatGPT 연결과 예약 실행은 서버 배포 뒤 확인 예정.
- 2026-12-28: **폰·태블릿 화면** — 작은 화면에서 사이드바를 서랍으로, 노트 툴바를 메뉴로. 위쪽 막대에 오늘 노트·
  새 노트. 터치 기기는 누르는 자리 44px, 입력칸 글자 16px, 우클릭 대신 `⋯` 버튼. 기준은 `screenQueries.ts`.
- 2026-12-28: **템플릿을 Templater 문법으로** — `<% tp.* %>`·`<%* 코드 %>`·`{{date:형식}}`, 입력창·고르기, 커서 위치, 다른
  템플릿 불러오기, 미리보기, 본문 `/` 메뉴. 코드는 앱과 분리된 워커에서 실행. 「오늘 노트 열기」가 지정한 템플릿과
  폴더를 쓴다(왼쪽 막대 버튼 추가). 스키마 마이그레이션 없음. 상세는 `docs/TEMPLATES.md`.
- 2026-10-15: 최근 커밋 리뷰 반영 — 제목 타이핑 중에는 링크 자동 수정을 미루고 확정 때 한 번만
  (`update_links`, 서버가 원래 이름 기억), 제목 중복 409 때 본문은 저장, 링크 제목 안 서식 문자로
  HTML 이 깨지던 문제 수정. 링크 검색은 `[[` 가 있는 노트만 읽음.
