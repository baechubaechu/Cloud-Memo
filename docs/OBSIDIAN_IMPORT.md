# 옵시디언 노트 가져오기

볼트가 있는 PC 에서 스크립트를 실행하면, 볼트를 읽어 Cloud Memo 서버로 보낸다. **볼트의 파일은 읽기만 한다.**

## 실행 (Windows, 레포 루트에서)

앱(API)이 켜져 있어야 하고, 실행하면 Cloud Memo 비밀번호를 묻는다. 잠근 폴더가 있으면 잠금 비밀번호도 묻는다.

```powershell
# 0. 백업 (로컬에서 쓸 때)
powershell.exe -ExecutionPolicy Bypass -File .\scripts\backup.ps1

# 1. 미리보기 — 아무것도 저장하지 않는다
powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트" -DryRun

# 2. 노트 10개로 시험 — 이미지·링크·속성 등이 고루 들어가게 골라 준다
powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트" -Limit 10

# 3. 전체 — 시험으로 가져온 10개는 다시 생기지 않는다
powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트"
```

서버에 올린 뒤에는 `-Server "https://내주소"` 를 붙인다. 앱의 특정 폴더 아래에 넣으려면 `-Into "폴더 이름"`
(시험과 전체를 같은 값으로 실행한다).

끝나면 노트와 첨부 개수를 원본과 비교해 보여 주고, 옮기지 못한 항목 목록을 화면과
`data\import-reports\` 의 파일에 남긴다. 빠진 것이 있으면 종료 코드가 1 이다.

## 무엇이 어떻게 옮겨지나

| 옵시디언 | Cloud Memo |
|---|---|
| 폴더 | 같은 구조의 폴더. 첨부만 든 폴더는 만들지 않는다 |
| `[[노트]]`, `[[노트#제목\|별칭]]`, `[글](노트.md)` | 앱의 경로 링크 `[[/폴더/노트#제목\|별칭]]`. 소제목 위치로 이동하지는 않고 노트를 연다 |
| 아직 없는 노트를 가리키는 링크 | 그대로 |
| `![[그림.png\|300]]`, `![](그림.png)`, `[[자료.pdf]]` | 그 노트의 첨부. 앱은 한 줄에 첨부 하나만 그리므로, 글이나 표 사이에 있던 것은 이름을 남기고 다음 줄에 둔다 |
| `![[노트]]` (끼워 넣기) | 글자는 그대로, 화면에는 링크로 보인다 |
| 태그 (속성의 `tags`, 본문의 `#태그`) | 앱의 태그. 본문 글자도 그대로 |
| 속성 (맨 위 `---` 부분) | 본문 맨 위에 글자 그대로. 속성 편집 화면은 아직 없다 |
| 만든·수정 날짜 | 속성의 `created`/`updated` 등이 있으면 그 날짜, 없으면 파일 날짜 |
| 어느 노트에도 없는 첨부, `.canvas` 등 | "옵시디언 첨부 모음" 노트에 파일로 모은다 |
| `.obsidian`, `.trash` 등 점으로 시작하는 폴더 | 가져오지 않는다 |

여러 노트가 같은 그림을 쓰면 노트마다 사본이 생긴다 (한 노트를 지워도 다른 노트의 그림이 남도록).
`MAX_UPLOAD_MB`(기본 25MB)보다 큰 첨부는 옮기지 않고 목록에 남긴다.

## 다시 실행하면

- 바뀌지 않은 노트는 건드리지 않는다. 새 노트와 원본에서 바뀐 노트만 반영한다.
- 가져온 뒤 **앱에서 고친 노트는 덮어쓰지 않고** 목록에 알린다.
- 앱의 휴지통에 있는 노트는 건너뛴다. 되살려 가져오려면 `-RestoreTrashed`. 완전히 지운 노트는 새로 가져온다.
- 원본에서 이름이나 위치만 바뀐 노트는 새로 만들지 않고, 앱에서는 원래 자리에 둔다.
- 원본에서 지운 노트는 앱에 그대로 두고 목록에 알린다.
- 볼트는 폴더 이름으로 구분한다. 볼트 폴더 이름을 바꿨다면 `scripts/import_obsidian.py --vault-name "예전 이름"` 으로 실행한다.

어느 노트가 어느 파일에서 왔는지는 `notes.metadata_json` 의 `obsidian` 에 적혀 있다 (DB 스키마 변경 없음).
테스트: `scripts/test_obsidian_import.py` (`scripts/test-live.sh` 가 임시 DB 로 실행).
