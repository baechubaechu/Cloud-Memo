# 데스크톱 로컬 프로필

**개발** 또는 **PC를 허브로 켜 둘 때** 사용합니다.  
Docker는 **Postgres만** 띄우고, API·Next는 호스트에서 실행해 HMR·디버깅이 빠릅니다.

## Windows (권장)

```powershell
# 1회
cd api; python -m venv .venv; .\.venv\Scripts\python -m pip install -r requirements.txt; cd ..
cd web; npm install; cd ..
cp deploy\desktop-local\.env.example deploy\desktop-local\.env

# 평소
powershell.exe -ExecutionPolicy Bypass -File .\scripts\dev-all.ps1
```

- Web: http://localhost:3000  
- API: http://localhost:8000  
- 기본 비밀번호: `1234` (개발용)

## Linux / macOS

```bash
cp deploy/desktop-local/.env.example deploy/desktop-local/.env
docker compose up -d memo-postgres   # 레포 루트 compose

cd api && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export $(grep -v '^#' deploy/desktop-local/.env | xargs)
.venv/bin/uvicorn app.main:app --reload --port 8000

cd web && npm install && npm run dev
```

## PC 허브로 쓸 때

- 개발 스크립트는 기본으로 **이 PC 에서만** 접속된다 (`127.0.0.1`). 개발 모드는 자동 로그인이 켜져 있어,
  LAN 에 열면 같은 Wi-Fi 의 누구나 비밀번호 없이 노트를 볼 수 있기 때문이다.
- 같은 LAN의 폰에서 쓰려면 실행 전에 `$env:MEMO_DEV_LAN = "1"` → `http://<PC-LAN-IP>:3000` (방화벽 3000/8000 허용).
  믿을 수 있는 네트워크에서만, 기본 비밀번호(`1234`)를 바꾼 뒤에 연다.
- PC를 끄면 다른 기기 동기화 중단 — **24h 싱크**는 [`hub`](../hub/) 또는 VPS 프로필 사용

## 테스트·백업

```bash
bash scripts/test-live.sh        # 임시 DB 를 만들어 전체 테스트 (실제 노트는 건드리지 않음, Git Bash)
cd web && npm run typecheck && npm run lint && npm test
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\backup.ps1   # data\backups 에 DB 덤프 + 첨부 묶음
```

## 데이터 위치

`DATA_DIR` (기본 `./data`) — `postgres/`, `uploads/`
