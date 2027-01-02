#if TESTING
import AppKit

/// 시험용 빌드에만 있다 (mac/test/smoke.cjs). 폴더에 놓인 글을 화면에서 실행하고 답을 적는다.
enum TestHook {
    static func start(_ view: @escaping (String) -> MemoView?) {
        let folder = URL(fileURLWithPath: "/tmp/cloudmemo-test")
        Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { _ in
            let file = folder.appendingPathComponent("ask.json")
            guard let data = try? Data(contentsOf: file), let ask = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return }
            try? FileManager.default.removeItem(at: file)
            func answer(_ value: Any) {
                let text = try? JSONSerialization.data(withJSONObject: ["value": value], options: .fragmentsAllowed)
                try? text?.write(to: folder.appendingPathComponent("answer-\(ask["id"] ?? "").json"), options: .atomic)
            }
            if ask["view"] == "windows" {
                return answer(NSApp.windows.filter(\.isVisible).map { window -> [String: Any] in
                    ["title": window.title, "level": window.level.rawValue, "alpha": Double(window.alphaValue), "key": window.isKeyWindow,
                     "width": Double(window.frame.width)]
                })
            }
            guard let page = view(ask["view"] ?? "") else { return answer(["error": "no view"]) }
            page.web.callAsyncJavaScript(ask["js"] ?? "", arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): answer(value ?? NSNull())
                case .failure(let error): answer(["error": "\(error)"])
                }
            }
        }
    }
}
#endif
