#if targetEnvironment(macCatalyst)
import UIKit
import ObjectiveC

enum HitTestGuard {
    typealias ContextCall = @convention(c) (UnsafeMutableRawPointer, Selector, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?
    typealias HitCall = @convention(c) (UnsafeMutableRawPointer, Selector, CGPoint, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?
    typealias MoveCall = @convention(c) (UnsafeMutableRawPointer, Selector) -> Void

    static let contextSelector: Selector = NSSelectorFromString("_hitTestWithContext:")
    static let hitSelector: Selector = #selector(UIView.hitTest(_:with:))
    static let moveSelector: Selector = #selector(UIView.didMoveToWindow)
    static let maxLogs: Int = 5

    nonisolated(unsafe) private static var enabled: Bool = true
    nonisolated(unsafe) private static var originalContext: IMP?
    nonisolated(unsafe) private static var originalHit: IMP?
    nonisolated(unsafe) private static var contextGuard: IMP?
    nonisolated(unsafe) private static var hitGuard: IMP?
    nonisolated(unsafe) private static var originalMove: IMP?
    nonisolated(unsafe) private static var seen: Set<ObjectIdentifier> = []
    nonisolated(unsafe) private static var inside: [UInt: Int] = [:]
    nonisolated(unsafe) private static var covered: [String] = []
    nonisolated(unsafe) private static var shared: Int = 0
    nonisolated(unsafe) private static var reported: Int = 0
    nonisolated(unsafe) private static var reports: Int = 0
    nonisolated(unsafe) private static var nestedLogs: Int = 0
    nonisolated(unsafe) private static var nilLogs: Int = 0
    nonisolated(unsafe) private(set) static var nested: Int = 0
    nonisolated(unsafe) private(set) static var caught: Int = 0
    nonisolated(unsafe) private(set) static var running: Int = 0
    nonisolated(unsafe) private(set) static var hits: Int = 0

    static func cover(_ window: UIWindow) {
        #if DEBUG
        if UserDefaults.standard.object(forKey: "crewHitGuard") != nil && !UserDefaults.standard.bool(forKey: "crewHitGuard") {
            enabled = false
        }
        #endif
        guard enabled else { return }
        #if DEBUG
        watchWindows()
        #endif
        var stack: [UIView] = [window]
        if let root = window.rootViewController?.view {
            stack.append(root)
        }
        var visited: Int = 0
        while let view = stack.popLast(), visited < 20_000 {
            visited += 1
            patch(type(of: view))
            stack.append(contentsOf: view.subviews)
        }
        report()
    }

    private static func report() {
        guard !covered.isEmpty, covered.count + shared != reported, reports < maxLogs else { return }
        reported = covered.count + shared
        reports += 1
        AppHealth.shared.log("hit-guard", "on: \(covered.count) hosting view classes patched, \(shared) more share the patched method · \(covered.prefix(3).joined(separator: ", "))")
    }

    #if DEBUG
    private static func watchWindows() {
        guard originalMove == nil, let method = class_getInstanceMethod(UIView.self, moveSelector) else { return }
        let original: IMP = method_getImplementation(method)
        originalMove = original
        let block: @convention(block) (UnsafeMutableRawPointer) -> Void = { (view: UnsafeMutableRawPointer) in
            unsafeBitCast(original, to: MoveCall.self)(view, HitTestGuard.moveSelector)
            HitTestGuard.moved(view)
        }
        method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func moved(_ pointer: UnsafeMutableRawPointer) {
        HitTestProbe.moved(pointer)
        let object: AnyObject = Unmanaged<AnyObject>.fromOpaque(pointer).takeUnretainedValue()
        let cls: AnyClass = type(of: object)
        guard !seen.contains(ObjectIdentifier(cls)) else { return }
        patch(cls)
        report()
    }
    #endif

    private static func patch(_ cls: AnyClass) {
        let id: ObjectIdentifier = ObjectIdentifier(cls)
        guard !seen.contains(id) else { return }
        seen.insert(id)
        guard let method = class_getInstanceMethod(cls, contextSelector), let base = class_getInstanceMethod(UIView.self, contextSelector) else { return }
        let current: IMP = method_getImplementation(method)
        if let contextGuard, current == contextGuard {
            shared += 1
            return
        }
        guard current != method_getImplementation(base) else { return }
        let name: String = NSStringFromClass(cls)
        if let originalContext {
            guard current == originalContext else { return }
        } else {
            guard name.contains("_UIHostingView") else { return }
            originalContext = current
            contextGuard = makeContextGuard()
        }
        guard let contextGuard else { return }
        method_setImplementation(method, contextGuard)
        covered.append(String(name.prefix(60)))
        guard let hit = class_getInstanceMethod(cls, hitSelector), let viewHit = class_getInstanceMethod(UIView.self, hitSelector) else { return }
        let currentHit: IMP = method_getImplementation(hit)
        if let hitGuard, currentHit == hitGuard { return }
        guard currentHit != method_getImplementation(viewHit) else { return }
        if let originalHit {
            guard currentHit == originalHit else { return }
        } else {
            originalHit = currentHit
            hitGuard = makeHitGuard()
        }
        if let hitGuard {
            method_setImplementation(hit, hitGuard)
        }
    }

    private static func makeContextGuard() -> IMP {
        let block: @convention(block) (UnsafeMutableRawPointer, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? = { (view: UnsafeMutableRawPointer, context: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? in
            guard let context else {
                HitTestGuard.caughtNil(view)
                return nil
            }
            guard let original = HitTestGuard.originalContext else { return nil }
            return unsafeBitCast(original, to: ContextCall.self)(view, HitTestGuard.contextSelector, context)
        }
        return imp_implementationWithBlock(block)
    }

    private static func makeHitGuard() -> IMP {
        let block: @convention(block) (UnsafeMutableRawPointer, CGPoint, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? = { (view: UnsafeMutableRawPointer, point: CGPoint, event: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? in
            let key: UInt = UInt(bitPattern: view)
            let depth: Int = HitTestGuard.inside[key] ?? 0
            if depth > 0 {
                HitTestGuard.reentered(view, event: event)
            }
            HitTestGuard.inside[key] = depth + 1
            #if DEBUG
            HitTestGuard.running += 1
            HitTestGuard.hits += 1
            #endif
            defer {
                #if DEBUG
                HitTestGuard.running -= 1
                #endif
                if depth == 0 {
                    HitTestGuard.inside.removeValue(forKey: key)
                } else {
                    HitTestGuard.inside[key] = depth
                }
            }
            guard let original = HitTestGuard.originalHit else { return nil }
            return unsafeBitCast(original, to: HitCall.self)(view, HitTestGuard.hitSelector, point, event)
        }
        return imp_implementationWithBlock(block)
    }

    private static func describe(_ pointer: UnsafeMutableRawPointer) -> String {
        let object: AnyObject = Unmanaged<AnyObject>.fromOpaque(pointer).takeUnretainedValue()
        return String(NSStringFromClass(type(of: object)).prefix(80))
    }

    private static func eventText(_ pointer: UnsafeMutableRawPointer?) -> String {
        guard let pointer else { return "no event" }
        let event: UIEvent? = Unmanaged<AnyObject>.fromOpaque(pointer).takeUnretainedValue() as? UIEvent
        guard let event else { return "event ?" }
        return "event type \(event.type.rawValue)"
    }

    private static func stack(skip: Int) -> String {
        let addresses: [UInt64] = Thread.callStackReturnAddresses.dropFirst(skip).prefix(90).map { UInt64($0.uintValue) }
        return StackSampler.describe(addresses).joined(separator: "\n")
    }

    private static func reentered(_ view: UnsafeMutableRawPointer, event: UnsafeMutableRawPointer?) {
        nested += 1
        AppHealth.shared.crumb("hit test nested")
        guard nestedLogs < maxLogs else { return }
        nestedLogs += 1
        AppHealth.shared.log("hit-nested", "a second hit test started inside the hit test of \(describe(view)) · \(eventText(event)) · nested \(nested) times this launch\n\(stack(skip: 2))")
    }

    private static func caughtNil(_ view: UnsafeMutableRawPointer) {
        caught += 1
        AppHealth.shared.crumb("hit test without context")
        guard nilLogs < maxLogs else { return }
        nilLogs += 1
        AppHealth.shared.log("hit-nil", "UIKit asked \(describe(view)) for its gesture container without a hit test context; answered none instead of crashing · \(caught) times this launch, \(nested) nested hit tests\n\(stack(skip: 2))")
    }
}

#if DEBUG
enum HitTestHooks {
    static func arm(_ window: UIWindow) {
        let after: Double = UserDefaults.standard.double(forKey: "crewHitNilAfter")
        guard after > 0 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak window] in
            guard let window else { return }
            var stack: [UIView] = [window]
            var hosts: [UIView] = []
            while let view = stack.popLast() {
                if NSStringFromClass(type(of: view)).contains("_UIHostingView") {
                    hosts.append(view)
                }
                stack.append(contentsOf: view.subviews)
            }
            AppHealth.shared.log("hit-hook", "asking \(hosts.count) hosting views for their gesture container without a context")
            for host in hosts where host.responds(to: HitTestGuard.contextSelector) {
                _ = host.perform(HitTestGuard.contextSelector, with: nil)
            }
            AppHealth.shared.log("hit-hook", "alive after \(hosts.count) calls without a context")
        }
    }
}

enum HitTestProbe {
    typealias HoverCall = @convention(c) (UnsafeMutableRawPointer, Selector, UnsafeMutableRawPointer?, Bool) -> Void

    static let maxLogs: Int = 5

    nonisolated(unsafe) private static var armed: Bool = false
    nonisolated(unsafe) private static var changes: Int = 0
    nonisolated(unsafe) private static var hovers: Int = 0
    nonisolated(unsafe) private static var moves: Int = 0
    nonisolated(unsafe) private static var updates: Int = 0
    nonisolated(unsafe) private static var changeLogs: Int = 0
    nonisolated(unsafe) private static var hoverLogs: Int = 0
    nonisolated(unsafe) private static var said: String = ""

    static func arm() {
        guard !armed, UserDefaults.standard.bool(forKey: "crewHitProbe") else { return }
        armed = true
        let hoverSelector: Selector = NSSelectorFromString("_setNeedsUpdateForWindow:forcingHitTest:")
        if let hoverClass = NSClassFromString("UIHoverEvent"), let method = class_getInstanceMethod(hoverClass, hoverSelector) {
            let original: IMP = method_getImplementation(method)
            let block: @convention(block) (UnsafeMutableRawPointer, UnsafeMutableRawPointer?, Bool) -> Void = { (event: UnsafeMutableRawPointer, window: UnsafeMutableRawPointer?, forcing: Bool) in
                HitTestProbe.updates += 1
                if HitTestGuard.running > 0 {
                    HitTestProbe.hoverUpdate(forcing)
                }
                unsafeBitCast(original, to: HoverCall.self)(event, hoverSelector, window, forcing)
            }
            method_setImplementation(method, imp_implementationWithBlock(block))
        }
        AppHealth.shared.log("hit-probe", "armed: view moves and hover updates inside hosting view hit tests go to the log")
        Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { (_: Timer) in
            let text: String = "\(HitTestGuard.hits) hosting view hit tests, \(HitTestGuard.nested) nested, \(HitTestGuard.caught) without a context, \(HitTestProbe.changes) of \(HitTestProbe.moves) view moves and \(HitTestProbe.hovers) of \(HitTestProbe.updates) hover updates inside them"
            guard text != HitTestProbe.said else { return }
            HitTestProbe.said = text
            AppHealth.shared.log("hit-probe", text)
        }
    }

    static func moved(_ pointer: UnsafeMutableRawPointer) {
        guard armed else { return }
        moves += 1
        guard HitTestGuard.running > 0 else { return }
        changes += 1
        guard changeLogs < maxLogs else { return }
        changeLogs += 1
        let view: UIView = Unmanaged<UIView>.fromOpaque(pointer).takeUnretainedValue()
        let entered: Bool = MainActor.assumeIsolated { view.window != nil }
        let name: String = String(NSStringFromClass(type(of: view)).prefix(80))
        AppHealth.shared.log("hit-change", "\(name) \(entered ? "entered" : "left") the window inside a hosting view hit test · \(changes) this launch\n\(stack())")
    }

    private static func hoverUpdate(_ forcing: Bool) {
        hovers += 1
        guard hoverLogs < maxLogs else { return }
        hoverLogs += 1
        AppHealth.shared.log("hit-hover-update", "UIKit asked for a hover update\(forcing ? ", forcing a hit test," : "") inside a hosting view hit test · \(hovers) this launch\n\(stack())")
    }

    private static func stack() -> String {
        let addresses: [UInt64] = Thread.callStackReturnAddresses.dropFirst(2).prefix(90).map { UInt64($0.uintValue) }
        return StackSampler.describe(addresses).joined(separator: "\n")
    }
}
#endif
#endif
