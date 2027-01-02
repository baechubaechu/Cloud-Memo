import AppKit

// Cloud Memo 맥 앱. 메모 창, 바탕화면 위젯, 할 일 알림. 화면은 서버의 메모 앱(/memo, /widget)이다 (mac/README.md).
let delegate = App()
NSApplication.shared.delegate = delegate
NSApplication.shared.run()
