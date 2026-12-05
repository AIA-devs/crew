#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

@MainActor
@Observable
final class MacZoomInsets {
    static let shared: MacZoomInsets = MacZoomInsets()

    var window: EdgeInsets = EdgeInsets()
}

struct MacZoomed: ViewModifier {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    func body(content: Content) -> some View {
        let zoom: CGFloat = CGFloat(InterfaceZoom.level(stored))
        let insets: EdgeInsets = MacZoomInsets.shared.window
        content
            .safeAreaPadding(EdgeInsets(top: insets.top / zoom, leading: insets.leading / zoom, bottom: insets.bottom / zoom, trailing: insets.trailing / zoom))
            .ignoresSafeArea()
            .background {
                MacZoomKeys()
            }
    }
}

final class MacZoomAnchor: UIView {
    var zoom: CGFloat = 1 {
        didSet {
            if zoom != oldValue {
                apply()
            }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        accessibilityElementsHidden = true
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        apply()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        apply()
    }

    func apply() {
        guard let window, let host = window.rootViewController?.view, host !== self else { return }
        let size: CGSize = window.bounds.size
        guard size.width > 0, size.height > 0, zoom > 0 else { return }
        let transform: CGAffineTransform = zoom == 1 ? .identity : CGAffineTransform(scaleX: zoom, y: zoom)
        if host.transform != transform {
            host.transform = transform
        }
        let bounds: CGRect = CGRect(x: 0, y: 0, width: size.width / zoom, height: size.height / zoom)
        if host.bounds != bounds {
            host.bounds = bounds
        }
        let center: CGPoint = CGPoint(x: size.width / 2, y: size.height / 2)
        if host.center != center {
            host.center = center
        }
        if MacWindowMetrics.shared.size != size {
            MacWindowMetrics.shared.size = size
        }
        NSLog("CREWZOOM apply zoom=%.2f window=%@ windowSafe=%@ hostSafe=%@ hostFrame=%@ extra=%@", zoom, NSCoder.string(for: size), NSCoder.string(for: window.safeAreaInsets), NSCoder.string(for: host.safeAreaInsets), NSCoder.string(for: host.frame), NSCoder.string(for: window.rootViewController?.additionalSafeAreaInsets ?? .zero))
        let safe: UIEdgeInsets = window.safeAreaInsets
        let insets: EdgeInsets = EdgeInsets(top: safe.top, leading: safe.left, bottom: safe.bottom, trailing: safe.right)
        if MacZoomInsets.shared.window != insets {
            MacZoomInsets.shared.window = insets
        }
    }
}

struct MacZoomFrame: ViewModifier {
    let zoom: CGFloat

    func body(content: Content) -> some View {
        GeometryReader { (proxy: GeometryProxy) in
            let insets: EdgeInsets = proxy.safeAreaInsets
            content
                .safeAreaPadding(EdgeInsets(top: insets.top / zoom, leading: insets.leading / zoom, bottom: insets.bottom / zoom, trailing: insets.trailing / zoom))
                .ignoresSafeArea()
                .frame(width: proxy.size.width / zoom, height: proxy.size.height / zoom)
                .scaleEffect(zoom, anchor: .topLeading)
        }
        .ignoresSafeArea()
    }
}

struct MacZoomKeys: View {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    var body: some View {
        Button("Zoom In") {
            stored = InterfaceZoom.step(stored, by: 1)
        }
        .keyboardShortcut("=", modifiers: .command)
        .opacity(0)
        .frame(width: 0, height: 0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

struct MacZoomItems: View {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    var body: some View {
        Button("Zoom In") {
            stored = InterfaceZoom.step(stored, by: 1)
        }
        .keyboardShortcut("+", modifiers: .command)
        .disabled(!InterfaceZoom.canStep(stored, by: 1))
        Button("Zoom Out") {
            stored = InterfaceZoom.step(stored, by: -1)
        }
        .keyboardShortcut("-", modifiers: .command)
        .disabled(!InterfaceZoom.canStep(stored, by: -1))
        Button("Actual Size") {
            stored = InterfaceZoom.standard
        }
        .keyboardShortcut("0", modifiers: [.command, .shift])
        .disabled(InterfaceZoom.level(stored) == InterfaceZoom.standard)
    }
}
#endif
