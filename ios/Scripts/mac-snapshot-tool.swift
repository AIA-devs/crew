import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

let arguments = Array(CommandLine.arguments.dropFirst())
let command = arguments.first ?? ""

func fail(_ text: String) -> Never {
    FileHandle.standardError.write(Data((text + "\n").utf8))
    exit(1)
}

func onScreenWindows() -> [[String: Any]] {
    CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}

func boundsText(_ info: [String: Any]) -> String {
    let bounds = info[kCGWindowBounds as String] as? [String: Double] ?? [:]
    return "\(Int(bounds["X"] ?? 0)),\(Int(bounds["Y"] ?? 0)) \(Int(bounds["Width"] ?? 0))x\(Int(bounds["Height"] ?? 0))"
}

func mainWindow(owner: String) -> [String: Any]? {
    onScreenWindows()
        .filter { $0[kCGWindowOwnerName as String] as? String == owner && $0[kCGWindowLayer as String] as? Int == 0 }
        .max { (a, b) in
            let left = a[kCGWindowBounds as String] as? [String: Double] ?? [:]
            let right = b[kCGWindowBounds as String] as? [String: Double] ?? [:]
            return (left["Width"] ?? 0) * (left["Height"] ?? 0) < (right["Width"] ?? 0) * (right["Height"] ?? 0)
        }
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func text(_ element: AXUIElement, _ name: String) -> String {
    guard let value = attribute(element, name) else { return "" }
    if let string = value as? String { return string }
    if let number = value as? NSNumber { return number.stringValue }
    return ""
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func actions(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
    return (names as? [String]) ?? []
}

func labels(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXIdentifierAttribute, kAXHelpAttribute].map { text(element, $0) }.filter { !$0.isEmpty }
}

func application(_ pid: pid_t) -> AXUIElement {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetMessagingTimeout(app, 5)
    return app
}

func walk(_ element: AXUIElement, depth: Int = 0, budget: inout Int, visit: (AXUIElement, Int) -> Bool) -> Bool {
    guard budget > 0 else { return false }
    budget -= 1
    if visit(element, depth) { return true }
    guard depth < 60 else { return false }
    for child in children(element) {
        if walk(child, depth: depth + 1, budget: &budget, visit: visit) { return true }
    }
    return false
}

func click(_ point: CGPoint) {
    let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
    let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
    down?.post(tap: .cghidEventTap)
    usleep(80_000)
    up?.post(tap: .cghidEventTap)
}

func typeText(_ value: String) {
    for character in value {
        let units: [UniChar] = Array(String(character).utf16)
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            event?.flags = []
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event?.post(tap: .cghidEventTap)
            usleep(15_000)
        }
    }
}

func pressKey(_ code: CGKeyCode, flags: CGEventFlags) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
        usleep(60_000)
    }
}

func pointer(_ type: CGEventType, _ point: CGPoint) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: type == .rightMouseDown || type == .rightMouseUp ? .right : .left)?.post(tap: .cghidEventTap)
}

func clicks(_ point: CGPoint, count: Int) {
    for n in 1...count {
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
            event?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
            event?.post(tap: .cghidEventTap)
            usleep(30_000)
        }
        usleep(60_000)
    }
}

let keyCodes: [String: CGKeyCode] = [
    "return": 36, "escape": 53, "tab": 48, "space": 49, "delete": 51,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
    "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
    "equal": 24, "minus": 27,
]

func menuItems(_ app: AXUIElement, _ title: String) -> [String] {
    guard let bar = attribute(app, kAXMenuBarAttribute).map({ $0 as! AXUIElement }) else { return ["no menu bar"] }
    guard let item = children(bar).first(where: { text($0, kAXTitleAttribute) == title }) else { return ["no menu \(title)"] }
    var lines: [String] = []
    for menu in children(item) {
        for entry in children(menu) {
            let name = text(entry, kAXTitleAttribute)
            let enabled = (attribute(entry, kAXEnabledAttribute) as? Bool) ?? false
            let key = text(entry, "AXMenuItemCmdChar")
            let modifiers = text(entry, "AXMenuItemCmdModifiers")
            lines.append("\(name.isEmpty ? "-" : name) | \(enabled ? "enabled" : "disabled") | \(key) \(modifiers)")
        }
    }
    return lines
}

func matches(_ label: String, _ needle: String) -> Bool {
    if needle.hasPrefix("=") { return label == String(needle.dropFirst()) }
    if needle.hasPrefix("*") { return label.contains(String(needle.dropFirst())) }
    return label.hasPrefix(needle)
}

func find(_ app: AXUIElement, _ needle: String, role: String? = nil) -> AXUIElement? {
    var found: AXUIElement?
    var budget = 4000
    _ = walk(app, budget: &budget) { element, _ in
        if let role, !text(element, kAXRoleAttribute).hasPrefix(role) { return false }
        guard labels(element).contains(where: { matches($0, needle) }) else { return false }
        found = element
        return true
    }
    return found
}

func classMethod(_ name: String, _ selectorName: String) -> AnyObject? {
    guard let cls: AnyClass = NSClassFromString(name) else { return nil }
    let selector = NSSelectorFromString(selectorName)
    guard let method = class_getClassMethod(cls, selector) else { return nil }
    typealias Call = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
    return unsafeBitCast(method_getImplementation(method), to: Call.self)(cls, selector).takeUnretainedValue()
}

