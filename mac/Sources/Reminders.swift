import AppKit
import UserNotifications

/// 시각을 적은 할 일(docs/TODOS.md)을 제시간에 알린다. 목록은 떠 있는 화면이 준다 (web 의 useReminders.ts).
/// 메모 창과 위젯이 같은 것을 주므로 알린 것을 기억해 한 번만 알리고, 앱을 다시 켜도 되풀이하지 않는다.
/// Windows 앱의 Reminders.cs 와 같은 규칙이다.
final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    private struct Item {
        let at: Date
        let note: String
        let label: String
        let key: String
    }

    /// 방금 지난 것까지는 알린다. 적은 직후이거나 목록이 조금 늦게 온 것.
    private static let late: TimeInterval = 120
    /// 앱을 켰을 때, 꺼져 있던 동안 지난 것을 알리는 범위.
    private static let missed: TimeInterval = 12 * 3600

    private let settings: Settings
    private let open: (String) -> Void
    private var waiting: [Item] = []
    private var done: Set<String>
    private var received = false
    private var asked = false
    /// 맥이 이 앱의 알림을 받아 주지 않는다. 그때는 앱이 직접 쪽지를 띄운다.
    private var unavailable = false
    private var timer: Timer?
    private var note: NotePanel?

    init(settings: Settings, open: @escaping (String) -> Void) {
        self.settings = settings
        self.open = open
        done = Set(settings.reminded)
        super.init()
        UNUserNotificationCenter.current().delegate = self
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.tick() }
    }

    /// 화면이 준 새 목록. 끝내거나 지운 할 일은 여기서 빠진다.
    func receive(_ message: String) {
        let before = Set(waiting.map(\.key))
        let oldest = Date().addingTimeInterval(received ? -Reminders.late : -Reminders.missed)
        received = true
        var seen = Set<String>()
        // 컴퓨터가 잠든 사이에 지난 것은 앞의 목록에 있었으므로 오래됐어도 남긴다.
        waiting = message.split(separator: "\n").dropFirst().compactMap(Reminders.read).filter {
            !done.contains($0.key) && ($0.at > oldest || before.contains($0.key)) && seen.insert($0.key).inserted
        }
        if !waiting.isEmpty { ask() }
        tick()
    }

    /// 알림을 허용할지는 맥이 처음 한 번 묻는다. 알릴 할 일이 생겼을 때 묻는다.
    private func ask() {
        if asked { return }
        asked = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
            // 사용자가 거절한 것은 오류가 아니다. 오류는 맥이 이 앱의 알림을 받아 주지 않는 것.
            DispatchQueue.main.async { self.unavailable = error != nil }
            #if TESTING
            TestHook.log("notifications\tgranted=\(granted)\t\(error.map { "\($0)" } ?? "no error")")
            #endif
        }
    }

    private static func read(_ line: Substring) -> Item? {
        let parts = line.split(separator: "\t", omittingEmptySubsequences: false)
        guard parts.count == 3, let at = Int64(parts[0]), at >= 0, at <= 253_402_300_799_999,
              let note = UUID(uuidString: String(parts[1])) else { return nil }
        let label = parts[2].trimmingCharacters(in: .whitespaces)
        if label.isEmpty { return nil }
        return Item(at: Date(timeIntervalSince1970: Double(at) / 1000), note: note.uuidString.lowercased(), label: label,
                    key: "\(at / 1000):\(String(hash(label), radix: 16))")
    }

    /// 다시 켜도 같은 값. 설정에 할 일의 글을 남기지 않으려고 쓴다.
    private static func hash(_ text: String) -> UInt32 { text.utf16.reduce(2_166_136_261) { ($0 ^ UInt32($1)) &* 16_777_619 } }

    private func tick() {
        let now = Date()
        let due = waiting.filter { $0.at <= now }.sorted { $0.at < $1.at }
        guard let first = due.first else { return }
        waiting.removeAll { $0.at <= now }
        let old = Int64(now.timeIntervalSince1970) - 3 * 86400
        done = done.union(due.map(\.key)).filter { (Int64($0.split(separator: ":").first ?? "") ?? 0) >= old }
        settings.reminded = Array(done)

        let late = due.allSatisfy { $0.at < now.addingTimeInterval(-Reminders.late) }
        let title = due.count == 1 ? "\(Reminders.clock(first.at)) \(late ? "지난 할 일" : "할 일")" : "\(late ? "지난 할 일" : "할 일") \(due.count)개"
        let text = due.count == 1 ? first.label
            : due.prefix(4).map { "\(Reminders.clock($0.at))  \(Reminders.short($0.label, 40))" }.joined(separator: "\n")
        show(title, Reminders.short(text, 240), "/memo?note=\(first.note)")
    }

    /// 맥의 알림으로 보인다. 알림을 아직 허용하지 않았으면(묻는 창을 그냥 넘긴 것) 앱이 직접 쪽지를 띄우고,
    /// 사용자가 알림을 끈 것이면 띄우지 않는다.
    func show(_ title: String, _ text: String, _ link: String) {
        #if TESTING
        TestHook.log("reminder\t\(title)\t\(text.replacingOccurrences(of: "\n", with: " | "))\t\(link)")
        #endif
        UNUserNotificationCenter.current().getNotificationSettings { state in
            DispatchQueue.main.async {
                #if TESTING
                TestHook.log("shown\tstatus=\(state.authorizationStatus.rawValue)\tunavailable=\(self.unavailable)")
                #endif
                switch state.authorizationStatus {
                case .authorized, .provisional:
                    let content = UNMutableNotificationContent()
                    content.title = title
                    content.body = text
                    content.sound = .default
                    content.userInfo = ["link": link]
                    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
                        if error != nil { DispatchQueue.main.async { self.showOwn(title, text, link) } }
                    }
                case .denied where !self.unavailable: break
                default: self.showOwn(title, text, link)
                }
            }
        }
    }

    private func showOwn(_ title: String, _ text: String, _ link: String) {
        note?.close()
        note = NotePanel(title: title, text: text) { [weak self] in self?.open(link) }
        NSSound(named: "Glass")?.play()
    }

    private static func clock(_ at: Date) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = Calendar.current.isDateInToday(at) ? "HH:mm" : "M/d HH:mm"
        return format.string(from: at)
    }

    private static func short(_ text: String, _ length: Int) -> String { text.count <= length ? text : String(text.prefix(length - 1)) + "…" }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let link = response.notification.request.content.userInfo["link"] as? String ?? "/memo"
        DispatchQueue.main.async { self.open(link) }
        completionHandler()
    }
}

