import AppKit
import WebKit

/// 메모 앱의 한 화면. 메모 창과 위젯이 같이 쓴다. 메모 앱이 아닌 주소는 기본 브라우저로 넘기고, 새 창으로 열려는 메모 앱
/// 주소는 onLink 로 알린다. 연결이 안 되면 스스로 다시 시도한다.
final class MemoView: NSView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    /// 화면의 바탕색 (web 의 globals.css 에 있는 --paper).
    static func paper(_ dark: Bool) -> NSColor {
        dark ? NSColor(srgbRed: 0x1b / 255, green: 0x1c / 255, blue: 0x1f / 255, alpha: 1)
            : NSColor(srgbRed: 0xfb / 255, green: 0xfa / 255, blue: 0xf8 / 255, alpha: 1)
    }

    /// 화면은 Windows 앱과 말하는 것과 같은 모양(chrome.webview)으로 앱과 말한다. 그래서 화면 쪽은 둘을 가리지 않는다.
    private static let bridge = """
    (() => {
      const post = (message) => window.webkit.messageHandlers.memo.postMessage(String(message));
      const listeners = new Set();
      const webview = {
        postMessage: post,
        addEventListener: (type, listener) => { if (type === "message") listeners.add(listener); },
        removeEventListener: (type, listener) => { listeners.delete(listener); },
      };
      window.chrome = Object.assign(window.chrome ?? {}, { webview });
      Object.defineProperty(window, "cloudMemoTell", {
        value: (data) => { for (const listener of [...listeners]) listener(new MessageEvent("message", { data })); },
      });
      window.print = () => post("print");
      document.addEventListener("mousedown", (event) => {
        if (event.button === 0 && event.target.closest?.("[data-window-drag]") && !event.target.closest("button,input,a,select,label")) post("drag");
      });
    })();
    """

    let web: PageView
    private let settings: Settings
    private let isWidget: Bool
    private let status = NSTextField(wrappingLabelWithString: "메모 앱에 연결하는 중…")
    private var path: String
    private var retry: Timer?

    var onLink: ((String) -> Void)?
    var onMessage: ((String) -> Void)?
    var onTheme: ((Bool) -> Void)?

    init(settings: Settings, path: String, isWidget: Bool) {
        self.settings = settings
        self.path = path
        self.isWidget = isWidget
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.preferences.isElementFullscreenEnabled = !isWidget
        configuration.userContentController.addUserScript(
            WKUserScript(source: MemoView.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = PageView(frame: .zero, configuration: configuration)
        super.init(frame: .zero)
        configuration.userContentController.add(WeakHandler(self), name: "memo")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = !isWidget
        web.isHidden = true
        status.alignment = .center
        status.isSelectable = false
        wantsLayer = true
        for view in [status, web] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
        }
        NSLayoutConstraint.activate([
            status.centerYAnchor.constraint(equalTo: centerYAnchor),
            status.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24),
            status.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
            web.topAnchor.constraint(equalTo: topAnchor), web.bottomAnchor.constraint(equalTo: bottomAnchor),
            web.leadingAnchor.constraint(equalTo: leadingAnchor), web.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
        showTheme(isWidget ? settings.widgetDark : settings.dark)
        load(path)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    deinit { retry?.invalidate() }

    /// 주소를 새로 연다.
    func load(_ path: String) {
        self.path = path
        retry?.invalidate()
        guard let address = settings.address, let url = URL(string: path, relativeTo: address) else { return }
        web.load(URLRequest(url: url.absoluteURL))
    }

    func reload() { load(path) }

    /// 떠 있는 메모 화면에 부탁한다 (web 의 useAppLinks.ts). 화면이 아직 없거나 로그인 화면이면 false.
    func ask(_ call: String, _ arguments: [String: Any] = [:], then: @escaping (Bool) -> Void = { _ in }) {
        web.callAsyncJavaScript("return window.cloudMemoHost?.\(call) === true", arguments: arguments, in: nil, in: .page) { result in
            if case .success(let value) = result { then(value as? Bool ?? false) } else { then(false) }
        }
    }

    /// 화면에 한마디 보낸다.
    func tell(_ message: String) {
        web.callAsyncJavaScript("window.cloudMemoTell?.(message)", arguments: ["message": message], in: nil, in: .page)
    }

    private func showTheme(_ dark: Bool) {
        layer?.backgroundColor = MemoView.paper(dark).cgColor
        web.underPageBackgroundColor = MemoView.paper(dark)
        status.textColor = dark ? .lightGray : .darkGray
    }

    private func showStatus(_ text: String) {
        status.stringValue = text
        web.isHidden = true
        retry?.invalidate()
        retry = Timer.scheduledTimer(withTimeInterval: 10, repeats: false) { [weak self] _ in self?.reload() }
    }

    private func isMemo(_ url: URL?) -> Bool {
        guard let url, let address = settings.address else { return false }
        return Settings.parseAddress(url.absoluteString) == address
    }

    private func openOutside(_ url: URL?) {
        if let url, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(url) }
    }

    // MARK: 화면에서 온 말

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, isMemo(message.frameInfo.request.url ?? web.url), let text = message.body as? String else { return }
        switch text {
        case "theme:dark", "theme:light":
            let dark = text == "theme:dark"
            if isWidget { settings.widgetDark = dark } else { settings.dark = dark }
            showTheme(dark)
            onTheme?(dark)
        case "drag":
            if let event = web.lastMouseDown, NSEvent.pressedMouseButtons & 1 != 0 { window?.performDrag(with: event) }
        case "print":
            printPage()
        default:
            onMessage?(text)
        }
    }

    private func printPage() {
        guard let window else { return }
        let info = NSPrintInfo.shared.copy() as! NSPrintInfo
        for edge in [\NSPrintInfo.topMargin, \.bottomMargin, \.leftMargin, \.rightMargin] { info[keyPath: edge] = 0 }
        info.horizontalPagination = .fit
        let job = web.printOperation(with: info)
        job.jobTitle = web.title
        job.view?.frame = web.bounds // 없으면 빈 쪽이 나온다
        job.runModal(for: window, delegate: self, didRun: #selector(printed), contextInfo: nil)
    }

    @objc private func printed(_ job: NSPrintOperation, success: Bool, info: UnsafeMutableRawPointer?) {
        web.evaluateJavaScript("window.dispatchEvent(new Event('afterprint'))")
    }

    // MARK: 주소

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        guard action.targetFrame?.isMainFrame ?? true, !isMemo(action.request.url) else { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        openOutside(action.request.url) // 구글 연결도 여기로 온다. 구글은 앱 안의 화면에서 로그인하는 것을 막는다.
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 500 {
            decisionHandler(.cancel)
            return showStatus("메모 앱에 연결하지 못했습니다.\n잠시 뒤 다시 시도합니다.")
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if isMemo(action.request.url), let url = action.request.url {
            onLink?(url.path + (url.query(percentEncoded: true).map { "?" + $0 } ?? ""))
        } else { openOutside(action.request.url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 초대는 열릴 때까지 다시 시도하되, 한 번 열렸으면 새로고침할 때 또 열지 않는다. 노트 주소도 같다.
        if path.hasPrefix("/login?") || path.hasPrefix("/memo?") { path = "/memo" }
        retry?.invalidate()
        let first = web.isHidden
        web.isHidden = false
        if first, window?.isKeyWindow == true { window?.makeFirstResponder(web) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        let error = error as NSError
        // 다른 주소로 가려다 막은 것과 내려받기로 바뀐 것은 실패가 아니다.
        if error.code == NSURLErrorCancelled || (error.domain == "WebKitErrorDomain" && error.code == 102) { return }
        showStatus("메모 앱에 연결하지 못했습니다.\n잠시 뒤 다시 시도합니다.")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() }

    // MARK: 묻는 창, 파일, 마이크

    private func dialog(_ text: String, cancel: Bool, field: NSTextField? = nil, done: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = text
        alert.accessoryView = field
        alert.addButton(withTitle: "확인")
        if cancel { alert.addButton(withTitle: "취소") }
        guard let window else { return done(false) }
        alert.beginSheetModal(for: window) { done($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) { dialog(message, cancel: false) { _ in completionHandler() } }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) { dialog(message, cancel: true, done: completionHandler) }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        guard let window else { return completionHandler(nil) }
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(!isWidget && frame.isMainFrame && type == .microphone ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        guard let window else { return completionHandler(nil) }
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
            try? FileManager.default.removeItem(at: url) // 바꿀지는 저장 창이 이미 물었다
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { dialog("파일을 저장하지 못했습니다.\n\(error.localizedDescription)", cancel: false) { _ in } }
    }
}

/// 누른 일을 기억했다가 창을 끌 때 쓰고, 위젯에서는 오른쪽 단추에 앱의 메뉴를 띄운다.
final class PageView: WKWebView {
    var lastMouseDown: NSEvent?
    var appMenu: NSMenu?

    override func mouseDown(with event: NSEvent) {
        lastMouseDown = event
        super.mouseDown(with: event)
    }

    override func rightMouseDown(with event: NSEvent) {
        if let appMenu { NSMenu.popUpContextMenu(appMenu, with: event, for: self) } else { super.rightMouseDown(with: event) }
    }

    /// 위젯은 다른 앱을 쓰다 눌러도 한 번에 눌린다.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { appMenu != nil }
}

/// WKUserContentController 는 받는 쪽을 놓아주지 않는다.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
