# 단축키

왼쪽 막대의 「단축키」(또는 `Ctrl+K` → 단축키 설정, 노트 우클릭 → 단축키 정하기)에서 한꺼번에 보고 정한다. 칸을 누르고 키를
누르면 바로 저장되고, 서버에 저장되므로 모든 기기에서 같다.

- **노트 열기**: 제목으로 노트를 찾아 단축키를 붙인다. 노트 id 로 기억하므로 이름을 바꾸거나 옮겨도 이어진다.
- **명령**: `Ctrl+K` 에 나오는 앱 명령.
- **템플릿**: 템플릿으로 새 노트 만들기. 템플릿 창의 「생성 단축키」와 같은 값이다.

쓸 수 있는 키는 `Shift`·`Ctrl/Cmd`·`Alt` 와 `Enter`, 또는 `Ctrl/Cmd+Alt(+Shift)+영문자·숫자`. 브라우저가 먼저 가져가는 조합
(`Ctrl+Shift+N` 등)과 글자 입력을 막는 조합을 피하려고 여기까지만 연다. 한글 조합 중에 누르면 글자를 확정한 뒤 실행한다.
한 단축키는 한 곳에만 정할 수 있다.

## 구현

- 저장: 명령·노트는 `/api/shortcuts` (사용자 메타의 `shortcuts`), 템플릿은 템플릿의 `shortcut`. 서버가 둘 사이의 겹침도 막는다.
- 「오늘 노트 열기」는 오늘 노트 템플릿이 있으면 그 템플릿의 `shortcut` 을 쓴다. 템플릿이 생기기 전에 명령에 정해 둔 단축키는
  그 템플릿에 단축키를 저장할 때 넘어간다.
- `useShortcuts.ts` 가 듣고, `ShortcutManager.tsx` 가 정하는 창, `templateShortcuts.ts` 가 허용하는 키 규칙(서버 `TEMPLATE_SHORTCUT` 과 같음).
- 테스트: `scripts/test_shortcuts_api.py`, `node scripts/test_template_shortcuts.cjs`.