func instanceCall(_ target: AnyObject, _ selectorName: String, _ argument: AnyObject) -> AnyObject? {
    let selector = NSSelectorFromString(selectorName)
    guard let method = class_getInstanceMethod(object_getClass(target), selector) else { return nil }
    typealias Call = @convention(c) (AnyObject, Selector, AnyObject) -> Unmanaged<AnyObject>?
    return unsafeBitCast(method_getImplementation(method), to: Call.self)(target, selector, argument)?.takeUnretainedValue()
}

var keptDisplay: AnyObject?

func virtualDisplay(width: Int, height: Int) -> CGDirectDisplayID? {
    guard let descriptor = classMethod("CGVirtualDisplayDescriptor", "new") as? NSObject,
          let settings = classMethod("CGVirtualDisplaySettings", "new") as? NSObject,
          let modeShell = classMethod("CGVirtualDisplayMode", "alloc"),
          let displayShell = classMethod("CGVirtualDisplay", "alloc") else { return nil }
    descriptor.setValue(DispatchQueue.global(), forKey: "queue")
    descriptor.setValue("Crew HiDPI", forKey: "name")
    descriptor.setValue(NSNumber(value: UInt32(width * 2)), forKey: "maxPixelsWide")
    descriptor.setValue(NSNumber(value: UInt32(height * 2)), forKey: "maxPixelsHigh")
    descriptor.setValue(NSValue(size: NSSize(width: 300, height: 195)), forKey: "sizeInMillimeters")
    descriptor.setValue(NSNumber(value: UInt32(0xC4E1)), forKey: "productID")
    descriptor.setValue(NSNumber(value: UInt32(0x1A2B)), forKey: "vendorID")
    descriptor.setValue(NSNumber(value: UInt32(1)), forKey: "serialNum")
    guard let display = instanceCall(displayShell, "initWithDescriptor:", descriptor) as? NSObject else { return nil }
    let selector = NSSelectorFromString("initWithWidth:height:refreshRate:")
    guard let method = class_getInstanceMethod(object_getClass(modeShell), selector) else { return nil }
    typealias ModeInit = @convention(c) (AnyObject, Selector, UInt32, UInt32, Double) -> Unmanaged<AnyObject>
    let mode = unsafeBitCast(method_getImplementation(method), to: ModeInit.self)(modeShell, selector, UInt32(width), UInt32(height), 60).takeUnretainedValue()
    settings.setValue(NSNumber(value: UInt32(1)), forKey: "hiDPI")
    settings.setValue([mode], forKey: "modes")
    let apply = NSSelectorFromString("applySettings:")
    guard let applyMethod = class_getInstanceMethod(object_getClass(display), apply) else { return nil }
    typealias Apply = @convention(c) (AnyObject, Selector, AnyObject) -> Bool
    guard unsafeBitCast(method_getImplementation(applyMethod), to: Apply.self)(display, apply, settings) else { return nil }
    keptDisplay = display
    return (display.value(forKey: "displayID") as? NSNumber)?.uint32Value
}

func pid(_ text: String) -> pid_t {
    guard let value = Int32(text) else { fail("bad pid \(text)") }
    return value
}

switch command {
case "window":
    let owner = arguments.count > 1 ? arguments[1] : "Crew"
    guard let info = mainWindow(owner: owner), let number = info[kCGWindowNumber as String] as? Int else { exit(1) }
    print("\(number) \(boundsText(info))")

case "windows":
    for info in onScreenWindows() {
        let owner = info[kCGWindowOwnerName as String] as? String ?? "?"
        let layer = info[kCGWindowLayer as String] as? Int ?? 0
        print("\(owner) layer \(layer) \(boundsText(info))")
    }

case "display":
    let display = CGMainDisplayID()
    let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
    let modes = (CGDisplayCopyAllDisplayModes(display, options) as? [CGDisplayMode]) ?? []
    if let current = CGDisplayCopyDisplayMode(display) {
        print("current \(current.width)x\(current.height) pixels \(current.pixelWidth)x\(current.pixelHeight)")
    }
    print("modes " + modes.filter { $0.isUsableForDesktopGUI() }.map { "\($0.width)x\($0.height)@\($0.pixelWidth)x\($0.pixelHeight)" }.joined(separator: " "))
    guard arguments.count >= 3, let width = Int(arguments[1]), let height = Int(arguments[2]) else { break }
    let usable = modes.filter { $0.isUsableForDesktopGUI() && $0.width <= width && $0.height <= height }
    guard let mode = usable.max(by: { ($0.width * $0.height, $0.pixelWidth) < ($1.width * $1.height, $1.pixelWidth) }) else {
        print("no mode up to \(width)x\(height)")
        break
    }
    var config: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&config)
    CGConfigureDisplayWithDisplayMode(config, display, mode, nil)
    let result = CGCompleteDisplayConfiguration(config, .forSession)
    print("set \(mode.width)x\(mode.height): \(result == .success ? "ok" : "error \(result.rawValue)")")

case "trusted":
    print(AXIsProcessTrusted() ? "trusted" : "not trusted")