/// 화면 오른쪽 위에 잠깐 뜨는 쪽지. 누르면 그 노트가 열린다.
final class NotePanel: NSPanel {
    private let chosen: () -> Void

    init(title: String, text: String, chosen: @escaping () -> Void) {
        self.chosen = chosen
        let area = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        let body = NSTextField(wrappingLabelWithString: text)
        body.font = .systemFont(ofSize: 13)
        body.maximumNumberOfLines = 5
        body.preferredMaxLayoutWidth = 300
        let stack = NSStackView(views: [heading, body])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 4
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
        let box = NSVisualEffectView()
        box.material = .popover
        box.state = .active
        box.wantsLayer = true
        box.layer?.cornerRadius = 12
        box.layer?.masksToBounds = true
        stack.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: box.topAnchor), stack.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: box.leadingAnchor), stack.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            box.widthAnchor.constraint(equalToConstant: 328),
        ])
        super.init(contentRect: NSRect(x: 0, y: 0, width: 328, height: 60), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        self.title = "Cloud Memo 알림"
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .statusBar
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle]
        contentView = box
        let size = box.fittingSize
        setFrame(NSRect(x: area.maxX - size.width - 16, y: area.maxY - size.height - 16, width: size.width, height: size.height), display: true)
        orderFrontRegardless()
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in self?.close() }
    }

    override func mouseDown(with event: NSEvent) {
        close()
        chosen()
    }
}
