# 앱 업데이트

Windows 앱, 맥 앱, 안드로이드 앱은 스스로 새 버전으로 바뀐다. 메모 화면은 원래 서버에서 오므로, 이 문서는 창·위젯 같은
**앱 프로그램 자체**가 바뀔 때의 이야기다. 서버를 배포하면 새 앱도 같이 올라가고, 깔린 앱이 받아 간다.

## 어떻게 되나

앱 파일은 저장소의 `web/public/apps` 에 있고, 서버가 화면과 함께 `/apps/` 로 준다. 주소나 비밀은 들어 있지 않다.

| 파일 | 내용 |
|------|------|
| `windows.txt`, `mac.txt`, `android.txt` | 새 버전 번호, 확인용 서명 또는 해시, 어떤 소스로 만들었는지 |
| `CloudMemo.exe`, `CloudMemo-mac.zip`, `CloudMemo.apk` | 앱. 메모 앱 주소는 넣지 않는다 (깔린 앱이 이미 안다) |

**Windows** (`desktop/Updater.cs`): 켠 직후와 한 시간마다 본다. 새 버전은 받아 두었다가 메모 창이 닫혔거나 내려가 있을 때, 또는
컴퓨터를 10분 동안 쓰지 않았을 때 바꾸고 같은 모습으로 다시 켠다. 녹음 중이거나 저장되지 않은 글이 있으면 미룬다.
알림 영역 메뉴의 「업데이트 확인」은 바로 바꾼다. 설치에 실패한 버전은 스스로 다시 해 보지 않는다 (메뉴로는 된다).

**맥** (`mac/Sources/Installer.swift` 의 `Updater`): Windows 앱과 같은 때에 보고 같은 때에 바꾼다. 받은 zip 의 서명을 확인하고,
풀어서 응용 프로그램 폴더의 앱을 통째로 바꿔 끼운 뒤 다시 켠다.

**안드로이드** (`android/.../Updater.java`): 앱을 열 때 한 시간에 한 번 본다. 처음 한 번은 "출처를 알 수 없는 앱 설치"를 Cloud Memo 에
허용해야 한다(앱이 안내한다). 그 뒤 Android 12 이상에서는 다른 앱으로 넘어간 사이에 묻지 않고 바꾼다. Android 10·11 이거나 폰이
확인을 원하면 앱을 열었을 때 창으로 묻는다. "나중에"를 누르면 하루 뒤에 다시 묻는다.

## 앱을 고쳤을 때

`desktop/` 이나 `android/` 를 고쳤으면 앱 파일을 다시 만들어 **같이 커밋한다**. 잊으면 CI 의 "apps" 가 실패한다.

```bash
scripts/build-apps.sh --keys <서명 키가 있는 폴더>
git add web/public/apps
```

한쪽만 고쳤으면 `--only windows` 나 `--only android` 를 붙인다. 고치지 않은 앱까지 업데이트되지 않는다.

**`mac/` 을 고쳤으면** 맥에서만 만들 수 있어 한 단계가 더 있다. 그 브랜치에서 "Mac app" 워크플로를 `publish=true` 로 돌리면, 시험을
통과한 뒤 앱 파일을 만들어 그 브랜치에 커밋한다. 받아 와서 서명한다 (서명 열쇠는 GitHub 에 두지 않는다).

```bash
gh api -X POST repos/OWNER/NAME/actions/workflows/mac.yml/dispatches -f ref=<브랜치> -f 'inputs[publish]=true'
git pull                                         # 워크플로가 커밋한 CloudMemo-mac.zip 과 mac.txt
scripts/build-apps.sh --keys <서명 키가 있는 폴더> --only mac
git add web/public/apps
```

처음 설치할 파일이 필요하면 `--address https://memo.example.org --out <폴더>` 를 붙인다. 주소가 든 파일은 저장소에 넣지 않는다.

맥 앱에는 빌드할 때 넣는 주소가 없다. `--address` 를 붙이면 주소 쪽지를 넣은 `Cloud Memo.zip` 이 `--out` 에 나온다.

로고는 `scripts/make_icons.cjs` 한 곳에서 그린다. 고친 뒤 돌리면 웹, Windows, 맥, 안드로이드 아이콘이 함께 바뀐다.

## 서명

- 안드로이드: 폰이 같은 키로 서명한 파일만 덮어 설치한다.
- Windows 와 맥: 앱에 든 공개 열쇠(`desktop/CloudMemo.csproj` 의 `UpdateKey`, 맥 앱도 빌드할 때 이것을 넣는다)로 서명을 확인한 파일만 켠다. 서버나 저장소가 남의 손에
  들어가도 비밀 열쇠가 없으면 PC 에서 다른 프로그램을 켤 수 없다. 옛 버전으로 되돌리는 것도 받지 않는다.
- 비밀 열쇠는 둘 다 저장소에 없다. 잃어버리면 앱을 직접 한 번 다시 설치해야 한다.
- 이 서명은 새 버전이 우리 것인지 앱이 확인하는 것이고, 맥이나 Windows 가 처음 열 때 보이는 경고와는 상관없다. 그 경고를 없애려면
  Apple 이나 Microsoft 에 돈을 내고 받는 서명이 따로 필요하다 (`mac/README.md`, `desktop/README.md`).

문제가 있는 앱을 올렸다면 되돌리지 말고, 고친 더 높은 버전을 올린다.
