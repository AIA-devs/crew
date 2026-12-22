#if targetEnvironment(macCatalyst)
import UIKit
import PDFKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
enum MouseTrace {
    static let on: Bool = UserDefaults.standard.bool(forKey: "crewMouseTrace")
    static let onWindow: Bool = UserDefaults.standard.bool(forKey: "crewMouseOnWindow")

    static func note(_ text: @autoclosure () -> String) {
        guard on else { return }
        let line: String = String(format: "mouse %.3f ", ProcessInfo.processInfo.systemUptime) + text() + "\n"
        FileHandle.standardError.write(Data(line.utf8))
    }

    static func chain(_ view: UIView?) -> String {
        var names: [String] = []
        var next: UIView? = view
        while let current = next {
            names.append(String(String(describing: type(of: current)).prefix(70)))
            next = current.superview
        }
        return names.joined(separator: " < ")
    }

    static func stack() -> String {
        Thread.callStackSymbols.dropFirst(2).prefix(16).map { (line: String) -> String in
            String(line.split(separator: " ", omittingEmptySubsequences: true).dropFirst(3).joined(separator: " ").prefix(90))
        }.joined(separator: " | ")
    }

    static func watch(_ window: UIWindow?) {
        guard on, let window, !(window.gestureRecognizers ?? []).contains(where: { (recognizer: UIGestureRecognizer) -> Bool in recognizer is MouseTraceRecognizer }) else { return }
        window.addGestureRecognizer(MouseTraceRecognizer(target: nil, action: nil))
    }
}

final class MouseTraceRecognizer: UIGestureRecognizer {
    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        cancelsTouchesInView = false
        guard let touch = touches.first else { return }
        MouseTrace.note("window began at \(touch.location(in: nil)) type \(touch.type.rawValue) taps \(touch.tapCount) buttons \(event.buttonMask.rawValue) flags \(event.modifierFlags.rawValue) in \(MouseTrace.chain(touch.view))")
        MouseTrace.note("window began for \((touch.gestureRecognizers ?? []).map { (recognizer: UIGestureRecognizer) -> String in "\(type(of: recognizer))/\(recognizer.state.rawValue)" })")
        var next: UIView? = touch.view
        while let current = next {
            if let pdf = current as? PDFView {
                geometry(pdf, touch)
            }
            next = current.superview
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first else { return }
        MouseTrace.note("window moved to \(touch.location(in: nil))")
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        MouseTrace.note("window ended")
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        MouseTrace.note("window cancelled")
        state = .failed
    }

    private func geometry(_ pdf: PDFView, _ touch: UITouch) {
        let point: CGPoint = touch.location(in: pdf)
        MouseTrace.note("pdf \(type(of: pdf)) frame \(pdf.convert(pdf.bounds, to: nil)) safe \(pdf.safeAreaInsets) point \(point) scale \(pdf.scaleFactor)")
        var views: [UIView] = pdf.subviews
        while !views.isEmpty {
            let view: UIView = views.removeFirst()
            if let scroll = view as? UIScrollView {
                MouseTrace.note("pdf scroll \(type(of: scroll)) offset \(scroll.contentOffset) inset \(scroll.contentInset) adjusted \(scroll.adjustedContentInset) safe \(scroll.safeAreaInsets)")
            }
            views.append(contentsOf: view.subviews)
        }
        if let document = pdf.documentView {
            MouseTrace.note("pdf document view \(type(of: document)) at \(document.convert(document.bounds, to: nil)) point \(touch.location(in: document))")
        }
        if let page = pdf.page(for: point, nearest: true) {
            let at: CGPoint = pdf.convert(point, to: page)
            MouseTrace.note("pdf page point \(at) word \(page.selectionForWord(at: at)?.string ?? "none") line \(page.selectionForLine(at: at)?.string ?? "none") page rect \(pdf.convert(page.bounds(for: pdf.displayBox), from: page))")
        }
    }
}
#endif
