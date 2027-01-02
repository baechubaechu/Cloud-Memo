# 시험하고 서버에 올리기

평소에는 바뀐 부분의 시험만 돌고, 오래 걸리는 Windows 시험, 맥 시험, 가상 폰 시험은 서버에 올리기 전에 한 번만 돈다.

## 평소: 브랜치나 `main` 에 올렸을 때

`CI` 가 바뀐 파일을 보고 고른다. 고르는 규칙은 `scripts/changed-tests.sh` 한 곳에 있다.

| 바뀐 것 | 도는 시험 |
|---------|-----------|
| `web/` | web (타입, 린트, 화면 쪽 시험, 빌드), editor (진짜 브라우저) |
| `api/`, `scripts/*.py` | api |
| 문서, `desktop/`, `mac/`, `android/`, `deploy/` | 앱 파일이 최신인지만 (apps, 늘 돈다) |
| 목록에 없는 파일 | 전부 |

브랜치에서는 `main` 에서 갈라진 뒤의 변경 전체를, `main` 에서는 이번에 올린 변경을 본다.
`desktop/`, `mac/`, `android/` 의 동작을 크게 고쳐 미리 보고 싶으면 그 브랜치에서 하나만 직접 돌린다.

```bash
gh api -X POST repos/OWNER/NAME/actions/workflows/desktop.yml/dispatches -f ref=<브랜치>   # 맥은 mac.yml, 폰은 android.yml
```

## 서버에 올릴 때

**`release` 를 손으로 옮기지 않는다.** `Release` 를 `main` 에서 `deploy=true` 로 돌린다.

```bash
gh api -X POST repos/OWNER/NAME/actions/workflows/release.yml/dispatches -f ref=main -f 'inputs[deploy]=true'
```

1. `main` 의 그 커밋에서 web, api, editor, apps, Windows, 맥, 가상 폰 시험을 모두 돌린다 (10분쯤).
2. 모두 통과하면 `release` 를 그 커밋으로 옮기고, 서버가 1분 안에 받아 간다. 하나라도 실패하면 옮기지 않는다.

- 실패가 코드 문제가 아니면(가상 폰이 가끔 그렇다) 실패한 것만 다시 돌린다. 통과하면 이어서 `release` 가 옮겨진다:
  `gh api -X POST repos/OWNER/NAME/actions/runs/<번호>/rerun-failed-jobs`
- 코드 문제면 `main` 에서 고친 뒤 처음부터 다시 돌린다.
- `deploy` 를 빼면 시험만 하고 올리지 않는다.
- 손으로 `release` 를 옮겨도 전체 시험이 돌지만, 서버가 그 시험이 시작되기 전에 확인하면 기다리지 않고 올릴 수 있다.