case "arrange":
    guard arguments.count >= 6 else { fail("usage: arrange <pid> <x> <y> <width> <height>") }
    let app = application(pid(arguments[1]))
    guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { fail("no window") }
    var origin = CGPoint(x: Double(arguments[2]) ?? 0, y: Double(arguments[3]) ?? 0)
    var size = CGSize(width: Double(arguments[4]) ?? 0, height: Double(arguments[5]) ?? 0)
    AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &origin)!)
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
    print(frame(window).map { "\(Int($0.minX)),\(Int($0.minY)) \(Int($0.width))x\(Int($0.height))" } ?? "no frame")

case "tree":
    guard arguments.count >= 2 else { fail("usage: tree <pid>") }
    let app = application(pid(arguments[1]))
    var budget = 4000
    for window in (attribute(app, kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
        _ = walk(window, budget: &budget) { element, depth in
            let role = text(element, kAXRoleAttribute)
            let rect = frame(element).map { " [\(Int($0.minX)),\(Int($0.minY)) \(Int($0.width))x\(Int($0.height))]" } ?? ""
            let names = labels(element).map { $0.replacingOccurrences(of: "\n", with: " ").prefix(160) }.joined(separator: " | ")
            print(String(repeating: "  ", count: depth) + role + rect + (names.isEmpty ? "" : " " + names))
            return false
        }
    }

case "press":
    guard arguments.count >= 3 else { fail("usage: press <pid> <label prefix, or =label> [role prefix]") }
    let app = application(pid(arguments[1]))
    let needle = arguments[2]
    guard let target = find(app, needle, role: arguments.count >= 4 ? arguments[3] : nil) else {
        print("not found: \(needle)")
        exit(2)
    }
    var current: AXUIElement? = target
    while let element = current {
        if actions(element).contains(kAXPressAction as String), AXUIElementPerformAction(element, kAXPressAction as CFString) == .success {
            print("pressed \(text(element, kAXRoleAttribute)): \(labels(element).first ?? "")")
            exit(0)
        }
        current = attribute(element, kAXParentAttribute).map { $0 as! AXUIElement }
    }
    guard let rect = frame(target) else {
        print("no press action and no frame: \(needle)")
        exit(3)
    }
    click(CGPoint(x: rect.midX, y: rect.midY))
    print("clicked \(text(target, kAXRoleAttribute)) at \(Int(rect.midX)),\(Int(rect.midY))")

case "click":
    guard arguments.count >= 3 else { fail("usage: click <pid> <label prefix, or =label> [role prefix]") }
    guard let target = find(application(pid(arguments[1])), arguments[2], role: arguments.count >= 4 ? arguments[3] : nil), let rect = frame(target) else {
        print("not found: \(arguments[2])")
        exit(2)
    }
    click(CGPoint(x: rect.midX, y: rect.midY))
    print("clicked \(text(target, kAXRoleAttribute)) at \(Int(rect.midX)),\(Int(rect.midY))")

case "type":
    guard arguments.count >= 2 else { fail("usage: type <text>") }
    typeText(arguments[1])
    print("typed \(arguments[1].count) characters")

case "key":
    guard arguments.count >= 2 else { fail("usage: key <key> [shift|option|command|control, joined with +]") }
    guard let code = keyCodes[arguments[1]] else { fail("unknown key \(arguments[1])") }
    let modifiers: [String: CGEventFlags] = ["shift": .maskShift, "option": .maskAlternate, "command": .maskCommand, "control": .maskControl]
    var flags: CGEventFlags = []
    if arguments.count >= 3 {
        for name in arguments[2].split(separator: "+") {
            guard let flag = modifiers[String(name)] else { fail("unknown modifier \(name)") }
            flags.insert(flag)
        }
    }
    pressKey(code, flags: flags)
    print("key \(arguments.dropFirst().joined(separator: " "))")

case "clickat":
    guard arguments.count >= 4, let dx = Double(arguments[3]) else { fail("usage: clickat <pid> <label prefix> <dx from the left edge>") }
    guard let target = find(application(pid(arguments[1])), arguments[2]), let rect = frame(target) else {
        print("not found: \(arguments[2])")
        exit(2)
    }
    let point = CGPoint(x: rect.minX + dx, y: rect.midY)
    pointer(.mouseMoved, point)
    usleep(150_000)
    click(point)
    print("clicked \(text(target, kAXRoleAttribute)) at \(Int(point.x)),\(Int(point.y)) in [\(Int(rect.minX)),\(Int(rect.minY)) \(Int(rect.width))x\(Int(rect.height))]")

case "center":
    guard arguments.count >= 3 else { fail("usage: center <pid> <label prefix>") }
    guard let target = find(application(pid(arguments[1])), arguments[2]), let rect = frame(target) else {
        print("not found: \(arguments[2])")
        exit(2)
    }
    print("\(Int(rect.midX.rounded())) \(Int(rect.midY.rounded()))")

case "scroll":
    guard arguments.count >= 4, let lines = Int32(arguments[3]) else { fail("usage: scroll <pid> <label prefix> <lines, positive is down>") }
    guard let target = find(application(pid(arguments[1])), arguments[2]), let rect = frame(target) else {
        print("not found: \(arguments[2])")
        exit(2)
    }
    let point = CGPoint(x: rect.midX, y: rect.midY)
    pointer(.mouseMoved, point)
    usleep(200_000)
    for _ in 0..<abs(lines) {
        let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: lines > 0 ? -1 : 1, wheel2: 0, wheel3: 0)
        event?.location = point
        event?.post(tap: .cghidEventTap)
        usleep(40_000)
    }
    print("scrolled \(lines) lines at \(Int(point.x)),\(Int(point.y)) over \(text(target, kAXRoleAttribute))")

