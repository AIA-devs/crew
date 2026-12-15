#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

struct MacZoomed: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background {
                MacZoomKeys()
            }
    }
}

final class MacZoomAnchor: UIView {
    var zoom: CGFloat = 1 {
        didSet {
            if zoom != oldValue {
                AppHealth.shared.crumb("zoom \(InterfaceZoom.level(Double(zoom)))")
                apply("zoom")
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
        apply("layout")
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        apply("safe-area")
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        NotificationCenter.default.removeObserver(self, name: UIScene.didActivateNotification, object: nil)
        guard let window, let scene = window.windowScene else { return }
        NotificationCenter.default.addObserver(self, selector: #selector(sceneActivated), name: UIScene.didActivateNotification, object: scene)
        MacWindowDiag.shared.attach(self)
        HitTestGuard.cover(window)
        #if DEBUG
        resetRootForTest()
        HitTestHooks.arm(window)
        HitTestProbe.arm()
        #endif
    }

    @objc private func sceneActivated() {
        apply("activated")
        if let window {
            HitTestGuard.cover(window)
        }
    }

    private var baked: UIEdgeInsets? = nil
    private var bakedZoom: CGFloat = 0
    private var applying: Bool = false
    private var recheck: Bool = false
    private weak var watched: UIView?
    private var watches: [NSKeyValueObservation] = []

    private func watch(_ host: UIView) {
        guard watched !== host else { return }
        watched = host
        let layer: CALayer = host.layer
        watches = [
            layer.observe(\.bounds) { [weak self] (_: CALayer, _: NSKeyValueObservedChange<CGRect>) in
                MainActor.assumeIsolated {
                    self?.hostChanged()
                }
            },
            layer.observe(\.position) { [weak self] (_: CALayer, _: NSKeyValueObservedChange<CGPoint>) in
                MainActor.assumeIsolated {
                    self?.hostChanged()
                }
            },
            layer.observe(\.transform) { [weak self] (_: CALayer, _: NSKeyValueObservedChange<CATransform3D>) in
                MainActor.assumeIsolated {
                    self?.hostChanged()
                }
            },
        ]
    }

    private func hostChanged() {
        guard !applying, !recheck else { return }
        recheck = true
        MacWindowDiag.shared.rootMoved()
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.recheck = false
            self.apply("root-fixed")
        }
    }

    #if DEBUG
    private func resetRootForTest() {
        let delay: Double = UserDefaults.standard.double(forKey: "crewResetRootAfter")
        guard delay > 0 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let window = self?.window, let host = window.rootViewController?.view else { return }
            host.bounds = CGRect(origin: .zero, size: window.bounds.size)
            host.center = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
        }
    }
    #endif

    func apply(_ reason: String = "layout") {
        guard let window, let controller = window.rootViewController, let host = controller.view, host !== self else { return }
        let size: CGSize = window.bounds.size
        guard size.width > 0, size.height > 0, zoom > 0 else { return }
        watch(host)
        applying = true
        defer { applying = false }
        let safe: UIEdgeInsets = window.safeAreaInsets
        if baked != safe || bakedZoom != zoom {
            baked = safe
            bakedZoom = zoom
            host.transform = .identity
            host.frame = CGRect(origin: .zero, size: size)
            controller.additionalSafeAreaInsets = UIEdgeInsets(top: safe.top / zoom - safe.top, left: safe.left / zoom - safe.left, bottom: safe.bottom / zoom - safe.bottom, right: safe.right / zoom - safe.right)
        }
        let transform: CGAffineTransform = zoom == 1 ? .identity : CGAffineTransform(scaleX: zoom, y: zoom)
        let bounds: CGRect = CGRect(x: 0, y: 0, width: size.width / zoom, height: size.height / zoom)
        if host.bounds.size != bounds.size {
            host.transform = .identity
            host.frame = bounds
        }
        if host.transform != transform {
            host.transform = transform
        }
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
        MacWindowDiag.shared.applied(reason)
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
