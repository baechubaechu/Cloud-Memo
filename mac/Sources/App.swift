import AppKit
import ServiceManagement

/// 메모 창과 위젯을 함께 띄운다. 둘은 로그인을 같이 쓴다. 메모 창을 닫아도 앱은 남아 위젯과 알림을 맡는다.
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    private let settings = Settings()
    private var main: MainWindow?
    private var widget: WidgetWindow?
    private var welcome: NSWindow?
    private var addressField: NSTextField?
    private var reminders: Reminders?
    private var tray: NSStatusItem?
    private let menu = NSMenu()
    private lazy var updater = Updater(settings: settings)
    private var update: URL?
    private var updating = false
    private var nextCheck = Date().addingTimeInterval(20)
    private var links: [URL] = []
    private var started = false
    private var quitting = false

    // MARK: 켜고 끄기

    func applicationWillFinishLaunching(_ notification: Notification) { buildMainMenu() }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard started else { return links += urls } // 켜지는 중에는 didFinishLaunching 보다 먼저 온다
        urls.forEach(settings.apply)
        begin()
        showMain(settings.takeInvite() ?? "/memo")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let arguments = CommandLine.arguments
        if !arguments.contains("--stay"), Installer.moveIfNeeded(links: links) { return exit(0) }
        let atLogin = NSAppleEventManager.shared().currentAppleEvent?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?
            .enumCodeValue == OSType(keyAELaunchedAsLogInItem)
        started = true
        links.forEach(settings.apply)
        begin()
        if settings.address == nil { showWelcome() }
        else if let invite = settings.takeInvite() { showMain(invite) }
        else if !(atLogin || arguments.contains("--background")) || !settings.showWidget { showMain("/memo") }
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.checkUpdate(asked: false) }
        #if TESTING
        TestHook.start { [weak self] in $0 == "widget" ? self?.widget?.view : self?.main?.view }
        #endif
    }

    /// 메모 앱 주소를 알게 되면 시작한다.
    private func begin() {
        guard settings.address != nil, reminders == nil else { return }
        welcome?.close()
        welcome = nil
        reminders = Reminders(settings: settings) { [weak self] in self?.showMain($0) }
        buildTray()
        if settings.showWidget { showWidget() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if settings.address == nil { showWelcome() } else { showMain("/memo") }
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let main, !quitting else { return .terminateNow }
        quitting = true
        main.orderOut(nil)
        widget?.orderOut(nil)
        main.view.ask("save()")
        // 방금 쓴 글이 서버에 닿을 시간을 준다.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { sender.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    // MARK: 창

    private func showMain(_ path: String) {
        if quitting || settings.address == nil { return }
        if let main { if path != "/memo" { main.open(path) } } else {
            let window = MainWindow(settings: settings, path: path)
            window.delegate = self
            window.view.onLink = { [weak self] in self?.showMain($0) }
            window.view.onMessage = { [weak self] in self?.receive($0, fromWidget: false) }
            main = window
        }
        if main?.isMiniaturized == true { main?.deminiaturize(nil) }
        main?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === main else { return true }
        main?.view.ask("save()")
        main?.orderOut(nil)
        return false
    }

    private func showWidget() {
        let window = WidgetWindow(settings: settings, menu: menu)
        window.view.onLink = { [weak self] in self?.showMain($0) }
        window.view.onMessage = { [weak self] in self?.receive($0, fromWidget: true) }
        widget = window
        window.orderFrontRegardless()
    }

    private func setWidget(_ on: Bool) {
        settings.showWidget = on
        main?.view.tell(on ? "widget:on" : "widget:off")
        if on, widget == nil { showWidget() }
        if !on {
            widget?.close()
            widget = nil
        }
    }

    private func receive(_ message: String, fromWidget: Bool) {
        if message.hasPrefix("reminders:") { reminders?.receive(message) }
        if fromWidget, message.hasPrefix("transparency") { widget?.receiveTransparency(message) }
        if fromWidget { return }
        // 계정 창의 위젯 칸 (web 의 WidgetToggle.tsx).
        switch message {
        case "widget?": main?.view.tell(settings.showWidget ? "widget:on" : "widget:off")
        case "widget:on": setWidget(true)
        case "widget:off": setWidget(false)
        default: break
        }
    }

    /// 아직 어느 메모 앱인지 모를 때. 받은 곳의 브라우저 화면에 이어 주는 단추가 있다.
    private func showWelcome() {
        if welcome == nil {
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 250), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.title = "Cloud Memo"
            window.isReleasedWhenClosed = false
            let heading = NSTextField(labelWithString: "거의 다 됐습니다")
            heading.font = .systemFont(ofSize: 20, weight: .semibold)
            let text = NSTextField(wrappingLabelWithString: "앱을 받은 브라우저 화면으로 돌아가 \"앱에서 이어 하기\"를 눌러 주세요.\n\n그 화면을 닫았으면 메모 앱 주소를 적어도 됩니다.")
            let field = NSTextField()
            field.placeholderString = "https://"
            field.target = self
            field.action = #selector(useAddress)
            addressField = field
            let button = NSButton(title: "이 주소로 시작", target: self, action: #selector(useAddress))
            let stack = NSStackView(views: [heading, text, field, button])
            stack.orientation = .vertical
            stack.alignment = .leading
            stack.spacing = 14
            stack.edgeInsets = NSEdgeInsets(top: 24, left: 28, bottom: 24, right: 28)
            field.widthAnchor.constraint(equalToConstant: 404).isActive = true
            text.widthAnchor.constraint(equalToConstant: 404).isActive = true
            window.contentView = stack
            window.center()
            welcome = window
        }
        welcome?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func useAddress() {
        guard let address = Settings.parseAddress(addressField?.stringValue ?? "") else { return NSSound.beep() }
        settings.address = address
        begin()
        showMain("/memo")
    }

    // MARK: 새 버전

    /// 받아 두었다가 쓰지 않을 때 바꾼다: 메모 창이 닫혔거나 내려가 있거나, 10분 동안 컴퓨터를 쓰지 않았을 때.
    /// 메뉴에서 직접 고르면(asked) 바로 바꾼다.
    private func checkUpdate(asked: Bool) {
        if updating || quitting || reminders == nil { return }
        updating = true
        Task { @MainActor in
            defer { updating = false }
            do {
                if asked || (update == nil && Date() >= nextCheck) {
                    nextCheck = Date().addingTimeInterval(3600)
                    update = try await updater.download()
                    if asked, update == nil { say("최신 버전입니다 (\(Installer.version)).") }
                }
                guard let update else { return }
                let version = Installer.versionOf(Bundle(url: update))
                if !asked, version == settings.updateTried || !isAway { return }
                if let main {
                    main.view.ask("save()")
                    try await Task.sleep(nanoseconds: 1_500_000_000)
                    let busy = await withCheckedContinuation { answer in main.view.ask("busy?.()") { answer.resume(returning: $0) } }
                    if busy {
                        if asked { say("녹음 중이거나 저장하지 못한 글이 있어 나중에 업데이트합니다.") }
                        return
                    }
                    if !asked, !isAway { return } // 그 사이에 돌아왔다
                }
                settings.updateTried = version
                let target = Bundle.main.bundleURL
                try Installer.put(update, at: target)
                Installer.start(target, arguments: main?.isVisible == true ? [] : ["--background"])
                exit(0)
            } catch {
                // 연결이 없거나 파일을 못 쓰는 것. 앱은 그대로 쓰고 다음에 다시 본다.
                if asked { say("업데이트하지 못했습니다. \(error.localizedDescription)") }
            }
        }
    }

    private var isAway: Bool {
        main?.isVisible != true || main?.isMiniaturized == true
            || CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!) > 600
    }

    private func say(_ text: String) {
        let alert = NSAlert()
        alert.messageText = text
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    // MARK: 메뉴

    private func item(_ title: String, _ action: Selector?, _ key: String = "", target: AnyObject? = nil, _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target
        item.keyEquivalentModifierMask = modifiers
        return item
    }

    private func buildTray() {
        tray = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        tray?.button?.image = NSImage(systemSymbolName: "note.text", accessibilityDescription: "Cloud Memo")
        menu.delegate = self
        tray?.menu = menu
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        func add(_ title: String, _ action: Selector, on: Bool? = nil, enabled: Bool = true) {
            let row = item(title, enabled ? action : nil, target: self)
            row.state = on == true ? .on : .off
            menu.addItem(row)
        }
        add("Cloud Memo 열기", #selector(openMemo))
        add("오늘 노트 열기", #selector(openToday))
        menu.addItem(.separator())
        add("바탕화면 위젯", #selector(toggleWidget), on: settings.showWidget)
        add("위젯을 다른 창 위에 두기", #selector(toggleOnTop), on: settings.alwaysOnTop, enabled: settings.showWidget)
        add("위젯을 처음 자리로 옮기기", #selector(resetWidget), enabled: settings.showWidget)
        if settings.showWidget {
            let slider = NSSlider(value: Double(settings.transparency), minValue: 0, maxValue: Double(Settings.maxTransparency), target: self, action: #selector(slide))
            slider.frame = NSRect(x: 110, y: 2, width: 120, height: 20)
            slider.setAccessibilityLabel("위젯 투명도")
            let label = NSTextField(labelWithString: "위젯 투명도")
            label.font = .menuFont(ofSize: 0)
            label.frame = NSRect(x: 24, y: 3, width: 84, height: 18)
            let row = NSView(frame: NSRect(x: 0, y: 0, width: 244, height: 24))
            row.addSubview(label)
            row.addSubview(slider)
            let holder = NSMenuItem()
            holder.view = row
            menu.addItem(holder)
        }
        menu.addItem(.separator())
        add("로그인할 때 켜기", #selector(toggleLogin), on: SMAppService.mainApp.status == .enabled)
        add("새로고침", #selector(reloadPages))
        add("메모 앱 주소 바꾸기…", #selector(changeAddress))
        add("업데이트 확인", #selector(askUpdate))
        menu.addItem(item("끝내기", #selector(NSApplication.terminate(_:))))
    }

    @objc private func openMemo() { showMain("/memo") }
    @objc private func openToday() { showMain("/memo?today=1") }
    @objc private func toggleWidget() { setWidget(!settings.showWidget) }
    @objc private func toggleOnTop() {
        settings.alwaysOnTop.toggle()
        widget?.setAlwaysOnTop(settings.alwaysOnTop)
        widget?.orderFrontRegardless()
    }
    @objc private func resetWidget() { widget?.resetPlace() }
    @objc private func slide(_ slider: NSSlider) {
        settings.transparency = slider.integerValue
        widget?.setTransparency(slider.integerValue)
    }
    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() } else { try SMAppService.mainApp.register() }
        } catch { say("바꾸지 못했습니다. 시스템 설정 > 일반 > 로그인 항목에서 Cloud Memo를 더할 수 있습니다.") }
    }
    @objc private func askUpdate() { checkUpdate(asked: true) }
    @objc private func reloadPages() {
        widget?.view.reload()
        main?.view.ask("save()")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.main?.view.reload() }
    }
    @objc private func changeAddress() {
        let alert = NSAlert()
        alert.messageText = "메모 앱 주소"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = settings.address?.absoluteString ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "바꾸기")
        alert.addButton(withTitle: "취소")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        guard let address = Settings.parseAddress(field.stringValue) else { return say("https:// 로 시작하는 주소를 적어 주세요.") }
        settings.address = address
        widget?.view.load("/widget")
        main?.view.load("/memo")
    }

    /// 맥에서는 복사, 붙여넣기 같은 키도 메뉴에 있어야 눌린다. 화면이 쓰는 키는 화면이 먼저 받는다.
    private func buildMainMenu() {
        let bar = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem()
            holder.submenu = NSMenu(title: title)
            items.forEach(holder.submenu!.addItem)
            bar.addItem(holder)
        }
        add("Cloud Memo", [
            item("Cloud Memo에 관하여", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
            item("업데이트 확인", #selector(askUpdate), target: self), .separator(),
            item("Cloud Memo 가리기", #selector(NSApplication.hide(_:)), "h"),
            item("기타 가리기", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]), .separator(),
            item("Cloud Memo 끝내기", #selector(NSApplication.terminate(_:)), "q"),
        ])
        add("편집", [
            item("실행 취소", Selector(("undo:")), "z"), item("다시 실행", Selector(("redo:")), "z", [.command, .shift]), .separator(),
            item("오려두기", #selector(NSText.cut(_:)), "x"), item("복사", #selector(NSText.copy(_:)), "c"),
            item("붙여넣기", #selector(NSText.paste(_:)), "v"), item("전체 선택", #selector(NSText.selectAll(_:)), "a"),
        ])
        add("보기", [
            item("새로고침", #selector(reloadPages), "r", target: self),
            item("전체 화면", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        add("윈도우", [
            item("메모 창", #selector(openMemo), "0", target: self),
            item("최소화", #selector(NSWindow.performMiniaturize(_:)), "m"), item("닫기", #selector(NSWindow.performClose(_:)), "w"),
        ])
        NSApp.mainMenu = bar
        NSApp.windowsMenu = bar.items.last?.submenu
    }
}