case "pointer":
    guard arguments.count >= 4, let x = Double(arguments[2]), let y = Double(arguments[3]) else { fail("usage: pointer move|down|drag|up|rightdown|rightup <x> <y>") }
    let types: [String: CGEventType] = ["move": .mouseMoved, "down": .leftMouseDown, "drag": .leftMouseDragged, "up": .leftMouseUp, "rightdown": .rightMouseDown, "rightup": .rightMouseUp]
    guard let type = types[arguments[1]] else { fail("unknown pointer event \(arguments[1])") }
    pointer(type, CGPoint(x: x, y: y))
    print("pointer \(arguments[1]) \(Int(x)),\(Int(y))")

case "jiggle":
    guard arguments.count >= 6, let x = Double(arguments[1]), let y = Double(arguments[2]), let dx = Double(arguments[3]), let dy = Double(arguments[4]), let ms = Double(arguments[5]) else { fail("usage: jiggle <x> <y> <dx> <dy> <ms>") }
    let started = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6
    var moves = 0
    while Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 - started < ms {
        let phase = Double(moves) * 0.37
        pointer(.mouseMoved, CGPoint(x: x + dx * sin(phase), y: y + dy * sin(phase * 1.7)))
        moves += 1
        usleep(8_000)
    }
    print("moved the pointer \(moves) times around \(Int(x)),\(Int(y))")

case "clicks":
    guard arguments.count >= 4, let x = Double(arguments[1]), let y = Double(arguments[2]), let count = Int(arguments[3]), count >= 1 else { fail("usage: clicks <x> <y> <count>") }
    clicks(CGPoint(x: x, y: y), count: count)
    print("clicked \(count) times at \(Int(x)),\(Int(y))")

case "wheel":
    guard arguments.count >= 4, let x = Double(arguments[1]), let y = Double(arguments[2]), let total = Int32(arguments[3]) else { fail("usage: wheel <x> <y> <pixels, positive scrolls up> [steps] [ms between steps]") }
    let steps = arguments.count > 4 ? max(1, Int32(arguments[4]) ?? 10) : 10
    let pause = arguments.count > 5 ? max(1, UInt32(arguments[5]) ?? 16) : 16
    let point = CGPoint(x: x, y: y)
    pointer(.mouseMoved, point)
    usleep(150_000)
    let started = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
    for _ in 0..<steps {
        let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: total / steps, wheel2: 0, wheel3: 0)
        event?.location = point
        event?.post(tap: .cghidEventTap)
        usleep(pause * 1000)
    }
    let ended = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
    print(String(format: "scrolled %d at %d,%d in %d steps from %.4f to %.4f", total, Int(x), Int(y), steps, started, ended))

case "frame":
    guard arguments.count >= 3 else { fail("usage: frame <pid> <label prefix>") }
    guard let target = find(application(pid(arguments[1])), arguments[2]), let rect = frame(target) else {
        print("not found: \(arguments[2])")
        exit(2)
    }
    print("\(Int(rect.minX.rounded())) \(Int(rect.minY.rounded())) \(Int(rect.width.rounded())) \(Int(rect.height.rounded())) \(text(target, kAXRoleAttribute))")

case "menu":
    guard arguments.count >= 3 else { fail("usage: menu <pid> <menu title>") }
    for line in menuItems(application(pid(arguments[1])), arguments[2]) {
        print(line)
    }

case "place":
    guard arguments.count >= 6 else { fail("usage: place <pid> <x> <y> <width> <height>") }
    let app = AXUIElementCreateApplication(pid(arguments[1]))
    AXUIElementSetMessagingTimeout(app, 5)
    guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { fail("no window") }
    var origin = CGPoint(x: Double(arguments[2]) ?? 0, y: Double(arguments[3]) ?? 0)
    var size = CGSize(width: Double(arguments[4]) ?? 0, height: Double(arguments[5]) ?? 0)
    AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &origin)!)
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
    print(frame(window).map { "\(Int($0.minX)),\(Int($0.minY)) \(Int($0.width))x\(Int($0.height))" } ?? "no frame")

case "offsets":
    guard arguments.count >= 4 else { fail("usage: offsets <pid> <window owner> <label prefix>...") }
    let app = application(pid(arguments[1]))
    guard let info = mainWindow(owner: arguments[2]) else { fail("no window") }
    let bounds = info[kCGWindowBounds as String] as? [String: Double] ?? [:]
    for needle in arguments.dropFirst(3) {
        guard let element = find(app, needle), let rect = frame(element) else {
            print("missing \(needle)")
            continue
        }
        print("\(Int(rect.midX - (bounds["X"] ?? 0))) \(Int(rect.midY - (bounds["Y"] ?? 0))) \(needle)")
    }

