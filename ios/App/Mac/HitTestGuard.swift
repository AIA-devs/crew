#if targetEnvironment(macCatalyst)
import UIKit
import ObjectiveC

enum HitTestGuard {
    typealias ContextCall = @convention(c) (UnsafeMutableRawPointer, Selector, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?
    typealias HitCall = @convention(c) (UnsafeMutableRawPointer, Selector, CGPoint, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?

    static let contextSelector: Selector = NSSelectorFromString("_hitTestWithContext:")
    static let hitSelector: Selector = #selector(UIView.hitTest(_:with:))
    static let maxLogs: Int = 5

    nonisolated(unsafe) private static var enabled: Bool = true
    nonisolated(unsafe) private static var originalContext: IMP?
    nonisolated(unsafe) private static var originalHit: IMP?
    nonisolated(unsafe) private static var contextGuard: IMP?
    nonisolated(unsafe) private static var hitGuard: IMP?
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

    static func cover(_ window: UIWindow) {
        #if DEBUG
        if UserDefaults.standard.object(forKey: "crewHitGuard") != nil && !UserDefaults.standard.bool(forKey: "crewHitGuard") {
            enabled = false
        }
        #endif
        guard enabled else { return }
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
        guard !covered.isEmpty, covered.count + shared != reported, reports < maxLogs else { return }
        reported = covered.count + shared
        reports += 1
        AppHealth.shared.log("hit-guard", "on: \(covered.count) hosting view classes patched, \(shared) more share the patched method · \(covered.prefix(3).joined(separator: ", "))")
    }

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
            defer {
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
#endif
#endif
