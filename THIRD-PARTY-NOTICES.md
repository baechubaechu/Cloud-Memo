# Third-Party Notices

이 프로젝트는 다음 오픈소스 프로젝트와 폰트를 사용합니다. 각 라이선스 원문은
해당 패키지/배포처에서 제공됩니다.

## 폰트

### Pretendard (SIL OFL 1.1)
- 사이트: https://github.com/orioncactus/pretendard
- 라이선스: SIL Open Font License 1.1
- 사용 방식: npm 패키지 `pretendard` 의 글꼴 파일을 수정 없이 앱에 포함

### Inter (SIL OFL 1.1) / JetBrains Mono (SIL OFL 1.1)
- 빌드할 때 Google Fonts 에서 받아 앱에 포함 (`next/font`).

## 자바스크립트/타입스크립트 의존성 (web/)

| 패키지 | 라이선스 |
| --- | --- |
| next | MIT |
| react, react-dom | MIT |
| tailwindcss, autoprefixer, postcss | MIT |
| @codemirror/autocomplete, @codemirror/lang-markdown, @codemirror/language-data | MIT |
| @uiw/react-codemirror | MIT |
| d3-force | ISC |
| moment | MIT |
| @ducanh2912/next-pwa | MIT |
| eslint, eslint-config-next | MIT |
| typescript | Apache-2.0 |

## Python 의존성 (api/)

| 패키지 | 라이선스 |
| --- | --- |
| fastapi | MIT |
| uvicorn | BSD-3-Clause |
| sqlalchemy | MIT |
| psycopg2-binary | LGPL with linking exception |
| alembic | MIT |
| pydantic, pydantic-settings | MIT |
| python-multipart | Apache-2.0 |
| bcrypt | Apache-2.0 |
| PyJWT | MIT |
| cryptography | Apache-2.0 또는 BSD-3-Clause |
| diff-match-patch | Apache-2.0 |
| icalendar | BSD-2-Clause |
| recurring-ical-events, x-wr-timezone | LGPL-3.0-or-later (수정 없이 pip 로 설치) |
| Pillow | HPND (PIL Software License) |

## 인프라

| 컴포넌트 | 라이선스 |
| --- | --- |
| Caddy | Apache-2.0 |
| PostgreSQL | PostgreSQL License (BSD-like) |
| Docker 이미지 (alpine 등) | 각 배포자 라이선스 준수 |

## 프로젝트 자체

본 프로젝트의 자체 코드는 [LICENSE](./LICENSE) 파일에 따라 MIT 라이선스로
배포됩니다.
