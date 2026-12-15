#if targetEnvironment(macCatalyst)
import UIKit
import SwiftUI
import ObjectiveC

enum GraphUpdate {
    typealias Current = @convention(c) () -> UInt32

    nonisolated(unsafe) private static var current: Current?
    nonisolated(unsafe) private static var none: UInt32 = 2
    nonisolated(unsafe) private static var looked: Bool = false

    static func look() {
        guard !looked else { return }
        looked = true
        let everywhere: UnsafeMutableRawPointer? = UnsafeMutableRawPointer(bitPattern: -2)
        guard let symbol = dlsym(everywhere, "AGGraphGetCurrentAttribute") else { return }
        if let value = dlsym(everywhere, "AGAttributeNil") {
            none = value.load(as: UInt32.self)
        }
        let found: Current = unsafeBitCast(symbol, to: Current.self)
        current = found
        DispatchQueue.main.async {
            GraphUpdate.none = found()
        }
    }

    static var running: Bool {
        guard let current else { return false }
        return current() != none
    }

    static var text: String {
        current == nil ? "no SwiftUI update check (AGGraphGetCurrentAttribute not found)" : "SwiftUI update check on"
    }
}

enum HitTestGuard {
    typealias ContextCall = @convention(c) (UnsafeMutableRawPointer, Selector, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?
    typealias HitCall = @convention(c) (UnsafeMutableRawPointer, Selector, CGPoint, UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer?
    typealias MoveCall = @convention(c) (UnsafeMutableRawPointer, Selector) -> Void
    typealias HoverCall = @convention(c) (UnsafeMutableRawPointer, Selector, UnsafeMutableRawPointer?, Bool) -> Void

    static let contextSelector: Selector = NSSelectorFromString("_hitTestWithContext:")
    static let hitSelector: Selector = #selector(UIView.hitTest(_:with:))
    static let moveSelector: Selector = #selector(UIView.didMoveToWindow)
    static let hoverSelector: Selector = NSSelectorFromString("_setNeedsUpdateForWindow:forcingHitTest:")
    static let maxLogs: Int = 5
    static let maxChain: Int = 3

    private struct Postponed {
        let event: AnyObject
        let window: AnyObject?
        var forcing: Bool
    }

    nonisolated(unsafe) private static var enabled: Bool = true
    nonisolated(unsafe) private static var deferring: Bool = true
    nonisolated(unsafe) private static var originalHover: IMP?
    nonisolated(unsafe) private static var hoverDepth: Int = 0
    nonisolated(unsafe) private static var pending: [Postponed] = []
    nonisolated(unsafe) private static var chained: Int = 0
    nonisolated(unsafe) private static var updateLogs: Int = 0
    nonisolated(unsafe) private static var deferLogs: Int = 0
    nonisolated(unsafe) private static var dropLogs: Int = 0
    nonisolated(unsafe) private(set) static var answered: Int = 0
    nonisolated(unsafe) private(set) static var deferred: Int = 0
    nonisolated(unsafe) private(set) static var dropped: Int = 0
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
        if UserDefaults.standard.object(forKey: "crewHitDefer") != nil && !UserDefaults.standard.bool(forKey: "crewHitDefer") {
            deferring = false
        }
        #endif
        guard enabled else { return }
        GraphUpdate.look()
        coverHover()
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
        AppHealth.shared.log("hit-guard", "on: \(covered.count) hosting view classes patched, \(shared) more share the patched method · \(GraphUpdate.text) · \(originalHover == nil ? "hover updates not covered" : "nested hover updates deferred") · \(covered.prefix(3).joined(separator: ", "))")
    }

    private static func coverHover() {
        guard deferring, originalHover == nil, let cls = NSClassFromString("UIHoverEvent"), let method = class_getInstanceMethod(cls, hoverSelector) else { return }
        originalHover = method_getImplementation(method)
        let block: @convention(block) (UnsafeMutableRawPointer, UnsafeMutableRawPointer?, Bool) -> Void = { (event: UnsafeMutableRawPointer, window: UnsafeMutableRawPointer?, forcing: Bool) in
            HitTestGuard.hover(event, window, forcing)
        }
        method_setImplementation(method, imp_implementationWithBlock(block))
    }

    private static func hover(_ event: UnsafeMutableRawPointer, _ window: UnsafeMutableRawPointer?, _ forcing: Bool) {
        let reason: String?
        if hoverDepth > 0 {
            reason = "inside another hover update"
        } else if !inside.isEmpty {
            reason = "inside a hosting view hit test"
        } else if GraphUpdate.running {
            reason = "during a SwiftUI update"
        } else {
            reason = nil
        }
        if let reason {
            postpone(event, window, forcing, reason: reason)
            return
        }
        guard let original = originalHover else { return }
        hoverDepth += 1
        defer { hoverDepth -= 1 }
        unsafeBitCast(original, to: HoverCall.self)(event, hoverSelector, window, forcing)
    }

    private static func postpone(_ event: UnsafeMutableRawPointer, _ window: UnsafeMutableRawPointer?, _ forcing: Bool, reason: String) {
        deferred += 1
        let target: AnyObject = Unmanaged<AnyObject>.fromOpaque(event).takeUnretainedValue()
        let place: AnyObject? = window.map { (pointer: UnsafeMutableRawPointer) -> AnyObject in
            Unmanaged<AnyObject>.fromOpaque(pointer).takeUnretainedValue()
        }
        if let index = pending.firstIndex(where: { (item: Postponed) -> Bool in item.event === target && item.window === place }) {
            pending[index].forcing = pending[index].forcing || forcing
        } else {
            pending.append(Postponed(event: target, window: place, forcing: forcing))
            if pending.count == 1 {
                DispatchQueue.main.async {
                    HitTestGuard.flushHover()
                }
            }
        }
        guard deferLogs < maxLogs else { return }
        deferLogs += 1
        AppHealth.shared.crumb("hover update deferred")
        AppHealth.shared.log("hit-deferred", lines: ["UIKit asked for a hover update\(forcing ? " forcing a hit test" : "") \(reason); it runs on the next turn of the main queue instead · \(deferred) times this launch, \(answered) hit tests answered none during an update"] + stackLines(skip: 2))
    }

    private static func flushHover() {
        let list: [Postponed] = pending
        pending = []
        for item in list {
            let event: UnsafeMutableRawPointer = Unmanaged<AnyObject>.passUnretained(item.event).toOpaque()
            let window: UnsafeMutableRawPointer? = item.window.map { (object: AnyObject) -> UnsafeMutableRawPointer in
                Unmanaged<AnyObject>.passUnretained(object).toOpaque()
            }
            hover(event, window, item.forcing)
        }
        withExtendedLifetime(list) {}
        guard !pending.isEmpty else {
            chained = 0
            return
        }
        chained += 1
        guard chained > maxChain else { return }
        dropped += pending.count
        pending = []
        chained = 0
        guard dropLogs < maxLogs else { return }
        dropLogs += 1
        AppHealth.shared.log("hit-deferred", "UIKit kept asking for a hover update from inside the deferred one \(maxChain) turns in a row; the rest is dropped until the pointer moves · \(dropped) dropped this launch")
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
            if GraphUpdate.running {
                HitTestGuard.duringUpdate(view, event: event)
                return nil
            }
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

    static func stackLines(skip: Int) -> [String] {
        let addresses: [UInt64] = Thread.callStackReturnAddresses.dropFirst(skip).prefix(200).map { UInt64($0.uintValue) }
        return StackSampler.describe(addresses)
    }

    private static func reentered(_ view: UnsafeMutableRawPointer, event: UnsafeMutableRawPointer?) {
        nested += 1
        AppHealth.shared.crumb("hit test nested")
        guard nestedLogs < maxLogs else { return }
        nestedLogs += 1
        AppHealth.shared.log("hit-nested", lines: ["a second hit test started inside the hit test of \(describe(view)) · \(eventText(event)) · nested \(nested) times this launch"] + stackLines(skip: 2))
    }

    private static func caughtNil(_ view: UnsafeMutableRawPointer) {
        caught += 1
        AppHealth.shared.crumb("hit test without context")
        guard nilLogs < maxLogs else { return }
        nilLogs += 1
        AppHealth.shared.log("hit-nil", lines: ["UIKit asked \(describe(view)) for its gesture container without a hit test context; answered none instead of crashing · \(caught) times this launch, \(nested) nested hit tests"] + stackLines(skip: 2))
    }

    private static func duringUpdate(_ view: UnsafeMutableRawPointer, event: UnsafeMutableRawPointer?) {
        answered += 1
        guard updateLogs < maxLogs else { return }
        updateLogs += 1
        AppHealth.shared.crumb("hit test during an update")
        AppHealth.shared.log("hit-update", lines: ["a hit test reached \(describe(view)) while SwiftUI was updating; answered none instead of crashing · \(eventText(event)) · \(answered) times this launch, \(deferred) hover updates deferred"] + stackLines(skip: 2))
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

@MainActor
enum HitUpdateHook {
    static var mode: String? {
        let value: String = UserDefaults.standard.string(forKey: "crewHitUpdate") ?? ""
        return value.isEmpty ? nil : value
    }

    static var delay: Double {
        let value: Double = UserDefaults.standard.double(forKey: "crewHitUpdateAfter")
        return value > 0 ? value : 10
    }

    static let long: String = (1...120).map { (line: Int) -> String in "Probe line \(line) of a long text that needs a scroller" }.joined(separator: "\n")

    static func ready() {
        GraphUpdate.look()
        AppHealth.shared.log("hit-update-hook", "armed: \(mode ?? "?") in \(Int(delay)) s · \(GraphUpdate.text) · outside an update it sees one: \(GraphUpdate.running ? "yes" : "no")")
    }

    static func updated(_ mode: String, round: Int) {
        AppHealth.shared.log("hit-update-hook", "round \(round) \(mode): in updateUIView, it sees a SwiftUI update: \(GraphUpdate.running ? "yes" : "no")")
    }

    static func run(_ view: UITextView, mode: String, round: Int) {
        GraphUpdate.look()
        let answered: Int = HitTestGuard.answered
        let deferred: Int = HitTestGuard.deferred
        AppHealth.shared.log("hit-update-hook", "round \(round) \(mode): in sizeThatFits, it sees a SwiftUI update: \(GraphUpdate.running ? "yes" : "no")")
        switch mode {
        case "direct":
            if let window = view.window, let host = root(window) {
                _ = host.hitTest(CGPoint(x: host.bounds.midX, y: host.bounds.midY), with: nil)
            } else {
                AppHealth.shared.log("hit-update-hook", "round \(round) \(mode): no hosting view in the window")
            }
        default:
            view.text = round % 2 == 1 ? long : "Short probe text"
            view.layoutManager.ensureLayout(for: view.textContainer)
            if round % 2 == 1 {
                view.setContentOffset(CGPoint(x: 0, y: max(0, view.contentSize.height - view.bounds.height)), animated: false)
            }
        }
        AppHealth.shared.log("hit-update-hook", "round \(round) \(mode): alive after it · \(HitTestGuard.answered - answered) hit tests answered none, \(HitTestGuard.deferred - deferred) hover updates deferred")
    }

    static func root(_ window: UIWindow) -> UIView? {
        var queue: [UIView] = [window]
        while !queue.isEmpty {
            let view: UIView = queue.removeFirst()
            if NSStringFromClass(type(of: view)).contains("_UIHostingView") {
                return view
            }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }
}

struct HitUpdateProbeView: View {
    let mode: String
    @State private var round: Int = 0

    var body: some View {
        HitUpdateProbe(mode: mode, round: round)
            .frame(width: 420, height: 160)
            .task {
                HitUpdateHook.ready()
                try? await Task.sleep(nanoseconds: UInt64(HitUpdateHook.delay * 1_000_000_000))
                for _ in 0..<6 {
                    round += 1
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                }
            }
    }
}

struct HitUpdateProbe: UIViewRepresentable {
    let mode: String
    let round: Int

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> UITextView {
        let view: UITextView = UITextView(usingTextLayoutManager: false)
        view.layoutManager.allowsNonContiguousLayout = false
        view.isEditable = false
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.text = "Short probe text"
        view.backgroundColor = UIColor.systemYellow.withAlphaComponent(0.35)
        view.accessibilityLabel = "Hit update probe"
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        guard round > 0, round != context.coordinator.updated else { return }
        context.coordinator.updated = round
        HitUpdateHook.updated(mode, round: round)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        if round > 0, round != context.coordinator.done {
            context.coordinator.done = round
            HitUpdateHook.run(uiView, mode: mode, round: round)
        }
        return CGSize(width: proposal.width ?? 420, height: proposal.height ?? 160)
    }

    final class Coordinator {
        var done: Int = 0
        var updated: Int = 0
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
