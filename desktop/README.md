# Windows 앱

메모 창과 바탕화면 위젯이 든 설치형 프로그램. 화면은 서버의 메모 앱(`/memo`, `/widget`)을 WebView2 로 보여 준다.
그래서 메모 기능은 서버를 갱신하면 같이 바뀐다. 창 동작을 고친 새 프로그램은 앱이 스스로 받아 설치한다([docs/APP_UPDATES.md](../docs/APP_UPDATES.md)).

## 설치와 사용

`CloudMemo.exe` 하나를 켜면 이 사용자에게 설치되고(관리자 권한 필요 없음) 바로 뜬다. 새 버전도 받은 파일을 켜면 덮어쓴다.
이미 같은 버전이나 더 새 버전이 설치돼 있으면 설치된 앱의 창만 띄운다. 받은 파일을 바탕화면에 두고 켜도 된다.
서명하지 않은 프로그램이라 처음에 "Windows의 PC 보호" 창이 뜰 수 있다 → 추가 정보 → 실행.

- 메모 창과 위젯은 로그인을 같이 쓴다. 위젯에서 누른 노트는 메모 창에서 열린다. 바깥 링크는 기본 브라우저로 간다.
- 위젯이 켜져 있으면 메모 창을 닫아도 알림 영역에 남는다. 위젯을 껐으면 창을 닫을 때 끝난다.
- Windows 를 시작할 때 위젯만 조용히 뜬다. 위젯 켜기, 다른 창 위에 두기, 투명도, 자동 실행, 끝내기는
  알림 영역 아이콘 메뉴에 있다. 위젯을 오른쪽 단추로 눌러도 같은 메뉴가 나온다.
- 위젯은 메모 창의 "계정" 창에서도 켜고 끈다.
- 시각을 적은 할 일을 그 시각에 알린다. 누르면 그 노트가 열린다([docs/TODOS.md](../docs/TODOS.md)).
- 새 버전은 메모 창을 닫았거나 컴퓨터를 쓰지 않을 때 저절로 바뀐다. 알림 영역 메뉴의 「업데이트 확인」으로 바로 바꿀 수도 있다.
- 위젯은 다른 창 아래에 있고 바탕화면 보기(Win+D)에서는 남는다. 날짜 줄을 끌면 옮겨지고 가장자리를 끌면 크기가 바뀐다.
- 위젯 날짜 줄의 달 단추로 위젯만 밝거나 어둡게 할 수 있다. 처음에는 메모 창과 같다.
- 달 단추 왼쪽의 막대로 위젯의 투명도를 바꾼다(0~80%). 메뉴의 막대와 같은 값이다. 위젯이 아주 좁으면 메뉴에만 있다.
- 구글 캘린더 연결은 기본 브라우저에서 이어진다. 구글이 앱 안에 띄운 화면에서 로그인하는 것을 막기 때문이다.
- 메모 앱의 로그인 화면, 초대 화면, 계정 창에서 받은 파일은 끝에 주소와 초대가 붙어 있어, 켜면 주소를 묻지 않고 초대가 바로 열린다 (`StartNote.cs`).
- 지우기: Windows 설정의 설치된 앱에서. 서버의 노트는 그대로다.

파일은 `%LOCALAPPDATA%\Programs\CloudMemo`(프로그램)와 `%LOCALAPPDATA%\CloudMemo`(주소, 창 자리, 로그인)에 있다.

## 만들기와 시험

.NET Framework 4.8 과 WebView2 런타임을 쓴다. 둘 다 Windows 11 에 들어 있다. .NET SDK 8 이 있으면 리눅스에서도 빌드된다.
저장소가 공개라 메모 앱 주소는 빌드할 때 넣는다. 넣지 않으면 처음 켤 때 묻는다.
버전 번호는 빌드한 시각으로 저절로 올라간다.

```
dotnet build desktop -c Release -o out/build -p:DefaultAddress=https://memo.example.org
powershell -File desktop\test\smoke.ps1 -Exe out\build\CloudMemo.exe -Older <옛 버전.exe> -Newer <새 버전.exe> `
  -Auto <스스로 받을 더 새 버전.exe> -Signature <그 서명> -Out out\smoke
```

시험은 설치부터 지우기까지 실제로 하므로 쓰던 PC 에서는 돌리지 않는다. GitHub Actions 의 "Desktop app" 은 서버에 올리기 전에 돈다 ([`docs/RELEASE.md`](../docs/RELEASE.md)).

## 화면과 주고받는 것

- 앱 → 화면: `window.cloudMemoHost.open("?note=<id>")`, `.save()`, `.busy()` (`web/src/components/memo/useAppLinks.ts`). 없으면 주소로 연다.
- 화면 → 앱: `theme:dark` / `theme:light` 를 `chrome.webview.postMessage` 로 보내면 제목 줄과 창 바탕을 맞춘다. 메모 창과 위젯의 밝기는 따로 기억한다 (`web/src/lib/theme.ts`).
- 화면 ↔ 앱: 위젯의 투명도. 화면이 `transparency?` 로 물으면 앱이 `transparency:30` 으로 답하고, 화면은 끄는 동안 `transparency:30`, 놓을 때 `transparency:30:save` 를 보낸다 (`TransparencySlider.tsx`, `WidgetForm.cs`).
- 화면 ↔ 앱: 위젯 켜고 끄기. 메모 화면이 `widget?` 로 물으면 앱이 `widget:on` / `widget:off` 로 답하고, 계정 창은 같은 말을 보내 켜고 끈다. 앱 메뉴에서 바꿔도 화면에 알린다 (`WidgetToggle.tsx`, `App.cs`).
- 화면 → 앱: `reminders:` 로 시작하는 글로 알릴 할 일의 목록을 통째로 보낸다 (`web/src/lib/reminderMessage.ts` → `Reminders.cs`).
- 화면 → 앱: 새 창으로 여는 메모 앱 주소는 메모 창이 받는다.
- 위젯은 15초마다 변경 번호 한 줄만 묻고, 바뀌었을 때만 한 번의 요청으로 한 달을 읽는다. 구글 일정도 한 달을 한 번에, 5분마다 읽는다.
