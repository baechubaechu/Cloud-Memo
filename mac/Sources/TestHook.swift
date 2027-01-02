#if TESTING
import AppKit

/// 시험용 빌드에만 있다 (mac/test/smoke.cjs). 폴더에 놓인 부탁을 하고 답을 적는다.
enum TestHook {
    static let folder = URL(fileURLWithPath: "/tmp/cloudmemo-test")

    /// 앱이 한 일을 한 줄씩 적는다: 알린 할 일, 사용자에게 한 말.
    static func log(_ line: String) {
        let file = folder.appendingPathComponent("log.txt")
        let old = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        try? (old + line + "\n").write(to: file, atomically: true, encoding: .utf8)
    }

    /// ask.json: { id, view: "main" | "widget" | "app", js 또는 do }
    static func start(view: @escaping (String) -> MemoView?, app: @escaping (String) -> Any?) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { _ in
            let file = folder.appendingPathComponent("ask.json")
            guard let data = try? Data(contentsOf: file),
                  let ask = (try? JSONSerialization.jsonObject(with: data)) as? [String: String] else { return }
            try? FileManager.default.removeItem(at: file)
            func answer(_ value: Any) {
                // 화면이 준 값이 JSON 으로 적을 수 없는 것(undefined 등)이면 null 로 적는다.
                let body: [String: Any] = JSONSerialization.isValidJSONObject(["value": value]) ? ["value": value] : ["value": NSNull()]
                let text = try? JSONSerialization.data(withJSONObject: body)
                try? text?.write(to: folder.appendingPathComponent("answer-\(ask["id"] ?? "").json"), options: .atomic)
            }
            if ask["view"] == "app" { return answer(app(ask["do"] ?? "") ?? NSNull()) }
            guard let page = view(ask["view"] ?? "") else { return answer(["error": "no view"]) }
            page.web.callAsyncJavaScript(ask["js"] ?? "", arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): answer(value)
                case .failure(let error): answer(["error": "\(error)"])
                }
            }
        }
    }
}
#endif
