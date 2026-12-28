# VPS 배포

본인이 빌린 Linux 서버(VPS, AWS Lightsail·Hetzner·Oracle Cloud 같은 클라우드 VM)에 **Docker Compose**로 전체 스택을 띄웁니다.  
데이터는 **당신의 디스크**에만 있으며, Cloud Memo 운영자의 클라우드가 아닙니다.

## 요구 사항

- Docker + Docker Compose v2
- (권장) 본인 도메인 → 서버 공인 IP 로 A 레코드
- 클라우드 VM 은 방화벽에서 80, 443 인바운드 허용

## 빠른 시작

```bash
git clone https://github.com/baechubaechu/Cloud-Memo.git /opt/cloud-memo
cd /opt/cloud-memo
cp deploy/vps/.env.example deploy/vps/.env
nano deploy/vps/.env   # JWT_SECRET, INITIAL_USER_PASSWORD, DOMAIN 등
bash deploy/vps/setup.sh
```

`JWT_SECRET` 생성:

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(48))"
```

## 수동 실행

```bash
docker compose -f deploy/vps/docker-compose.yml --env-file deploy/vps/.env up -d --build
```

## 열리는 포트

밖으로 여는 것은 `memo-web`(Caddy) 의 80·443 뿐입니다. 화면은 정적 파일로 Caddy 가 직접 주고, `/api/*` 만 API 로
넘깁니다. DB(5432)·API(8000)는 compose 내부 네트워크로만 통합니다.
DB 에 직접 붙으려면 `docker compose -f deploy/vps/docker-compose.yml exec memo-postgres psql -U memo` 를 씁니다.

## 접속

- `DOMAIN` 설정 시: `https://<DOMAIN>`
- 로컬 테스트: `http://localhost` (Caddy 80)

## 백업

`memo-backup` 이 하루에 한 번 `DATA_DIR/backups` 에 DB 덤프(14개 보관)와 첨부 묶음(3개 보관)을 남깁니다.
같은 서버의 백업은 실수는 막아도 서버·디스크 사고는 못 막으니, 이 폴더를 주기적으로 다른 곳에 복사해 두세요.
복원 방법은 [`../README.md`](../README.md).
