import AppKit
import Security

/// 내려받은 앱을 응용 프로그램 폴더로 옮기는 일과, 새 버전으로 바꾸는 일.
enum Installer {
    static let version = versionAt(Bundle.main.bundleURL)
    private static let name = "Cloud Memo.app"
    private static let folders = [URL(fileURLWithPath: "/Applications"),
                                  FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]

    /// 앱 안에 적힌 버전. Bundle 은 한 번 읽은 것을 기억하므로, 바뀐 앱을 다시 볼 수 있게 파일을 직접 읽는다.
    static func versionAt(_ app: URL) -> String { info(app)["CFBundleVersion"] as? String ?? "0" }

    static func isCloudMemo(_ app: URL) -> Bool { info(app)["CFBundleIdentifier"] as? String == Bundle.main.bundleIdentifier }

    private static func info(_ app: URL) -> [String: Any] {
        NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [String: Any] ?? [:]
    }

    static func isNewer(_ one: String, than other: String) -> Bool { one.compare(other, options: .numeric) == .orderedDescending }

    /// 지금 켜져 있는 다른 Cloud Memo.
    static var others: [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
            .filter { $0 != .current && !$0.isTerminated }
    }

    /// 응용 프로그램 폴더에 있는 앱인지. 그래야 스스로 새 버전으로 바뀌고 로그인할 때 켜진다.
    static var isInstalled: Bool {
        let here = Bundle.main.bundleURL.resolvingSymlinksInPath().path
        return folders.contains { here.hasPrefix($0.resolvingSymlinksInPath().path + "/") }
    }

    /// 내려받기 폴더에서 켰으면 응용 프로그램 폴더에 넣고 그것을 켠다. 이미 같거나 새 버전이 있으면 그것을 켠다.
    /// 맥은 막 내려받은 앱을 읽기만 되는 임시 자리에서 켜므로, 옮겨 놓아야 스스로 새 버전으로 바뀔 수 있다.
    /// 여기서 끝나야 하면 true.
    static func moveIfNeeded(settings: Settings) -> Bool {
        let here = Bundle.main.bundleURL.resolvingSymlinksInPath()
        StartNote.apply(from: here, to: settings)
        if isInstalled {
            StartNote.remove(from: here)
            return false
        }
        let files = FileManager.default
        let me = [ProcessInfo.processInfo.processIdentifier]
        let installed = folders.map { $0.appendingPathComponent(name) }.first { files.fileExists(atPath: $0.path) && isCloudMemo($0) }
        if let installed, !isNewer(version, than: versionAt(installed)) {
            start(installed, after: me)
            return true
        }
        let running = others
        running.forEach { $0.terminate() }
        for target in installed.map({ [$0] }) ?? folders.map({ $0.appendingPathComponent(name) }) {
            do {
                try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                let copy = target.deletingLastPathComponent().appendingPathComponent(".CloudMemo-\(UUID().uuidString).app")
                defer { try? files.removeItem(at: copy) }
                try files.copyItem(at: here, to: copy)
                // 이 앱을 여는 것은 사용자가 방금 허락했다. 옮긴 것까지 다시 묻지 않게 한다.
                run("/usr/bin/xattr", "-dr", "com.apple.quarantine", copy.path)
                StartNote.remove(from: copy)
                try put(copy, at: target)
                start(target, after: me + running.map(\.processIdentifier))
                return true
            } catch { continue }
        }
        return false // 옮기지 못하면 그 자리에서 쓴다
    }

    static func put(_ new: URL, at target: URL) throws {
        if FileManager.default.fileExists(atPath: target.path) { _ = try FileManager.default.replaceItemAt(target, withItemAt: new) }
        else { try FileManager.default.moveItem(at: new, to: target) }
    }

