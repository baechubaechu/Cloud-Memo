import AppKit

/// 주소와 고른 값들. 노트 내용이나 비밀번호는 여기에 남기지 않는다. 창 자리는 맥이 기억한다.
final class Settings {
    static let maxTransparency = 80
    private let values = UserDefaults.standard

    /// 메모 앱 주소의 앞부분 (https://호스트). 정하지 않았으면 nil.
    var address: URL? {
        get { values.string(forKey: "address").flatMap(Settings.parseAddress) }
        set { values.set(newValue?.absoluteString, forKey: "address") }
    }
    /// 아직 열지 않은 초대. 한 번 열면 지운다.
    var invite: String? {
        get { values.string(forKey: "invite") }
        set { values.set(newValue, forKey: "invite") }
    }
    /// 마지막으로 읽은 쪽지의 표시 (StartNote.swift). 같은 쪽지의 초대를 두 번 열지 않는다.
    var noteSeen: String {
        get { values.string(forKey: "noteSeen") ?? "" }
        set { values.set(newValue, forKey: "noteSeen") }
    }
    var showWidget: Bool {
        get { values.object(forKey: "widget") as? Bool ?? true }
        set { values.set(newValue, forKey: "widget") }
    }
    /// 시각을 적은 할 일을 알릴지. 메뉴에서 끈다.
    var remind: Bool {
        get { values.object(forKey: "remind") as? Bool ?? true }
        set { values.set(newValue, forKey: "remind") }
    }
    var alwaysOnTop: Bool {
        get { values.bool(forKey: "alwaysOnTop") }
        set { values.set(newValue, forKey: "alwaysOnTop") }
    }
    /// 위젯이 비치는 정도(%). 아주 사라져 못 찾는 일이 없게 위를 막는다.
    var transparency: Int {
        get { min(max(values.integer(forKey: "transparency"), 0), Settings.maxTransparency) }
        set { values.set(newValue, forKey: "transparency") }
    }
    /// 화면이 마지막으로 알려 준 밝기. 다음에 켤 때 화면이 뜨기 전부터 이 색으로 보인다.
    var dark: Bool {
        get { values.bool(forKey: "dark") }
        set { values.set(newValue, forKey: "dark") }
    }
    /// 위젯의 밝기. 화면에서 메모 창과 다르게 고를 수 있다. 아직 모르면 메모 창과 같게.
    var widgetDark: Bool {
        get { values.object(forKey: "widgetDark") as? Bool ?? dark }
        set { values.set(newValue, forKey: "widgetDark") }
    }
    /// 메모 창의 글자 크기 (1 이 보통).
    var zoom: Double {
        get { min(max(values.object(forKey: "zoom") as? Double ?? 1, 0.5), 3) }
        set { values.set(newValue, forKey: "zoom") }
    }
    /// 이미 알린 할 일의 표시 (Reminders.swift). 할 일의 글은 없다.
    var reminded: [String] {
        get { values.stringArray(forKey: "reminded") ?? [] }
        set { values.set(newValue, forKey: "reminded") }
    }
    /// 스스로 바꿔 본 마지막 버전. 실패한 버전을 되풀이해 앱을 자꾸 다시 켜지 않게 한다.
    var updateTried: String {
        get { values.string(forKey: "updateTried") ?? "" }
        set { values.set(newValue, forKey: "updateTried") }
    }
    /// 로그인할 때 켜기를 처음 한 번 켰는지. 사용자가 끈 것을 새 버전이 되살리지 않는다.
    var loginItemSet: Bool {
        get { values.bool(forKey: "loginItemSet") }
        set { values.set(newValue, forKey: "loginItemSet") }
    }

    /// 비밀번호가 오가는 주소라 https 만 받는다. 이 맥 안(localhost)은 http 도 된다.
    static func parseAddress(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty, !text.contains("://") { text = "https://" + text }
        guard let parts = URLComponents(string: text), let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(),
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        origin.port = parts.port
        return origin.url
    }

    static func isInvite(_ text: String) -> Bool { text.range(of: "^[A-Za-z0-9_-]{20,200}$", options: .regularExpression) != nil }

    /// 주소나 초대 링크(https://호스트/login#invite=…)를 받아들인다. 이미 다른 메모 앱에 이어진 맥은 그대로 둔다.
    /// 알아듣지 못했으면 false.
    @discardableResult
    func apply(address raw: String, invite code: String?) -> Bool {
        guard let from = Settings.parseAddress(raw) else { return false }
        if address == nil { address = from }
        if address == from, let code, Settings.isInvite(code) { invite = code }
        return true
    }

    /// 기다리는 초대가 있으면 그것을 여는 주소를 한 번만 준다.
    func takeInvite() -> String? {
        values.synchronize() // 방금 켜졌다 끝난 다른 사본이 적었을 수 있다
        guard let code = invite else { return nil }
        invite = nil
        // 떠 있는 로그인 화면과 주소가 달라야 화면이 새로 열린다.
        return Settings.isInvite(code) ? "/login?app=1#invite=\(code)" : nil
    }
}

/// 로그인할 때 위젯만 조용히 켠다. 앱을 받은 사람이 서명한 것이 아니어도 되는 오래된 방법(LaunchAgent)을 쓴다.
/// 시스템 설정의 로그인 항목에 Cloud Memo 로 보이고, 거기서 꺼도 된다.
enum LoginItem {
    private static let file = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/LaunchAgents/app.cloudmemo.mac.plist")

    static var isOn: Bool { FileManager.default.fileExists(atPath: file.path) }

    static func set(_ on: Bool) throws {
        if !on {
            if isOn { try FileManager.default.removeItem(at: file) }
            return
        }
        guard let program = Bundle.main.executablePath else { return }
        let job: [String: Any] = [
            "Label": "app.cloudmemo.mac", "ProgramArguments": [program, "--background"], "RunAtLoad": true,
            "ProcessType": "Interactive", "LimitLoadToSessionType": "Aqua", "AssociatedBundleIdentifiers": ["app.cloudmemo.mac"],
        ]
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0).write(to: file, options: .atomic)
    }
}
