# 노트 템플릿

옵시디언 Templater 플러그인의 문법을 쓴다. 제목과 본문 모두에서 동작한다.

## 문법

| 쓰는 법 | 결과 |
| --- | --- |
| `{{date}}` `{{time}}` `{{title}}` | 오늘 날짜, 지금 시각, 노트 제목 |
| `{{date:YYYY년 M월 D일 dddd}}` | 날짜 형식 지정 ([moment 형식](https://momentjs.com/docs/#/displaying/format/), 요일은 한국어) |
| `{{date-1d}}` `{{date+1w:MM/DD}}` | 날짜 계산. 단위는 `d` `w` `M` `y` `h` `m` |
| `<% 식 %>` | 식의 결과를 넣는다 |
| `<%* 코드 %>` | 자바스크립트를 실행한다. `tR += "글"` 로 글을 더한다 |
| `<%-` `-%>` / `<%_` `_%>` | 앞뒤의 줄바꿈 하나 / 공백 전부를 지운다 |

`<% %>` 안에서는 `await` 를 빠뜨려도 된다. `<%* %>` 코드에서 값을 받아 쓸 때는 `await` 가 필요하다.

### 쓸 수 있는 기능

- `tp.date`: `now(형식, 더할 날수, 기준 날짜, 기준 형식)`, `yesterday`, `tomorrow`, `weekday(형식, 요일)`
- `tp.file`: `title`, `content`, `tags`, `folder()`, `path()`, `creation_date()`, `last_modified_date()`,
  `cursor(번호)`, `selection()`, `exists(노트)`, `include(템플릿 이름 또는 노트)`,
  `move(경로)`·`rename(제목)` (새 노트를 만들 때만, 없는 폴더는 만든다)
- `tp.system`: `prompt`, `suggester`, `multi_suggester`, `clipboard`
- `moment`

### Templater 와 다른 점

- 없는 것: `tp.web`, `tp.user`, `tp.frontmatter`, `tp.obsidian`, `tp.app`, `tp.hooks`, `tp.config`, `tp.file.create_new`,
  `tp.file.find_tfile`, `tp.file.cursor_append`. 쓰면 어떤 기능이 없는지 알려 준다.
- 커서는 번호가 가장 작은 자리 한 곳에만 간다.
- `include` 로 노트를 불러오면 글로만 넣는다. 그 안의 `<% %>` 는 실행하지 않는다 (템플릿을 불러오면 실행한다).
- 입력창에서 「취소」나 Esc 를 누르면 템플릿 전체를 그만두고 노트를 만들지 않는다. 「건너뛰기」가 `null` 을 돌려준다.

## 오늘 노트

템플릿 하나에 「오늘 노트로 사용」을 켠다. 「오늘 노트 열기」(왼쪽 막대, `Ctrl+K`)와 그 템플릿의 단축키가
제목 양식(보통 `{{date}}`)으로 제목을 정하고, 대상 폴더와 하위 폴더에 그 제목의 노트가 있으면 열고 없으면 만든다.
대상 폴더를 정하지 않으면 최상위에서만 찾는다 (본문에 `tp.file.move` 가 있으면 모든 폴더). 다른 폴더에 있는 같은 날짜
노트는 열지 않는다. 어느 노트가 데일리 노트인지 정하는 규칙은 `dailyNote.ts` 한 곳에 있다.

**첫 설정.** 오늘 노트 템플릿을 정한 적이 없으면 쌓인 날짜 노트를 보고 폴더와 제목 형식을 짐작한다 (`dailySetup.ts`).
이름 전체가 데일리인 폴더(`00 Daily`)가 이름에 daily 가 들어갈 뿐인 폴더보다 먼저고, 그다음은 최근 14일에 쓴 폴더, 노트가 많은
폴더 순서다. 이름 전체가 데일리인 폴더가 하나뿐이고, 최근에 쓴 날짜 노트가 3개 이상 있고, 그 안에 `Templates`·`템플릿` 노트가 있으면
그 내용으로 바로 저장하고 알린다. 아니면 관리창에 채워 두고 저장은 사용자가 한다. 템플릿을 지운 뒤에는 자동으로 다시 정하지 않는다.

**매일 자동으로 만들기** (`daily_auto`, 기본 켜짐). 템플릿은 브라우저에서만 실행할 수 있어 서버가 혼자 만들지 않는다. 앱이나
바탕화면 위젯이 켜져 있으면 날이 바뀔 때, 아니면 그날 처음 켤 때 만든다 (`dailyAuto.ts`, `useDailyAuto.ts`). 열려 있는 노트와 화면은
그대로 둔다. 입력창·클립보드를 쓰거나 오류가 나는 템플릿은 건너뛰고 「오늘 노트 열기」를 누를 때 만든다. 자정에 만들어지므로 그 뒤에
어제 노트에서 끝낸 할 일은 「못 끝낸 할 일 가져오기」 결과에 반영되지 않는다. 하루에 하나만 생기게 하는 일은 `POST /api/notes/daily`
가 맡는다. 만든 날을 기록해, 지운 노트를 그날 자동으로 다시 만들지 않는다.

단축키는 `Ctrl/Cmd+Alt(+Shift)+글자·숫자` 또는 `Shift`·`Ctrl/Cmd`·`Alt` 와 `Enter`. `Shift+Enter` 를 정하면 본문의
Shift+Enter 줄바꿈 대신 실행된다 (줄바꿈은 Enter). 한글 조합 중에 누르면 글자를 확정한 뒤 실행한다.

## 폴더별 템플릿

템플릿의 「자동 적용 폴더」에 폴더를 더하면, 그 폴더와 하위 폴더에서 새 노트를 만들 때 템플릿이 적용된다 (Templater 의
Folder Templates). 위쪽으로 가장 가까운 폴더에 정한 템플릿이 이기고, 한 폴더에는 템플릿 하나만 정할 수 있다. 다른 템플릿에
저장하면 그쪽으로 옮겨 간다. 노트는 「생성 대상 폴더」가 아니라 새 노트를 누른 폴더에 생긴다.

- 없는 노트로 가는 링크에서 만들 때도 적용한다. 링크가 끊기지 않게 제목과 폴더는 링크대로 두고 `tp.file.move`·`rename` 은 무시한다.
- 템플릿이 오류로 멈추면 이유를 알리고 빈 노트를 만든다. 입력창에서 취소하면 노트를 만들지 않는다 (링크에서는 빈 노트).
- AI 연결, 옵시디언 가져오기, 최상위의 새 노트에는 적용하지 않는다.

노트를 템플릿으로 등록하는 길은 둘이다. 관리창의 「노트에서 가져오기」는 Templater 문법이 있거나 이름·폴더에 "템플릿"/"template" 이
들어간 노트를 보여 주고 여러 개를 한꺼번에 등록한다. 노트 우클릭의 「템플릿으로 등록」은 한 개를 관리창에 채운다. 본문을 복사하는
것이라 노트를 나중에 고쳐도 템플릿은 바뀌지 않고, 같은 이름으로 다시 등록하면 본문만 갱신한다.
`02 Projects/Templates/양식` 처럼 `Templates`·`템플릿` 하위 폴더에 둔 노트는 그 위 폴더에 자동 적용하도록 제안하고, 끄거나 바꿀 수 있다.

## 구현

- `web/src/components/memo/templateRuntime.js` — 문법 해석과 `tp`. 앱 번들과 섞이지 않고 원문(`rawLoader.cjs`)으로 읽는다.
- `templateSandbox.ts` — 출처 없는 sandbox iframe 안의 워커에서 실행. 로그인 토큰·저장소·네트워크에 닿지 못하고,
  `TemplateHost` 에 적힌 부탁(입력창, 노트 읽기 등)만 할 수 있다. 입력을 기다리는 시간을 빼고 10초가 지나면 끊는다.
  배포 CSP 의 `worker-src` 에 `blob:` 이 필요하다 (`caddy/`).
- `useTemplates.ts` — 새 노트·오늘 노트·삽입·미리보기. 단축키를 듣는 곳은 `useShortcuts.ts` ([`SHORTCUTS.md`](./SHORTCUTS.md)).
- `folderTemplates.ts` — 폴더에 적용할 템플릿을 고르는 규칙, 노트를 템플릿으로 옮기는 규칙. 화면은 `TemplateImport.tsx`.
- 서버는 양식을 그대로 보관한다 (`daily` 는 사용자마다 하나). `POST /api/notes` 의 `template_id` 는 `{{date}}`·`{{time}}`·
  `{{title}}` 만 바꾸는 간단한 길이고 앱은 쓰지 않는다.
- 테스트: `node scripts/test_template_variables.cjs`, `scripts/test_templates_api.py`.