case "clickin":
    guard arguments.count >= 4, let dx = Double(arguments[2]), let dy = Double(arguments[3]) else { fail("usage: clickin <window owner> <dx> <dy>") }
    guard let info = mainWindow(owner: arguments[1]) else { fail("no window") }
    let bounds = info[kCGWindowBounds as String] as? [String: Double] ?? [:]
    let point = CGPoint(x: (bounds["X"] ?? 0) + dx, y: (bounds["Y"] ?? 0) + dy)
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(250_000)
    let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
    let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
    down?.post(tap: .cghidEventTap)
    let downAt = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
    usleep(80_000)
    up?.post(tap: .cghidEventTap)
    let upAt = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
    print(String(format: "clicked %d,%d down %.4f up %.4f", Int(point.x), Int(point.y), downAt, upAt))

case "ping":
    guard arguments.count >= 2 else { fail("usage: ping <pid> [seconds]") }
    let app = AXUIElementCreateApplication(pid(arguments[1]))
    AXUIElementSetMessagingTimeout(app, Float(arguments.count > 2 ? Double(arguments[2]) ?? 3 : 3))
    let started = Date()
    var value: AnyObject?
    let result = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value)
    let elapsed = Int(Date().timeIntervalSince(started) * 1000)
    if result == .success || result == .noValue {
        print("alive \(elapsed) ms")
    } else {
        print("no answer (AX error \(result.rawValue)) after \(elapsed) ms")
        exit(1)
    }

case "focused":
    guard arguments.count >= 2 else { fail("usage: focused <pid>: the role and labels of the app's focused element") }
    let app = application(pid(arguments[1]))
    var value: AnyObject?
    let result = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &value)
    if result == .noValue || (result == .success && value == nil) {
        print("none")
        exit(0)
    }
    guard result == .success, let found = value else {
        print("no answer (AX error \(result.rawValue))")
        exit(1)
    }
    let element = found as! AXUIElement
    let names = labels(element).map { $0.replacingOccurrences(of: "\n", with: " ").prefix(160) }.joined(separator: " | ")
    print(text(element, kAXRoleAttribute) + (names.isEmpty ? "" : " " + names))

case "axinsert":
    guard arguments.count >= 3 else { fail("usage: axinsert <pid> <text>: puts the text in place of the focused element's selection through accessibility, as dictation apps do") }
    let app = application(pid(arguments[1]))
    var value: AnyObject?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &value) == .success, let found = value else {
        print("no focused element")
        exit(2)
    }
    let element = found as! AXUIElement
    let result = AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, arguments[2] as CFString)
    if result == .success {
        print("inserted \(arguments[2].count) characters into \(text(element, kAXRoleAttribute))")
    } else {
        print("AX error \(result.rawValue) on \(text(element, kAXRoleAttribute))")
        exit(1)
    }

case "ocr":
    guard arguments.count >= 2 else { fail("usage: ocr <png>: the lines of text Vision reads in the picture") }
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, nil), let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("no image \(arguments[1])") }
    var errors: [String] = []
    var recognized: [String]? = nil
    for (level, cpu) in [(VNRequestTextRecognitionLevel.accurate, false), (.fast, false), (.accurate, true), (.fast, true)] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = level
        request.usesLanguageCorrection = false
        request.usesCPUOnly = cpu
        do {
            try VNImageRequestHandler(cgImage: picture, options: [:]).perform([request])
            recognized = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            break
        } catch {
            errors.append("\(level == .accurate ? "accurate" : "fast")\(cpu ? " cpu" : ""): \(error)")
        }
    }
    guard let lines = recognized else { fail("ocr failed: " + errors.joined(separator: "; ")) }
    for line in lines {
        print(line)
    }

