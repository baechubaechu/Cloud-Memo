import CryptoKit
import Foundation

/// 메모 앱 화면에서 받은 앱에는 쪽지가 하나 들어 있다 (web 의 macApp.ts): 메모 앱 주소와, 초대 링크에서 받았으면 그 초대.
/// 그래서 받은 사람은 앱을 열기만 하면 되고, 비밀번호도 앱 안에서 정한다.
/// 쪽지의 자리(…lproj/locversion.plist)는 맥의 서명이 보지 않는 파일이라, 브라우저가 넣어도 앱이 "손상됨"이 되지 않는다.
/// 서버에 둔 파일과 설치된 앱에는 쪽지가 없다.
enum StartNote {
    static let path = "Contents/Resources/ko.lproj/locversion.plist"

    /// 쪽지를 설정으로 옮긴다. 같은 쪽지는 한 번만 읽는다.
    static func apply(from app: URL, to settings: Settings) {
        guard let data = try? Data(contentsOf: app.appendingPathComponent(path)), data.count <= 4096,
              let values = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: String],
              let address = values["CloudMemoAddress"] else { return }
        let mark = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        if settings.noteSeen == mark { return }
        if settings.apply(address: address, invite: values["CloudMemoInvite"]) { settings.noteSeen = mark }
    }

    static func remove(from app: URL) { try? FileManager.default.removeItem(at: app.appendingPathComponent(path)) }
}
