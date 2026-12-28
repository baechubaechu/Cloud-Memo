# 집 허브 (저전력 기기) 프로필

**항상 켜진 사용자 소유 허브** — 라즈베리 파이, NAS, 미니 PC 등.  
AI 워커를 빼서 리소스를 줄였습니다. 화면은 정적 파일이라 Node 서버 없이 Caddy 하나가 화면과 API 입구를 맡습니다.
접속은 **Tailscale** 로 하는 것을 권장합니다 — 밖에서도 닿고, HTTPS 인증서도 Tailscale 이 내줍니다.

> 제3자 메모 클라우드(SaaS)가 아닙니다. 데이터는 이 기기의 `DATA_DIR`에만 있습니다.

## 권장 사양 (참고)

| 항목 | 권장 |
|------|------|
| 보드 | Raspberry Pi 5 **4GB+** + NVMe SSD |
| 저장 | 256GB~ (첨부 많으면 512GB+) |
| 전력 | 유휴 약 3W 전후 (24h 연간 전기 ~1–2만 원대) |

## 빠른 시작

```bash
cd /opt/cloud-memo   # 또는 clone 경로
cp deploy/hub/.env.example deploy/hub/.env
nano deploy/hub/.env
bash deploy/hub/setup.sh
```

## 접속 — HTTPS 로 (Tailscale)

기기 보관(오프라인 사용), 홈 화면에 앱 설치, 음성 녹음은 브라우저가 **HTTPS 에서만** 허용합니다.
`http://<허브-LAN-IP>` 로도 열리지만 그 세 가지는 꺼집니다. Tailscale 이 인증서를 내주므로 설정은 한 줄입니다.

1. 허브에 [Tailscale](https://tailscale.com/) 설치·로그인, 폰·노트북도 같은 tailnet 에 가입
2. tailnet 관리 화면에서 MagicDNS 와 HTTPS 인증서를 켭니다
3. 허브에서: `tailscale serve --bg 80`
4. 어느 기기에서든 `https://<허브-기기이름>.<tailnet-이름>.ts.net`

포트포워딩 없이 **본인 네트워크**로만 접속됩니다. 화면과 API 가 같은 주소로 나가므로 접속 주소가 바뀌어도
다시 빌드할 필요가 없습니다. (`tailscale serve` 문법: <https://tailscale.com/docs/reference/tailscale-cli/serve>)

> 이 경로는 설정 파일까지만 만들었고 실제 허브 기기에서는 아직 확인하지 않았습니다.

## 백업

`memo-hub-backup` 이 하루에 한 번 `DATA_DIR/backups` 에 DB 덤프와 첨부 묶음을 남깁니다. 같은 디스크의 백업은
실수는 막아도 디스크 고장은 못 막으니, 이 폴더를 주기적으로 다른 기기에 복사해 두세요. 복원은 [`../README.md`](../README.md).

## NAS

시놀로지·QNAP 등 Docker 지원 NAS는 동일 compose를 GUI에서 import 하거나 SSH로 `setup.sh` 실행.

## 향후

v1 제품화 시 허브 전용 이미지( API+DB만, 클라이언트는 각 기기 앱 )로 더 가벼워질 수 있습니다.