case "caret":
    guard arguments.count >= 2 else { fail("usage: caret <pid>: the focused text area's frame, length, visible range and the bounds of its first and last character") }
    let app = application(pid(arguments[1]))
    var value: AnyObject?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &value) == .success, let found = value else {
        print("no focused element")
        exit(2)
    }
    let element = found as! AXUIElement
    func axValue(_ object: AnyObject?) -> AXValue? {
        guard let object, CFGetTypeID(object) == AXValueGetTypeID() else { return nil }
        return (object as! AXValue)
    }
    func describe(_ rect: CGRect) -> String { "\(Int(rect.minX.rounded())) \(Int(rect.minY.rounded())) \(Int(rect.width.rounded())) \(Int(rect.height.rounded()))" }
    func bounds(_ location: Int) -> String {
        var range = CFRange(location: location, length: 1)
        guard location >= 0, let parameter = AXValueCreate(.cfRange, &range) else { return "none" }
        var result: AnyObject?
        guard AXUIElementCopyParameterizedAttributeValue(element, kAXBoundsForRangeParameterizedAttribute as CFString, parameter, &result) == .success, let box = axValue(result) else { return "none" }
        var rect = CGRect.zero
        return AXValueGetValue(box, .cgRect, &rect) ? describe(rect) : "none"
    }
    let length = (attribute(element, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue ?? text(element, kAXValueAttribute).utf16.count
    var visible = "none"
    if let range = axValue(attribute(element, kAXVisibleCharacterRangeAttribute)) {
        var shown = CFRange()
        if AXValueGetValue(range, .cfRange, &shown) { visible = "\(shown.location) \(shown.length)" }
    }
    print("role \(text(element, kAXRoleAttribute)) frame \(frame(element).map(describe) ?? "none") length \(length) visible \(visible) first \(bounds(0)) last \(bounds(length - 1))")

case "insert":
    guard arguments.count >= 2 else { fail("usage: insert <text>: types the text 20 characters per key event, as an input method or dictation puts in a phrase") }
    let units: [UniChar] = Array(arguments[1].utf16)
    var start = 0
    while start < units.count {
        var end = min(start + 20, units.count)
        if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
        var chunk: [UniChar] = Array(units[start..<end])
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            event?.flags = []
            event?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
            event?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
        start = end
    }
    print("inserted \(arguments[1].count) characters")

case "sendwatch":
    guard arguments.count >= 3, let seconds = Double(arguments[2]) else { fail("usage: sendwatch <pid> <seconds>: presses Return, then asks the app for its focused window every 20 ms") }
    let app = AXUIElementCreateApplication(pid(arguments[1]))
    AXUIElementSetMessagingTimeout(app, 10)
    pressKey(36, flags: [])
    let start = Date()
    var worst = 0
    var slow = 0
    var stalled = 0
    var asks = 0
    var hung = false
    while Date().timeIntervalSince(start) < seconds {
        let asked = Date()
        var value: AnyObject?
        let result = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value)
        let took = Int(Date().timeIntervalSince(asked) * 1000)
        asks += 1
        worst = max(worst, took)
        if took > 100 { slow += 1 }
        if took > 250 { stalled += 1 }
        if result != .success && result != .noValue {
            hung = true
            break
        }
        usleep(20_000)
    }
    print("worst \(worst) ms, over 100 ms \(slow), over 250 ms \(stalled), asks \(asks)\(hung ? ", no answer" : "")")
    if hung { exit(1) }

case "copyfile":
    guard arguments.count >= 2 else { fail("usage: copyfile <path>") }
    let board = NSPasteboard.general
    board.clearContents()
    let url = URL(fileURLWithPath: arguments[1])
    let item = NSPasteboardItem()
    item.setString(url.absoluteString, forType: .fileURL)
    item.setPropertyList([url.path], forType: NSPasteboard.PasteboardType("NSFilenamesPboardType"))
    let written = board.writeObjects([item])
    print(written ? "copied \(url.lastPathComponent) (\((board.types ?? []).map(\.rawValue).joined(separator: ",")))" : "copy failed")

case "copyimage":
    guard arguments.count >= 4, let width = Int(arguments[1]), let height = Int(arguments[2]), let seed = Int(arguments[3]) else { fail("usage: copyimage <width> <height> <seed>") }
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("no context") }
    let hue = CGFloat(seed % 12) / 12
    context.setFillColor(NSColor(hue: hue, saturation: 0.6, brightness: 0.85, alpha: 1).cgColor)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.setFillColor(NSColor(white: 0.96, alpha: 1).cgColor)
    context.fill(CGRect(x: width / 8, y: height / 8, width: width * 3 / 4, height: height / 2))
    guard let image = context.makeImage() else { fail("no image") }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { fail("no destination") }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { fail("no png") }
    let board = NSPasteboard.general
    board.clearContents()
    print(board.setData(data as Data, forType: .png) ? "copied a \(width)x\(height) png, \(data.length) bytes" : "copy failed")

case "copygif":
    guard arguments.count >= 2, let data = FileManager.default.contents(atPath: arguments[1]) else { fail("usage: copygif <path to a gif>") }
    let board = NSPasteboard.general
    board.clearContents()
    print(board.setData(data, forType: NSPasteboard.PasteboardType(UTType.gif.identifier)) ? "copied a gif, \(data.count) bytes" : "copy failed")

case "vivid":
    guard arguments.count >= 6, let rx = Double(arguments[2]), let ry = Double(arguments[3]), let rw = Double(arguments[4]), rw > 0 else { fail("usage: vivid <png> x y w h: the share of strongly coloured pixels in a picture captured from that screen region, the middle of their span and the span in screen points") }
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, nil), let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("no image \(arguments[1])") }
    let width = picture.width
    let height = picture.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard drawn, width > 0, height > 0 else { fail("no context") }
    var count = 0
    var checked = 0
    var minX = width
    var maxX = -1
    var minY = height
    var maxY = -1
    for y in stride(from: 0, to: height, by: 2) {
        for x in stride(from: 0, to: width, by: 2) {
            checked += 1
            let at = (y * width + x) * 4
            let r = Int(pixels[at])
            let g = Int(pixels[at + 1])
            let b = Int(pixels[at + 2])
            let high = max(r, g, b)
            let low = min(r, g, b)
            guard high > 170, high - low > 150 else { continue }
            count += 1
            minX = min(minX, x)
            maxX = max(maxX, x)
            minY = min(minY, y)
            maxY = max(maxY, y)
        }
    }
    let share = Double(count) / Double(max(checked, 1))
    let scale = Double(width) / rw
    if count > 20 {
        let cx = Int((rx + Double(minX + maxX) / 2 / scale).rounded())
        let cy = Int((ry + Double(minY + maxY) / 2 / scale).rounded())
        let sx = Int((rx + Double(minX) / scale).rounded())
        let sy = Int((ry + Double(minY) / scale).rounded())
        print(String(format: "vivid %.3f at %d %d span %d %d %d %d", share, cx, cy, sx, sy, Int(Double(maxX - minX) / scale), Int(Double(maxY - minY) / scale)))
    } else {
        print(String(format: "none %.3f", share))
    }

