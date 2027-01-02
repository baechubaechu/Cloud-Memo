import AppKit

/// 주소와 창 위치. 노트 내용이나 비밀번호는 여기에 남기지 않는다.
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
    var showWidget: Bool {
        get { values.object(forKey: "widget") as? Bool ?? true }
        set { values.set(newValue, forKey: "widget") }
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
    var widgetDark: Bool {
        get { values.object(forKey: "widgetDark") as? Bool ?? dark }
        set { values.set(newValue, forKey: "widgetDark") }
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

    /// 비밀번호가 오가는 주소라 https 만 받는다. 이 맥 안(localhost)은 http 도 된다.
    static func parseAddress(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty, !text.contains("://") { text = "https://" + text }
        guard let parts = URLComponents(string: text), let host = parts.host, !host.isEmpty, let scheme = parts.scheme?.lowercased(),
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        origin.port = parts.port
        return origin.url
    }

    /// 브라우저의 "앱에서 이어 하기" (web 의 desktopApp.ts): cloudmemo://start?address=…&invite=…
    /// 이미 다른 메모 앱에 이어진 맥은 그대로 둔다.
    func apply(_ link: URL) {
        guard link.scheme == "cloudmemo", link.host == "start",
              let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems,
              let from = items.first(where: { $0.name == "address" })?.value.flatMap(Settings.parseAddress) else { return }
        if address == nil { address = from }
        if address == from, let code = items.first(where: { $0.name == "invite" })?.value,
           code.range(of: "^[A-Za-z0-9_-]{20,200}$", options: .regularExpression) != nil { invite = code }
    }

    /// 기다리는 초대가 있으면 그것을 여는 주소를 한 번만 준다.
    func takeInvite() -> String? {
        guard let code = invite else { return nil }
        invite = nil
        // 떠 있는 로그인 화면과 주소가 달라야 화면이 새로 열린다.
        return "/login?app=1#invite=\(code)"
    }
}
