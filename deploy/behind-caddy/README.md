# 기존 Caddy 뒤에 붙이기

서버에 이미 80·443 을 쓰는 Caddy(다른 서비스의 것)가 있을 때 쓰는 프로필. 메모 앱은 포트를 열지 않고,
기존 Caddy 가 메모 주소로 온 요청만 넘겨 준다. 인증서도 기존 Caddy 가 받는다.

## 순서 — 주소는 마지막에 연다

1. `.env` 를 만들고(`.env.example` 참고) 올린다. 이 시점에는 인터넷에서 접속되지 않는다.
   ```bash
   docker compose -f deploy/behind-caddy/docker-compose.yml --env-file deploy/behind-caddy/.env up -d --build
   ```
2. 다른 곳에서 쓰던 노트가 있으면 DB 와 첨부를 옮긴다 (`deploy/README.md` 의 복원 절).
3. 비밀번호를 바꾼다. 개발용 DB 를 옮겼다면 기본 비밀번호가 들어 있으니 반드시.
   ```bash
   docker compose -f deploy/behind-caddy/docker-compose.yml --env-file deploy/behind-caddy/.env \
     exec memo-api python -m app.scripts.change_password_cli --password '새 비밀번호'
   ```
   노트를 암호화한 뒤에는 `--recovery-code` 도 있어야 한다. `set-password.sh` 가 둘 다 물어본다.
4. 기존 Caddy 의 Caddyfile 에 블록을 추가하고 다시 읽힌다 (먼저 백업, `caddy validate`).
   ```
   memo.example.org {
       encode zstd gzip
       reverse_proxy memo-web:80
   }
   ```

## 알아 둘 것

- `EDGE_NETWORK` 는 기존 Caddy 컨테이너가 들어 있는 Docker 네트워크. `memo-web` 이 거기에 들어가야 기존 Caddy 가
  `memo-web` 이름으로 찾는다.
- 프록시가 두 겹이라 `PUBLIC_BASE_URL` 을 꼭 넣는다 (AI 앱용 OAuth 메타데이터가 이 주소를 쓴다).
- 이미지 빌드(특히 화면)는 메모리를 1GB 넘게 쓴다. 작은 서버에서는 다른 곳에서 빌드해 가져오는 편이 안전하다.
- 백업은 `DATA_DIR/backups` 에 매일 남는다. 다른 기기로도 복사해 둘 것.

## 백업을 다른 기기로

서버의 백업은 서버 디스크에만 쌓인다. Windows PC 로 매일 받아 두려면 `scripts/pull-server-backup.ps1` 을
작업 스케줄러에 등록한다 (PC 가 꺼져 있던 날은 다음에 켤 때 받는다):

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\pull-server-backup.ps1 -Server root@memo.example.org
```

받은 파일은 `data\server-backups` 에 있고, DB 덤프는 최신 30개, 첨부 묶음은 최신 5개를 남긴다.

## 자동 배포 — `release` 브랜치를 따라가기

`main` 에는 편하게 합치고, 서버에 올리고 싶을 때만 `release` 브랜치를 그 커밋으로 옮긴다.
서버가 1분마다 `release` 를 확인해서, 새 커밋이고 CI 가 통과했으면 받아서 다시 빌드한다.

```bash
# 서버에서 한 번 (.env 에 AUTO_UPDATE_REPO, AUTO_UPDATE_BRANCH 를 넣은 뒤)
bash /opt/cloud-memo/deploy/behind-caddy/install-auto-update.sh
```

```bash
# 올리기: main 의 전체 시험을 돌리고, 모두 통과하면 release 를 그 커밋으로 옮긴다
gh api -X POST repos/OWNER/NAME/actions/workflows/release.yml/dispatches -f ref=main -f 'inputs[deploy]=true'
```

`release` 를 손으로 옮기지 않는다. 이유와 자세한 순서는 [`docs/RELEASE.md`](../../docs/RELEASE.md).

- 서버는 GitHub 에서 읽기만 한다 (공개 저장소라 열쇠가 필요 없다).
- DB 마이그레이션이 바뀐 커밋은 올리기 전에 백업을 한 번 더 남긴다.
- 올린 뒤 앱이 응답하지 않으면 직전 코드와 이미지로 되돌리고, 그 커밋은 브랜치가 움직일 때까지 다시 시도하지 않는다.
- 배포로 컨테이너가 바뀌기 전에 API·화면 로그의 최근 12시간을 `DATA_DIR/logs` 에 남긴다 (종류별 최신 10개, 쿼리 값은 지움).
- 기록: `DATA_DIR/auto-update.log`. 끄기: `systemctl disable --now cloud-memo-update.timer`.
