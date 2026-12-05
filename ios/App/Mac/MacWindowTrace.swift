#if targetEnvironment(macCatalyst)
import UIKit
import ObjectiveC

enum MacWindowTrace {
    static let enabled: Bool = UserDefaults.standard.bool(forKey: "crew.debug.windowTrace")
    private static var last: String = ""
    private static var started: Bool = false

    static func appKitWindows() -> String {
        guard let cls: AnyClass = NSClassFromString("NSApplication") else { return "no NSApplication" }
        let selector: Selector = NSSelectorFromString("sharedApplication")
        guard let method = class_getClassMethod(cls, selector) else { return "no sharedApplication" }
        typealias Getter = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let getter: Getter = unsafeBitCast(method_getImplementation(method), to: Getter.self)
        guard let app = getter(cls, selector).takeUnretainedValue() as? NSObject, let windows = app.value(forKey: "windows") as? [NSObject] else { return "no windows" }
        return windows.map { (window: NSObject) -> String in
            let frame: CGRect = (window.value(forKey: "frame") as? NSValue)?.cgRectValue ?? .zero
            let minimum: CGSize = (window.value(forKey: "minSize") as? NSValue)?.cgSizeValue ?? .zero
            let shown: Bool = (window.value(forKey: "visible") as? Bool) ?? false
            var line: String = "ns[\(String(describing: type(of: window))) frame=\(NSCoder.string(for: frame)) min=\(NSCoder.string(for: minimum)) shown=\(shown)"
            if let screen = window.value(forKey: "screen") as? NSObject {
                let full: CGRect = (screen.value(forKey: "frame") as? NSValue)?.cgRectValue ?? .zero
                let visible: CGRect = (screen.value(forKey: "visibleFrame") as? NSValue)?.cgRectValue ?? .zero
                line += " screen=\(NSCoder.string(for: full)) visible=\(NSCoder.string(for: visible))"
            }
            return line + "]"
        }.joined(separator: " ")
    }

    static func log(_ tag: String, _ window: UIWindow?, force: Bool = false) {
        guard enabled, let window else { return }
        var parts: [String] = ["window=\(NSCoder.string(for: window.bounds))", "safe=\(NSCoder.string(for: window.safeAreaInsets))"]
        if let host = window.rootViewController?.view {
            parts.append("hostBounds=\(NSCoder.string(for: host.bounds))")
            parts.append("hostCenter=\(NSCoder.string(for: host.center))")
            parts.append("hostScale=\(host.transform.a)")
            parts.append("hostFrame=\(NSCoder.string(for: host.frame))")
            parts.append("hostSafe=\(NSCoder.string(for: host.safeAreaInsets))")
            let zoom: CGFloat = host.transform.a
            let fits: Bool = abs(host.frame.minX) < 1 && abs(host.frame.minY) < 1 && abs(host.frame.width - window.bounds.width) < 1 && abs(host.frame.height - window.bounds.height) < 1 && abs(host.bounds.width * zoom - window.bounds.width) < 1
            parts.append(fits ? "fits" : "MISMATCH")
        }
        if let scene = window.windowScene {
            parts.append("screen=\(NSCoder.string(for: scene.screen.bounds))")
            parts.append("screenScale=\(scene.screen.scale)")
            if let limits = scene.sizeRestrictions {
                parts.append("min=\(NSCoder.string(for: limits.minimumSize)) max=\(NSCoder.string(for: limits.maximumSize))")
            }
            parts.append("state=\(scene.activationState.rawValue)")
        }
        parts.append(appKitWindows())
        let line: String = parts.joined(separator: " ")
        guard force || line != last else { return }
        last = line
        NSLog("CREWWIN %@ %@", tag, line)
    }

    static func start(_ window: UIWindow) {
        guard enabled, !started else { return }
        started = true
        log("start", window, force: true)
        let before: Double = UserDefaults.standard.double(forKey: "crew.debug.stallBefore")
        if before > 0 {
            Thread.sleep(forTimeInterval: before)
            log("stalled-before", window, force: true)
        }
        let after: Double = UserDefaults.standard.double(forKey: "crew.debug.stallAfter")
        if after > 0 {
            DispatchQueue.main.async { [weak window] in
                Thread.sleep(forTimeInterval: after)
                log("stalled-after", window, force: true)
            }
        }
        var ticks: Int = 0
        Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak window] (timer: Timer) in
            ticks += 1
            log("tick\(ticks)", window)
            if ticks > 150 { timer.invalidate() }
        }
        let center: NotificationCenter = NotificationCenter.default
        for name in [UIScene.didActivateNotification, UIScene.willEnterForegroundNotification, UIScene.didEnterBackgroundNotification, UIScene.willDeactivateNotification, UIWindow.didBecomeKeyNotification, UIWindow.didResignKeyNotification] {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak window] (note: Notification) in
                log(note.name.rawValue, window, force: true)
            }
        }
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak window] (_: Timer) in
            log("slow", window)
        }
    }
}
#endif
