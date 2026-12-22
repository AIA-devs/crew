#if targetEnvironment(macCatalyst)
import UIKit
import ObjectiveC
import CrewKit

enum MacAppKit {
    private static func get(_ object: NSObject, _ key: String, selector: String? = nil) -> Any? {
        guard object.responds(to: NSSelectorFromString(selector ?? key)) else { return nil }
        return object.value(forKey: key)
    }

    private static func rect(_ object: NSObject, _ key: String) -> CGRect? {
        (get(object, key) as? NSValue)?.cgRectValue
    }

    static func application() -> NSObject? {
        guard let type: AnyClass = NSClassFromString("NSApplication") else { return nil }
        let selector: Selector = NSSelectorFromString("sharedApplication")
        guard let method = class_getClassMethod(type, selector) else { return nil }
        typealias Getter = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        let getter: Getter = unsafeBitCast(method_getImplementation(method), to: Getter.self)
        return getter(type, selector).takeUnretainedValue() as? NSObject
    }

    static func windows() -> [NSObject] {
        guard let application = application(), let windows = get(application, "windows") as? [NSObject] else { return [] }
        let visible: [NSObject] = windows.filter { (window: NSObject) -> Bool in
            (get(window, "visible", selector: "isVisible") as? Bool) == true
        }
        let scenes: [NSObject] = visible.filter { (window: NSObject) -> Bool in
            String(describing: type(of: window)).contains("UINSWindow")
        }
        return scenes.isEmpty ? visible : scenes
    }

    static func fill(_ geometry: inout WindowGeometry) {
        let shown: [NSObject] = windows()
        geometry.windows = shown.count
        guard let window = shown.max(by: { (a: NSObject, b: NSObject) -> Bool in
            (rect(a, "frame")?.width ?? 0) < (rect(b, "frame")?.width ?? 0)
        }) else { return }
        geometry.nsFrame = rect(window, "frame")
        if let content = get(window, "contentView") as? NSObject {
            geometry.nsContent = rect(content, "bounds")?.size
        }
        if let mask = get(window, "styleMask") as? NSNumber {
            geometry.fullScreen = mask.uintValue & (1 << 14) != 0
        }
        if let screen = get(window, "screen") as? NSObject {
            geometry.nsScreen = rect(screen, "frame")
            geometry.nsVisible = rect(screen, "visibleFrame")
            geometry.nsBacking = (get(screen, "backingScaleFactor") as? NSNumber)?.doubleValue
        }
    }
}

@MainActor
final class MacWindowDiag {
    static let shared: MacWindowDiag = MacWindowDiag()
    static let spacing: Double = 0.5

    private weak var anchor: MacZoomAnchor?
    private var attached: Bool = false
    private var lastKey: String = ""
    private var lastProblems: [String] = []
    private var lastAt: Double = 0
    private var trailing: String? = nil
    private var resizing: Bool = false
    private var resizeAt: Double = 0
    private var launched: Bool = false
    private var lastMove: Double = 0
    private var moves: Int = 0
    private var lastTick: Date = Date()
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []

    var isResizing: Bool {
        resizing
    }

    private func uptime() -> Double {
        ProcessInfo.processInfo.systemUptime
    }

