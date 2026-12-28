# 바탕화면 위젯 (Windows)

오늘 일정, 오늘 노트의 할 일, 작은 달력을 바탕화면에 띄운다. 내용은 메모 앱의 `/widget` 화면
(`web/src/components/widget/`)이 그리고, 이 폴더의 프로그램은 그 화면을 담는 창이다. 그래서 화면은 서버를
갱신하면 같이 바뀌고, 프로그램은 창 동작을 고칠 때만 다시 받으면 된다.

## 쓰는 법

1. 폴더째 옮기지 않을 자리에 두고 `CloudMemoWidget.exe` 를 켠다. 서명하지 않은 프로그램이라 처음에
   "Windows의 PC 보호" 창이 뜰 수 있다 → 추가 정보 → 실행.
2. 메모 앱 주소를 넣고(옆에 `address.txt` 가 있으면 묻지 않는다) 비밀번호로 로그인한다.

- 맨 위 날짜 줄을 끌면 옮겨지고, 가장자리를 끌면 크기가 바뀐다. 자리는 기억한다.
- 다른 창 아래에 있고, 바탕화면 보기(Win+D)에서는 남는다. 늘 위에 두려면 알림 영역 아이콘 메뉴에서 켠다.
- 처음 켤 때 "Windows 시작할 때 켜기"가 켜진다. 같은 메뉴에서 끈다.
- 노트는 기본 브라우저에서 열린다 (`/memo?note=<id>`, `/memo?today=1`).
- 지우기: 메뉴에서 시작 설정을 끄고 끝낸 뒤, 이 폴더와 `%LOCALAPPDATA%\CloudMemoWidget`(주소, 자리, 로그인)을 지운다.

## 만들기와 시험

.NET Framework 4.8 과 WebView2 런타임을 쓴다. 둘 다 Windows 11 에 들어 있다. .NET SDK 8 이 있으면 리눅스에서도 빌드된다.

```
dotnet build desktop-widget -c Release -o out/CloudMemoWidget
powershell -File desktop-widget\test\smoke.ps1 -Exe out\CloudMemoWidget\CloudMemoWidget.exe -Out out\smoke
```

시험은 마우스를 움직이고 창을 모두 내리므로 쓰던 PC 에서는 돌리지 않는 편이 낫다. GitHub Actions 의 "Desktop widget" 이
이 폴더가 바뀔 때마다 실제 Windows 바탕화면에서 돌린다.

## 서버 부담

15초마다 변경 번호 한 줄만 묻고, 바뀌었을 때만 `GET /api/calendar/days` 한 번으로 한 달을 읽는다. 구글 일정은 5분마다.
연결이 안 되면 최대 2분까지 간격을 늘린다.
