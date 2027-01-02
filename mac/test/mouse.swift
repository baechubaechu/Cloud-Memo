// 시험에서 진짜 마우스처럼 끈다: mouse drag x1 y1 x2 y2  (화면 왼쪽 위가 0,0)
import CoreGraphics
import Foundation

let numbers = CommandLine.arguments.dropFirst(2).compactMap(Double.init)
guard CommandLine.arguments.count == 6, CommandLine.arguments[1] == "drag", numbers.count == 4 else { exit(2) }
let (from, to) = (CGPoint(x: numbers[0], y: numbers[1]), CGPoint(x: numbers[2], y: numbers[3]))
func post(_ type: CGEventType, _ at: CGPoint) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(40_000)
}
post(.mouseMoved, from)
usleep(300_000)
post(.leftMouseDown, from)
usleep(300_000)
for step in 1...20 {
    let part = CGFloat(step) / 20
    post(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
}
usleep(200_000)
post(.leftMouseUp, to)
