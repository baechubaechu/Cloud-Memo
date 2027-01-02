import AppKit

/// 메모 창.
final class MainWindow: NSWindow {
    let view: MemoView

    init(settings: Settings, path: String) {
        view = MemoView(settings: settings, path: path, isWidget: false)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                   styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        title = "Cloud Memo"
        isReleasedWhenClosed = false
        tabbingMode = .disallowed
        minSize = NSSize(width: 480, height: 400)
        titlebarAppearsTransparent = true
        contentView = view
        initialFirstResponder = view.web
        view.onTheme = { [weak self] in self?.showTheme($0) }
        showTheme(settings.dark)
        center()
        setFrameAutosaveName("main")
    }

    /// 창 전체의 밝기를 정하면 화면의 "기기 설정대로"가 이 창을 따라가 버린다. 제목 줄만 맞춘다.
    private func showTheme(_ dark: Bool) {
        backgroundColor = MemoView.paper(dark)
        standardWindowButton(.closeButton)?.superview?.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    }

    /// 메모 앱 주소를 연다. 화면이 떠 있으면 새로 열지 않고 그 안에서 옮긴다.
    func open(_ path: String) {
        let view = self.view
        if path.hasPrefix("/login?") {
            // 초대는 화면을 통째로 바꾼다. 쓰던 글이 서버에 닿을 시간을 준다.
            view.ask("save()") { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { view.load(path) } }
            return
        }
        let search = path.firstIndex(of: "?").map { String(path[$0...]) } ?? ""
        view.ask("open(search)", ["search": search]) { opened in if !opened { view.load(path) } }
    }
}

/// 바탕화면 위젯. 메모 앱의 /widget 화면을 테두리 없는 창에 띄운다. 바탕화면의 아이콘 바로 위, 다른 모든 창 아래에 있고
/// 바탕화면 보기에서도 남는다. 눌러도 앱이 앞으로 나오지 않는다.
final class WidgetWindow: NSPanel {
    let view: MemoView
    private let settings: Settings

    init(settings: Settings, menu: NSMenu) {
        self.settings = settings
        view = MemoView(settings: settings, path: "/widget", isWidget: true)
        super.init(contentRect: WidgetWindow.place(), styleMask: [.titled, .fullSizeContentView, .resizable, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        title = "Cloud Memo 위젯"
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { standardWindowButton(button)?.isHidden = true }
        isReleasedWhenClosed = false
        isFloatingPanel = false
        hidesOnDeactivate = false
        isMovableByWindowBackground = false
        minSize = NSSize(width: 260, height: 360)
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenNone]
        contentView = view
        view.web.appMenu = menu
        view.onTheme = { [weak self] in self?.backgroundColor = MemoView.paper($0) }
        backgroundColor = MemoView.paper(settings.widgetDark)
        setAlwaysOnTop(settings.alwaysOnTop)
        alphaValue = WidgetWindow.alpha(settings.transparency)
        setFrameAutosaveName("widget")
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    private static func alpha(_ percent: Int) -> CGFloat { 1 - CGFloat(percent) / 100 }

    private static func place() -> NSRect {
        let area = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let size = NSSize(width: 320, height: min(600, area.height - 48))
        return NSRect(x: area.maxX - size.width - 24, y: area.maxY - size.height - 24, width: size.width, height: size.height)
    }

    func resetPlace() { setFrame(WidgetWindow.place(), display: true) }

    func setAlwaysOnTop(_ on: Bool) {
        level = on ? .floating : NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
    }

    /// 글자까지 창 전체가 함께 비친다.
    func setTransparency(_ percent: Int) {
        alphaValue = WidgetWindow.alpha(percent)
        view.tell("transparency:\(percent)")
    }

    /// 화면의 막대: "transparency?" 는 묻는 것, "transparency:30" 은 끄는 중, "transparency:30:save" 는 놓은 것.
    /// 끄는 중에는 화면에 되돌려 말하지 않는다. 늦게 닿은 옛 값이 막대를 되돌려 놓는다.
    func receiveTransparency(_ message: String) {
        if message == "transparency?" { return view.tell("transparency:\(settings.transparency)") }
        let parts = message.split(separator: ":")
        guard parts.count > 1, let value = Int(parts[1]) else { return }
        let percent = min(max(value, 0), Settings.maxTransparency)
        alphaValue = WidgetWindow.alpha(percent)
        if parts.count == 3, parts[2] == "save" { settings.transparency = percent }
    }
}
