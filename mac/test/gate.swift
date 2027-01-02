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
case "keys": // 암호 칸은 글자가 아니라 눌린 키를 본다. 소문자와 숫자만.
    let codes: [Character: CGKeyCode] = ["a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
        "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31,
        "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46]
    for character in arguments[1] { key(codes[character]!) }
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
