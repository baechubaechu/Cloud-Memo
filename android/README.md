# 안드로이드 앱

서버의 메모 앱(`/memo`)을 보여 주는 창 하나짜리 앱. 노트 기능과 오프라인 동작은 모두 그 화면에 있다([docs/SYNC.md](../docs/SYNC.md)).
그래서 메모 기능은 서버를 갱신하면 같이 바뀌고, 이 앱은 아래 목록의 일을 고칠 때만 새로 설치한다.

크롬에서 "홈 화면에 추가"한 것과 다른 점:

- 노트 사본과 로그인이 크롬이 아니라 이 앱의 저장소에 있다. 크롬의 인터넷 사용 기록을 지워도 남는다.
- 주소 표시줄이 없고, 다른 앱처럼 따로 뜬다.
- 앱 아이콘을 길게 누르면 「오늘 노트」가 나온다.

## 설치와 사용

`CloudMemo.apk` 를 폰에서 열어 설치한다. 스토어에 올린 앱이 아니라서 처음에 "출처를 알 수 없는 앱" 설치를 허용해야 한다.
새 버전도 같은 방법으로 덮어 설치하면 되고 로그인과 노트 사본은 남는다. 앱을 지우면 **아직 서버로 보내지 못한 변경도 같이 지워진다.**

- 처음 켜면 비밀번호를 묻는다. **"이 기기에 노트 보관"을 켜야** 연결이 없을 때도 열리고 쓸 수 있다.
- 한 번 연결된 상태로 열어 두면 노트와 최근 첨부를 기기에 받는다. 그 뒤에는 비행기 모드에서도 열린다.
- 다른 앱으로 넘어가면 쓰던 글을 바로 저장한다.
- 첨부 파일을 누르면 폰의 「내려받기(Download)」 폴더에 저장한다.
- 메모 앱이 아닌 링크와 구글 캘린더 연결은 폰의 브라우저에서 열린다. 구글이 앱 안의 화면에서 로그인하는 것을 막기 때문이다.
- 음성 녹음을 처음 쓸 때 마이크 허락을 묻는다.
- 열지 못했을 때 나오는 화면에서 다시 열거나 주소를 바꿀 수 있다.

Android 10 이상에서 동작한다.

## 만들기

JDK 17 과 Android SDK(플랫폼 35)가 있으면 된다. 저장소가 공개라 **메모 앱 주소와 서명 키는 저장소에 두지 않고** 빌드할 때 넣는다.
주소를 넣지 않으면 처음 켤 때 묻는다. 버전 번호는 빌드한 시각으로 저절로 올라간다.

```
cd android
./gradlew assembleRelease -PdefaultAddress=https://memo.example.org \
  -Pkeystore=/path/cloudmemo.jks -PkeystorePassword=... -PkeyAlias=cloudmemo
```

결과는 `app/build/outputs/apk/release/app-release.apk`. **늘 같은 키로 서명해야** 덮어 설치할 수 있다. 키가 바뀌면 폰에서 앱을
지우고 다시 깔아야 한다. 키는 한 번만 만든다:

```
keytool -genkeypair -keystore cloudmemo.jks -alias cloudmemo -keyalg RSA -keysize 2048 -validity 10000
```

## 시험

`test/smoke.cjs` 가 가상 폰에 앱을 깔고 실제로 써 본다: 로그인, 파일 내려받기, 바깥 링크, **서버를 끈 채로 앱을 껐다 켜서**
노트 목록과 안 열어 본 노트의 사진 보기, 새 노트 쓰기, 다시 연결하면 서버에 올라가는지. GitHub Actions 의 "Android app" 이
`android/` 가 바뀔 때마다 돌린다. 시험 빌드(`assembleDebug`)만 http 주소와 화면 조작 통로를 연다.

자동으로 보지 못하는 것: 파일 고르는 화면, 마이크 허락, 화면 키보드와 한글 입력, 실제 폰의 비행기 모드. 실제 폰에서 확인한다
([docs/BROWSER_CHECKLIST.md](../docs/BROWSER_CHECKLIST.md)).

## 화면과 주고받는 것

- 앱 → 화면: `window.cloudMemoHost.open("?today=1")`, `.save()` (`web/src/components/memo/useAppLinks.ts`). Windows 앱과 같다.
- 화면 → 앱: `window.cloudMemoAndroid.saveBegin/saveChunk/saveEnd` 로 내려받을 파일을 조각으로 넘긴다 (`web/src/lib/saveFile.ts`).
  앱 안의 화면은 blob 주소를 내려받지 못한다. 메모 앱 주소가 떠 있을 때만 받는다.
- 화면 → 앱: `window.cloudMemoAndroid.setTheme("dark" | "light")` 로 상태 표시줄과 창 바탕을 맞춘다 (`web/src/lib/theme.ts`).
- 화면이 여는 메모 앱 밖의 주소는 브라우저로 넘긴다.

## 아직 없는 것

홈 화면 위젯, 다른 앱에서 "공유"로 노트에 보내기, 사진을 바로 찍어 붙이기(찍어 둔 사진을 고르는 것은 된다), 자동 업데이트.