    @discardableResult
    static func run(_ tool: String, _ arguments: String...) -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return false }
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    /// 적힌 프로그램들이 끝난 뒤에 앱을 켠다. 오래 끝나지 않으면 기다리지 않는다.
    /// 막 끝난 앱을 바로 켜면 맥이 아직 켜져 있는 줄 알고 켜지 않을 때가 있다 (macOS 26 에서 업데이트 뒤에 그랬다).
    /// 그래서 조금 쉬고, 새로 켜라고 하고(-n), 안 켜졌으면 몇 번 더 해 본다. 두 번 켜지면 나중 것이 스스로 끝난다.
    static func start(_ app: URL, after pids: [Int32], arguments: [String] = []) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        // 경로는 글자 그대로 넘긴다. 셸이 풀어 읽지 않는다.
        let script = """
        pids=$1 app=$2 log=$3; shift 3; n=0
        [ -n "$log" ] && mkdir -p "${log%/*}" 2>/dev/null && : >>"$log" && exec >>"$log" 2>&1
        for pid in $pids; do while kill -0 "$pid" 2>/dev/null && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done; done
        for try in 1 2 3 4 5; do
          sleep 0.5
          /usr/bin/open -n "$app" --args "$@" && sleep 2 && /usr/bin/pgrep -f "$app/Contents/MacOS/" >/dev/null && exit 0
          echo "start: try $try did not start $app"
        done
        """
        var log = ""
        #if TESTING
        log = TestHook.folder.appendingPathComponent("start.txt").path
        #endif
        process.arguments = ["-c", script, "sh", pids.map(String.init).joined(separator: " "), app.path, log] + arguments
        try? process.run()
    }
}

/// 서버의 /apps/mac.txt 를 보고 새 버전을 받아 둔다. 받은 파일은 이 앱에 넣어 둔 열쇠(Windows 앱과 같은 것)로 서명한 것일
/// 때만 쓴다. 서버가 남의 손에 들어가도 아무 프로그램이나 켜지 않게 하려는 것.
final class Updater {
    struct Failed: LocalizedError {
        let errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    private let settings: Settings
    private let folder: URL

    init(settings: Settings) {
        self.settings = settings
        folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("CloudMemo/update")
    }

    /// 새 버전이 있으면 받아서 확인하고 그 앱을, 없으면 nil 을 준다. 받지 못하면 던진다.
    func download() async throws -> URL? {
        guard let address = settings.address else { return nil }
        guard let text = try await get(address.appendingPathComponent("apps/mac.txt")) else { return nil } // 이 서버에는 아직 맥 앱이 없다
        var values: [String: String] = [:]
        for line in String(decoding: text, as: UTF8.self).split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1)
            if pair.count == 2 { values[String(pair[0])] = pair[1].trimmingCharacters(in: .whitespaces) }
        }
        guard let version = values["version"], let signature = values["signature"].flatMap({ Data(base64Encoded: $0) }),
              Installer.isNewer(version, than: Installer.version) else { return nil }
        guard let bytes = try await get(address.appendingPathComponent("apps/CloudMemo-mac.zip")) else { throw Failed("앱 파일을 받지 못했습니다.") }
        guard Updater.isSigned(bytes, signature) else { throw Failed("서명이 맞지 않습니다.") }

        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let zip = folder.appendingPathComponent("app.zip")
        try bytes.write(to: zip)
        guard Installer.run("/usr/bin/ditto", "-x", "-k", zip.path, folder.path) else { throw Failed("파일을 풀지 못했습니다.") }
        let app = folder.appendingPathComponent("Cloud Memo.app")
        // 적힌 버전은 서명되지 않은 글자다. 옛 버전으로 되돌리지 못하게 앱 안의 버전으로 다시 본다.
        guard Installer.isCloudMemo(app), Installer.isNewer(Installer.versionAt(app), than: Installer.version) else { return nil }
        return app
    }

    /// 없는 파일(404)이면 nil.
    private func get(_ url: URL) async throws -> Data? {
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 { return nil }
        guard status == 200 else { throw Failed("서버가 답하지 않습니다 (\(status)).") }
        return data
    }

    static func isSigned(_ bytes: Data, _ signature: Data) -> Bool {
        guard let raw = Bundle.main.infoDictionary?["CloudMemoUpdateKey"] as? String, let modulus = Data(base64Encoded: raw),
              modulus.count >= 256 else { return false }
        // 열쇠는 RSA 의 모듈러스뿐이다. SecKey 가 읽는 모양(PKCS#1)으로 감싼다.
        func der(_ tag: UInt8, _ body: Data) -> Data {
            var head = Data([tag])
            if body.count < 128 { head.append(UInt8(body.count)) } else {
                let digits = withUnsafeBytes(of: UInt32(body.count).bigEndian) { Data($0) }.drop { $0 == 0 }
                head.append(0x80 | UInt8(digits.count))
                head.append(contentsOf: digits)
            }
            return head + body
        }
        let key = der(0x30, der(2, Data([0]) + modulus) + der(2, Data([1, 0, 1])))
        let kind = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary
        guard let trusted = SecKeyCreateWithData(key as CFData, kind, nil) else { return false }
        return SecKeyVerifySignature(trusted, .rsaSignatureMessagePKCS1v15SHA256, bytes as CFData, signature as CFData, nil)
    }
}