case "diff":
    guard arguments.count >= 3 else { fail("usage: diff <png> <png>: the share of pixels that differ between two pictures of the same size") }
    func rgba(_ path: String) -> (Int, Int, [UInt8])? {
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        let width = picture.width
        let height = picture.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? (width, height, pixels) : nil
    }
    guard let first = rgba(arguments[1]), let second = rgba(arguments[2]) else { fail("no image") }
    guard first.0 == second.0, first.1 == second.1 else { fail("the pictures differ in size: \(first.0)x\(first.1) and \(second.0)x\(second.1)") }
    var changed = 0
    var checked = 0
    var at = 0
    while at + 3 < first.2.count {
        checked += 1
        let delta = abs(Int(first.2[at]) - Int(second.2[at])) + abs(Int(first.2[at + 1]) - Int(second.2[at + 1])) + abs(Int(first.2[at + 2]) - Int(second.2[at + 2]))
        if delta > 40 { changed += 1 }
        at += 4 * 5
    }
    print(String(format: "%.3f changed", Double(changed) / Double(max(checked, 1))))

case "color":
    guard arguments.count >= 2 else { fail("usage: color <png> [x y w h]: how much of the picture is the GIF's red and blue, named red, blue or other, and the median point of those pixels in screen points when the region it was captured from is given") }
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, nil), let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("no image \(arguments[1])") }
    let width = picture.width
    let height = picture.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard drawn, width > 0, height > 0 else { fail("no context") }
    func near(_ at: Int, _ r: Int, _ g: Int, _ b: Int) -> Bool {
        abs(Int(pixels[at]) - r) + abs(Int(pixels[at + 1]) - g) + abs(Int(pixels[at + 2]) - b) < 60
    }
    var red = 0
    var blue = 0
    var columns = [Int](repeating: 0, count: width)
    var rows = [Int](repeating: 0, count: height)
    for y in 0..<height {
        for x in 0..<width {
            let at = (y * width + x) * 4
            let isRed = near(at, 229, 72, 77)
            let isBlue = !isRed && near(at, 62, 99, 221)
            guard isRed || isBlue else { continue }
            if isRed { red += 1 } else { blue += 1 }
            columns[x] += 1
            rows[y] += 1
        }
    }
    func median(_ counts: [Int]) -> Int {
        var left = (red + blue) / 2
        for (index, count) in counts.enumerated() {
            left -= count
            if left < 0 { return index }
        }
        return counts.count - 1
    }
    let total = Double(width * height)
    let redShare = Double(red) / total
    let blueShare = Double(blue) / total
    let name = redShare >= 0.05 && redShare > blueShare * 4 ? "red" : (blueShare >= 0.05 && blueShare > redShare * 4 ? "blue" : "other")
    var line = String(format: "%@ red %.3f blue %.3f", name, redShare, blueShare)
    if arguments.count >= 6, let rx = Double(arguments[2]), let ry = Double(arguments[3]), let rw = Double(arguments[4]), rw > 0, red + blue > 0 {
        let scale = Double(width) / rw
        line += " at \(Int((rx + Double(median(columns)) / scale).rounded())) \(Int((ry + Double(median(rows)) / scale).rounded()))"
    }
    print(line)

case "frames":
    guard arguments.count >= 3 else { fail("usage: frames <pid> <label prefix, =label or *part of it>: the frame of every element with that label") }
    var budget = 4000
    _ = walk(application(pid(arguments[1])), budget: &budget) { element, _ in
        if labels(element).contains(where: { matches($0, arguments[2]) }), let rect = frame(element), rect.width > 0, rect.height > 0 {
            print("\(Int(rect.minX.rounded())) \(Int(rect.minY.rounded())) \(Int(rect.width.rounded())) \(Int(rect.height.rounded()))")
        }
        return false
    }

case "front":
    guard arguments.count >= 2 else { fail("usage: front <process name>: the frontmost app and whether that process has a window on screen") }
    let owner = arguments[1]
    let frontmost = NSWorkspace.shared.frontmostApplication
    let name = frontmost?.localizedName ?? "none"
    let window = mainWindow(owner: owner)
    let top = onScreenWindows().first { $0[kCGWindowLayer as String] as? Int == 0 }
    let topOwner = top?[kCGWindowOwnerName as String] as? String ?? "none"
    let visible = window.map { "window \(boundsText($0))" } ?? "no window"
    let state = name == owner && window != nil ? "front" : "away"
    print("\(state) · frontmost \(name) pid \(frontmost?.processIdentifier ?? 0) · top window \(topOwner) · \(owner) \(visible)")
    if state != "front" { exit(1) }

