# Cloud Memo 배포 프로필

Cloud Memo는 **벤더 메모 SaaS가 아닙니다.** 데이터는 사용자가 통제하는 인프라(본인 VPS, 집 허브, PC)에만 둡니다.  
동기화·항상 켜진 허브는 **제3자 동기화 클라우드(Dropbox, iCloud 등)가 아닌, 사용자 소유 접점**을 전제로 합니다.

| 프로필 | 대상 | 문서 |
|--------|------|------|
| **VPS** | 본인 임대 서버, 도메인 + HTTPS | [`vps/README.md`](./vps/README.md) |
| **허브 (저전력)** | 라즈베리 파이, NAS, 24h 가동 집 장치 | [`hub/README.md`](./hub/README.md) |
| **데스크톱 로컬** | 개발·PC 허브, Docker 최소 | [`desktop-local/README.md`](./desktop-local/README.md) |
| **기존 Caddy 뒤** | 이미 다른 서비스의 Caddy 가 80·443 을 쓰는 서버 | [`behind-caddy/README.md`](./behind-caddy/README.md) |
| **클라우드 VM** | AWS Lightsail, Hetzner 등 **본인 계정** VM | [`cloud/README.md`](./cloud/README.md) |

## 어떤 프로필을 쓸까

```
밖에서도 항상 싱크 + 내 데이터만
  → hub (집) 또는 vps / cloud (본인 서버)

개발·기능 수정
  → desktop-local

파워유저 Docker 풀스택 (루트 compose)
  → 레포 루트 docker-compose.yml (VPS와 동일 구성)
```

## 공통

- 인증: 단일 비밀번호 잠금 (JWT)
- 데이터: `DATA_DIR` 아래 Postgres + `uploads/`
- 백업: compose 의 `memo-backup` 이 `DATA_DIR/backups` 에 매일 DB 덤프와 첨부 묶음을 남김 (로컬 Windows 는 `scripts/backup.ps1`)

## 백업에서 복원

```bash
# DB (현재 내용을 덤프 시점으로 되돌린다)
docker cp DATA_DIR/backups/db/memo-<시각>.dump memo-postgres:/tmp/r.dump
docker exec memo-postgres pg_restore -U memo -d memo --clean --if-exists /tmp/r.dump
# 첨부
tar -xzf DATA_DIR/backups/uploads/uploads-<시각>.tar.gz -C DATA_DIR/uploads
```

백업 폴더는 원본과 같은 디스크에 있다. 디스크·기기 사고에 대비하려면 다른 기기로 복사해 둔다
(예: `rsync -a DATA_DIR/backups/ 다른기기:/backup/cloud-memo/`).

상세 제품·로드맵: [`docs/ROADMAP_PRODUCT.md`](../docs/ROADMAP_PRODUCT.md)
