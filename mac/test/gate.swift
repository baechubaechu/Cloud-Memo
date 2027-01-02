// 참고용 시험(gatekeeper.sh)의 손: gate size | click fx fy | clickat x y | type 글 | key 코드 [cmd|shift] | scroll 줄수   (fx, fy 는 화면에서의 비율)
import CoreGraphics
import Foundation

let arguments = Array(CommandLine.arguments.dropFirst())
let screen = CGDisplayBounds(CGMainDisplayID())
func key(_ code: CGKeyCode, _ text: String? = nil, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        if let text { let units = Array(text.utf16); event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        event?.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}
switch arguments.first {
case "size": print("\(Int(screen.width))x\(Int(screen.height))")
case "click":
    let at = CGPoint(x: screen.width * Double(arguments[1])!, y: screen.height * Double(arguments[2])!)
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(150_000)
    }
case "type": for character in arguments[1] { key(0, String(character)) }
case "key": key(CGKeyCode(arguments[1])!, nil, arguments.count < 3 ? [] : arguments[2] == "cmd" ? .maskCommand : .maskShift)
case "clickat":
    let at = CGPoint(x: Double(arguments[1])!, y: Double(arguments[2])!)
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(150_000)
    }
case "scroll": CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(arguments[1])!, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
default: exit(2)
}