case "screen":
    guard let screen = NSScreen.screens.first else { fail("no screen") }
    let full = screen.frame
    let visible = screen.visibleFrame
    print("frame \(Int(full.minX)) \(Int(full.minY)) \(Int(full.width)) \(Int(full.height))")
    print("visible \(Int(visible.minX)) \(Int(visible.minY)) \(Int(visible.width)) \(Int(visible.height))")
    print("scale \(screen.backingScaleFactor) screens \(NSScreen.screens.count)")

case "hidpi":
    guard arguments.count >= 4, let width = Int(arguments[1]), let height = Int(arguments[2]), let seconds = Double(arguments[3]) else { fail("usage: hidpi <width> <height> <seconds>: a virtual 2x display of that size in points, made the main display, kept while this runs") }
    let physical = CGMainDisplayID()
    guard let id = virtualDisplay(width: width, height: height) else { fail("no virtual display") }
    var found = false
    for _ in 0..<50 {
        var count: UInt32 = 0
        CGGetOnlineDisplayList(0, nil, &count)
        var list = [CGDirectDisplayID](repeating: 0, count: Int(count))
        CGGetOnlineDisplayList(count, &list, &count)
        if list.contains(id) { found = true; break }
        usleep(100_000)
    }
    guard found else { fail("virtual display \(id) never came online") }
    let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
    let modes = (CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode]) ?? []
    print("modes " + modes.map { "\($0.width)x\($0.height)@\($0.pixelWidth)x\($0.pixelHeight)" }.joined(separator: " "))
    var config: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&config)
    if let best = modes.filter({ $0.width == width && $0.height == height && $0.pixelWidth == width * 2 }).first {
        CGConfigureDisplayWithDisplayMode(config, id, best, nil)
    }
    CGConfigureDisplayOrigin(config, id, 0, 0)
    CGConfigureDisplayOrigin(config, physical, Int32(width), 0)
    let result = CGCompleteDisplayConfiguration(config, .forSession)
    if let current = CGDisplayCopyDisplayMode(id) {
        print("ready \(id) main \(CGMainDisplayID() == id) \(current.width)x\(current.height) pixels \(current.pixelWidth)x\(current.pixelHeight) config \(result == .success ? "ok" : "error \(result.rawValue)")")
    }
    fflush(stdout)
    RunLoop.main.run(until: Date().addingTimeInterval(seconds))

case "fit":
    guard arguments.count >= 2 else { fail("usage: fit <pid> [label prefix]...: the window and those elements against the screen's visible frame") }
    let app = application(pid(arguments[1]))
    guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first, let box = frame(window) else {
        print("no window")
        exit(2)
    }
    let primary = NSScreen.screens.first?.frame.height ?? 0
    func flipped(_ rect: NSRect) -> CGRect { CGRect(x: rect.minX, y: primary - rect.maxY, width: rect.width, height: rect.height) }
    let screen = NSScreen.screens.first(where: { flipped($0.frame).intersects(box) }) ?? NSScreen.screens.first
    guard let screen else { fail("no screen") }
    let visible = flipped(screen.visibleFrame)
    func describe(_ rect: CGRect) -> String { "\(Int(rect.minX.rounded())),\(Int(rect.minY.rounded())) \(Int(rect.width.rounded()))x\(Int(rect.height.rounded()))" }
    func outside(_ inner: CGRect, _ outer: CGRect) -> String? {
        let parts = [("left", outer.minX - inner.minX), ("top", outer.minY - inner.minY), ("right", inner.maxX - outer.maxX), ("bottom", inner.maxY - outer.maxY)]
            .filter { $0.1 > 1.5 }
            .map { "\($0.0) by \(Int($0.1.rounded()))" }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }
    print("screen \(describe(flipped(screen.frame)))")
    print("visible \(describe(visible))")
    print("window \(describe(box))")
    var problems: [String] = []
    if let beyond = outside(box, visible) { problems.append("the window is past the visible frame (\(beyond))") }
    var budget = 400
    _ = walk(window, budget: &budget) { element, depth in
        guard depth >= 1, depth <= 3, text(element, kAXRoleAttribute) == "AXGroup", let rect = frame(element), rect.width > 0, rect.height > 0 else { return false }
        if let beyond = outside(rect, box) { problems.append("a group at depth \(depth) \(describe(rect)) is past the window (\(beyond))") }
        return false
    }
    for needle in arguments.dropFirst(2) {
        guard let element = find(window, needle), let rect = frame(element) else {
            print("missing \(needle)")
            problems.append("\(needle) not found")
            continue
        }
        print("element \(describe(rect)) \(needle)")
        if let beyond = outside(rect, box) { problems.append("\(needle) is past the window (\(beyond))") }
        else if let beyond = outside(rect, visible) { problems.append("\(needle) is past the visible frame (\(beyond))") }
    }
    print(problems.isEmpty ? "fits" : "overflow: " + problems.joined(separator: "; "))

default:
    fail("usage: mac-snapshot-tool window|windows|front|display|screen|fit|hidpi|trusted|arrange|place|tree|press|click|clickat|clicks|center|frame|frames|pointer|scroll|wheel|menu|offsets|clickin|type|key|ping|sendwatch|axinsert|insert|caret|ocr|copyfile|copyimage|copygif|color|vivid|diff")
}