    func attach(_ anchor: MacZoomAnchor) {
        self.anchor = anchor
        guard !attached else { return }
        attached = true
        let center: NotificationCenter = NotificationCenter.default
        let reasons: [(String, String)] = [
            ("NSApplicationDidChangeScreenParametersNotification", "screens-changed"),
            ("NSWindowDidChangeScreenNotification", "window-screen"),
            ("NSWindowDidChangeBackingPropertiesNotification", "backing"),
            ("NSWindowDidEnterFullScreenNotification", "full-screen-on"),
            ("NSWindowDidExitFullScreenNotification", "full-screen-off"),
            ("NSWindowDidMiniaturizeNotification", "minimised"),
            ("NSWindowDidDeminiaturizeNotification", "restored"),
            ("NSApplicationDidUnhideNotification", "unhidden"),
            ("NSWindowDidEndLiveResizeNotification", "resize-end"),
        ]
        for (name, reason) in reasons {
            observers.append(center.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { [weak self] (_: Notification) in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if reason == "resize-end" {
                        self.resizing = false
                    } else {
                        AppHealth.shared.crumb(reason)
                    }
                    self.note(reason)
                }
            })
        }
        observers.append(center.addObserver(forName: Notification.Name("NSWindowWillStartLiveResizeNotification"), object: nil, queue: .main) { [weak self] (_: Notification) in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.resizing = true
                self.resizeAt = self.uptime()
                AppHealth.shared.crumb("resize")
            }
        })
        let scenes: [(Notification.Name, String)] = [
            (UIScene.didActivateNotification, "activated"),
            (UIScene.willDeactivateNotification, "deactivated"),
            (UIScene.didEnterBackgroundNotification, "scene-background"),
            (UIScene.willEnterForegroundNotification, "scene-foreground"),
        ]
        for (name, reason) in scenes {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] (_: Notification) in
                MainActor.assumeIsolated {
                    self?.note(reason)
                }
            })
        }
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] (_: Timer) in
            MainActor.assumeIsolated {
                self?.tick()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            MainActor.assumeIsolated {
                self?.note("settled", force: true)
            }
        }
    }

    private func tick() {
        let now: Date = Date()
        let gap: Double = now.timeIntervalSince(lastTick)
        lastTick = now
        if resizing && uptime() - resizeAt > 30 {
            resizing = false
        }
        if gap > 60 {
            AppHealth.shared.crumb("woke after \(AppDiagText.duration(gap))")
            AppHealth.shared.woke()
            note("after-sleep", force: true)
            return
        }
        note("check")
    }

    func applied(_ reason: String) {
        guard launched else {
            launched = true
            note("launch", force: true)
            return
        }
        note(reason)
    }

    func rootMoved() {
        guard !resizing, let geometry = current() else { return }
        let problems: [String] = geometry.problems
        guard !problems.isEmpty else { return }
        let now: Double = uptime()
        moves += 1
        guard now - lastMove >= 2 else { return }
        lastMove = now
        let count: Int = moves
        moves = 0
        emit(count > 1 ? "root-moved (\(count) times)" : "root-moved", geometry, problems)
    }

    private func current() -> WindowGeometry? {
        guard let anchor, let window = anchor.window, let host = window.rootViewController?.view else { return nil }
        let scene: UIWindowScene? = window.windowScene
        var geometry: WindowGeometry = WindowGeometry(
            zoom: Double(anchor.zoom),
            window: window.bounds.size,
            safeTop: Double(window.safeAreaInsets.top),
            rootFrame: host.frame,
            rootBounds: host.bounds.size,
            rootScale: Double(host.transform.a),
            screen: scene?.screen.bounds.size ?? .zero,
            screenScale: Double(scene?.screen.scale ?? 0),
            state: MacWindowDiag.stateName(scene?.activationState),
            minimum: scene?.sizeRestrictions?.minimumSize,
            inside: MacWindowDiag.inside(host)
        )
        MacAppKit.fill(&geometry)
        return geometry
    }

    private static func inside(_ host: UIView) -> CGRect? {
        let frames: [CGRect] = host.subviews.map(\.frame).filter { $0.width >= 120 && $0.height >= 120 }
        guard let first = frames.first else { return nil }
        return frames.dropFirst().reduce(first) { $0.union($1) }
    }

    private static func stateName(_ state: UIScene.ActivationState?) -> String {
        guard let state else { return "no scene" }
        switch state {
        case .foregroundActive: return "active"
        case .foregroundInactive: return "inactive"
        case .background: return "background"
        case .unattached: return "unattached"
        @unknown default: return "unknown"
        }
    }

    func note(_ reason: String, force: Bool = false, tries: Int = 0) {
        if resizing && !force { return }
        if tries < 5, anchor?.window?.rootViewController?.view.layer.needsLayout() == true {
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    self?.note(reason, force: force, tries: tries + 1)
                }
            }
            return
        }
        guard let geometry = current() else { return }
        let problems: [String] = geometry.problems
        if !force && geometry.key == lastKey && problems == lastProblems { return }
        let now: Double = uptime()
        if !force && now - lastAt < MacWindowDiag.spacing {
            let waiting: Bool = trailing != nil
            trailing = reason
            if !waiting {
                DispatchQueue.main.asyncAfter(deadline: .now() + (MacWindowDiag.spacing - (now - lastAt))) { [weak self] in
                    MainActor.assumeIsolated {
                        guard let self, let reason = self.trailing else { return }
                        self.trailing = nil
                        self.note(reason)
                    }
                }
            }
            return
        }
        emit(reason, geometry, problems)
    }

    private func emit(_ reason: String, _ geometry: WindowGeometry, _ problems: [String]) {
        lastKey = geometry.key
        lastProblems = problems
        lastAt = uptime()
        let verdict: String = problems.isEmpty ? "fits" : "MISMATCH"
        var lines: [String] = ["\(reason) · \(verdict) · \(geometry.line)"]
        lines.append(contentsOf: problems)
        AppHealth.shared.log("win", lines.joined(separator: "\n"))
        AppHealth.shared.setLastWin("\(verdict) · \(geometry.line)")
    }
}
#endif
