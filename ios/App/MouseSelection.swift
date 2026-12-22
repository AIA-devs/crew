import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
protocol MouseSelecting: AnyObject {
    var selectionScroll: UIScrollView? { get }
    func selectionPressed(_ point: CGPoint, clicks: Int, extend: Bool)
    func selectionDragged(_ point: CGPoint)
    func selectionClicked(_ point: CGPoint)
}

@MainActor
final class EdgeScroller: NSObject {
    private var ticker: CADisplayLink?
    private var point: CGPoint = .zero
    private var margin: CGFloat = 0
    private weak var scroll: UIScrollView?
    private var moved: ((CGPoint) -> Void)?

    func follow(_ point: CGPoint, in scroll: UIScrollView?, margin: CGFloat, moved: @escaping (CGPoint) -> Void) {
        self.point = point
        self.scroll = scroll
        self.margin = margin
        self.moved = moved
        if step() == .zero {
            stop()
        } else if ticker == nil {
            let ticker: CADisplayLink = CADisplayLink(target: self, selector: #selector(tick))
            ticker.add(to: .main, forMode: .common)
            self.ticker = ticker
        }
    }

    func stop() {
        ticker?.invalidate()
        ticker = nil
        moved = nil
    }

    private func step() -> CGPoint {
        guard let scroll, scroll.window != nil else { return .zero }
        let seen: CGRect = scroll.bounds.inset(by: scroll.adjustedContentInset).insetBy(dx: margin, dy: margin)
        let at: CGPoint = scroll.convert(point, from: nil)
        func speed(_ value: CGFloat, _ low: CGFloat, _ high: CGFloat) -> CGFloat {
            if value < low { return -min(30, 2 + (low - value) * 0.2) }
            if value > high { return min(30, 2 + (value - high) * 0.2) }
            return 0
        }
        return CGPoint(x: speed(at.x, seen.minX, seen.maxX), y: speed(at.y, seen.minY, seen.maxY))
    }

    @objc private func tick() {
        guard let scroll else {
            stop()
            return
        }
        let by: CGPoint = step()
        let inset: UIEdgeInsets = scroll.adjustedContentInset
        let most: CGPoint = CGPoint(
            x: max(-inset.left, scroll.contentSize.width - scroll.bounds.width + inset.right),
            y: max(-inset.top, scroll.contentSize.height - scroll.bounds.height + inset.bottom)
        )
        let next: CGPoint = CGPoint(
            x: min(most.x, max(-inset.left, scroll.contentOffset.x + by.x)),
            y: min(most.y, max(-inset.top, scroll.contentOffset.y + by.y))
        )
        guard next != scroll.contentOffset else { return }
        scroll.setContentOffset(next, animated: false)
        moved?(point)
    }
}

final class MouseSelectRecognizer: UIGestureRecognizer {
    static let slop: CGFloat = 3
    static let near: CGFloat = 6
    static let interval: TimeInterval = 0.5

    private weak var selecting: MouseSelecting?
    private let edge: EdgeScroller = EdgeScroller()
    private var start: CGPoint = .zero
    private var clicks: Int = 0
    private var pressedAt: TimeInterval = 0

    init(selecting: MouseSelecting) {
        self.selecting = selecting
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("select began state \(state.rawValue) selecting \(selecting != nil) scroll bar \(MouseSelectRecognizer.isScrollBar(touches.first?.view))")
        if MouseTrace.onWindow, let touch = touches.first, let scroll = selecting?.selectionScroll, !scroll.bounds.contains(touch.location(in: scroll)) {
            state = .failed
            return
        }
        #endif
        guard state == .possible, let touch = touches.first, let selecting, !event.buttonMask.contains(.secondary), !event.modifierFlags.contains(.control), !MouseSelectRecognizer.isScrollBar(touch.view) else {
            state = .failed
            return
        }
        let point: CGPoint = touch.location(in: nil)
        let again: Bool = hypot(point.x - start.x, point.y - start.y) < MouseSelectRecognizer.near && (touch.timestamp - pressedAt < MouseSelectRecognizer.interval || touch.tapCount > clicks)
        clicks = again ? clicks + 1 : 1
        start = point
        pressedAt = touch.timestamp
        let extend: Bool = event.modifierFlags.contains(.shift)
        selecting.selectionPressed(point, clicks: clicks, extend: extend)
        if clicks > 1 || extend {
            state = .began
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("select moved state \(state.rawValue) selecting \(selecting != nil)")
        #endif
        guard let touch = touches.first, let selecting else { return }
        let point: CGPoint = touch.location(in: nil)
        if state == .possible {
            guard hypot(point.x - start.x, point.y - start.y) >= MouseSelectRecognizer.slop else { return }
            state = .began
        } else {
            state = .changed
        }
        selecting.selectionDragged(point)
        edge.follow(point, in: selecting.selectionScroll, margin: 0) { [weak self] (point: CGPoint) in
            self?.selecting?.selectionDragged(point)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("select ended state \(state.rawValue)")
        #endif
        edge.stop()
        if state == .possible {
            selecting?.selectionClicked(start)
            state = .failed
        } else {
            state = .ended
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("select cancelled state \(state.rawValue)")
        #endif
        edge.stop()
        state = state == .possible ? .failed : .cancelled
    }

    override func reset() {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("select reset")
        #endif
        super.reset()
        edge.stop()
    }

    private static func isScrollBar(_ view: UIView?) -> Bool {
        var next: UIView? = view
        while let current = next, !(current is UIScrollView) {
            let name: String = String(describing: type(of: current))
            if name.contains("ScrollIndicator") || name.contains("Scroller") { return true }
            next = current.superview
        }
        return false
    }
}
