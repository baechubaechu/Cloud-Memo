import AppKit
import Security

/// 내려받은 앱을 응용 프로그램 폴더로 옮기는 일과, 새 버전으로 바꾸는 일.
enum Installer {
    static let version = versionOf(Bundle.main)

    static func versionOf(_ bundle: Bundle?) -> String { bundle?.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0" }

    static func isNewer(_ one: String, than other: String) -> Bool { one.compare(other, options: .numeric) == .orderedDescending }

    private static let folders = [URL(fileURLWithPath: "/Applications"),
                                  FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    private static let name = "Cloud Memo.app"

    /// 내려받기 폴더에서 켰으면 응용 프로그램 폴더에 넣고 그것을 켠다. 이미 같거나 새 버전이 있으면 그것을 켠다.
    /// 여기서 끝나야 하면 true.
    static func moveIfNeeded(links: [URL]) -> Bool {
        let here = Bundle.main.bundleURL.resolvingSymlinksInPath()
        if folders.contains(where: { here.path.hasPrefix($0.path + "/") }) { return false }
        let files = FileManager.default
        let installed = folders.map { $0.appendingPathComponent(name) }.first { files.fileExists(atPath: $0.path) }
        if let installed, !isNewer(version, than: versionOf(Bundle(url: installed))) {
            start(installed, links: links)
            return true
        }
        for other in NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
        where other != .current { other.terminate() }
        for target in installed.map({ [$0] }) ?? folders.map({ $0.appendingPathComponent(name) }) {
            do {
                try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                let copy = target.deletingLastPathComponent().appendingPathComponent(".CloudMemo-\(UUID().uuidString).app")
                defer { try? files.removeItem(at: copy) }
                try files.copyItem(at: here, to: copy)
                // 이 앱을 여는 것은 사용자가 방금 허락했다. 옮긴 것까지 다시 묻지 않게 한다.
                run("/usr/bin/xattr", "-dr", "com.apple.quarantine", copy.path)
                try put(copy, at: target)
                start(target, links: links)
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
        guard (try? process.run()) != nil else { return false }
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    /// 이 앱이 끝난 뒤에 켠다.
    static func start(_ app: URL, links: [URL] = [], arguments: [String] = []) {
        LSRegisterURL(app as CFURL, true) // cloudmemo:// 를 내려받기 폴더의 것이 아니라 이것이 받게 한다
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        // 경로와 주소는 글자 그대로 넘긴다. 셸이 풀어 읽지 않는다.
        process.arguments = ["-c", "pid=$1 app=$2 link=$3; shift 3; while kill -0 $pid 2>/dev/null; do sleep 0.2; done; "
            + "if [ -n \"$link\" ]; then exec /usr/bin/open -a \"$app\" \"$link\"; else exec /usr/bin/open \"$app\" --args \"$@\"; fi",
            "sh", String(ProcessInfo.processInfo.processIdentifier), app.path, links.first?.absoluteString ?? ""] + arguments
        try? process.run()
    }
}

/// 서버의 /apps/mac.txt 를 보고 새 버전을 받아 둔다. 받은 파일은 이 앱에 넣어 둔 열쇠(Windows 앱과 같은 것)로 서명한 것일
/// 때만 쓴다. 서버가 남의 손에 들어가도 아무 프로그램이나 켜지 않게 하려는 것.
final class Updater {
    struct Failed: LocalizedError { let errorDescription: String? }

    private let settings: Settings
    private let folder: URL

    init(settings: Settings) {
        self.settings = settings
        folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("CloudMemo/update")
    }

    /// 새 버전이 있으면 받아서 확인하고 그 앱을, 없으면 nil 을 준다.
    func download() async throws -> URL? {
        guard let address = settings.address else { return nil }
        let text = String(decoding: try await get(address.appendingPathComponent("apps/mac.txt")), as: UTF8.self)
        var values: [String: String] = [:]
        for line in text.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1)
            if pair.count == 2 { values[String(pair[0])] = pair[1].trimmingCharacters(in: .whitespaces) }
        }
        guard let version = values["version"], let signature = values["signature"].flatMap({ Data(base64Encoded: $0) }),
              Installer.isNewer(version, than: Installer.version) else { return nil }
        let bytes = try await get(address.appendingPathComponent("apps/CloudMemo-mac.zip"))
        guard Updater.isSigned(bytes, signature) else { throw Failed(errorDescription: "서명이 맞지 않습니다.") }

        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let zip = folder.appendingPathComponent("app.zip")
        try bytes.write(to: zip)
        guard Installer.run("/usr/bin/ditto", "-x", "-k", zip.path, folder.path) else { throw Failed(errorDescription: "파일을 풀지 못했습니다.") }
        let app = folder.appendingPathComponent("Cloud Memo.app")
        // 적힌 버전은 서명되지 않은 글자다. 옛 버전으로 되돌리지 못하게 앱 안의 버전으로 다시 본다.
        guard let bundle = Bundle(url: app), bundle.bundleIdentifier == Bundle.main.bundleIdentifier,
              Installer.isNewer(Installer.versionOf(bundle), than: Installer.version) else { return nil }
        return app
    }

    private func get(_ url: URL) async throws -> Data {
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failed(errorDescription: "이 서버에는 맥 앱 파일이 없습니다.") }
        return data
    }

    static func isSigned(_ bytes: Data, _ signature: Data) -> Bool {
        guard let raw = Bundle.main.infoDictionary?["UpdateKey"] as? String, let modulus = Data(base64Encoded: raw) else { return false }
        // 열쇠는 RSA 의 모듈러스뿐이다. SecKey 가 읽는 모양(PKCS#1)으로 감싼다.
        func der(_ tag: UInt8, _ body: Data) -> Data {
            var size = Data()
            if body.count < 128 { size.append(UInt8(body.count)) } else {
                let digits = withUnsafeBytes(of: UInt32(body.count).bigEndian) { Data($0) }.drop { $0 == 0 }
                size.append(0x80 | UInt8(digits.count))
                size.append(digits)
            }
            return Data([tag]) + size + body
        }
        let key = der(0x30, der(2, Data([0]) + modulus) + der(2, Data([1, 0, 1])))
        let kind = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary
        guard let trusted = SecKeyCreateWithData(key as CFData, kind, nil) else { return false }
        return SecKeyVerifySignature(trusted, .rsaSignatureMessagePKCS1v15SHA256, bytes as CFData, signature as CFData, nil)
    }
}
