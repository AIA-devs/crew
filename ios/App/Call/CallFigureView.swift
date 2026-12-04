import CrewKit
import QuartzCore
import SwiftUI
import UIKit
import WebKit

struct CallFigureView: UIViewRepresentable {
    let agentId: String
    let name: String
    let phase: CallStagePhase
    var variant: CallFigureVariant = .phone
    var look: Look? = nil
    var levels: () -> (mic: Double, playback: Double) = { (mic: 0, playback: 0) }

    private var state: CallFigureState {
        CallFigureState(agentId: agentId, name: name, phase: phase, variant: variant, look: look)
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.bounces = false
        webView.scrollView.bouncesZoom = false
        webView.scrollView.minimumZoomScale = 1
        webView.scrollView.maximumZoomScale = 1
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isUserInteractionEnabled = false
        webView.isAccessibilityElement = false
        webView.accessibilityElementsHidden = true
        webView.alpha = 0
        webView.navigationDelegate = context.coordinator
        context.coordinator.attach(webView, state: state, levels: levels)
        if let url = Bundle.main.url(forResource: "CallFigure", withExtension: "html") {
            webView.loadFileURL(url, allowingReadAccessTo: url)
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.levels = levels
        context.coordinator.show(state)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
        webView.navigationDelegate = nil
        webView.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        var levels: () -> (mic: Double, playback: Double) = { (mic: 0, playback: 0) }
        private weak var webView: WKWebView?
        private var state: CallFigureState?
        private var shown: CallFigureState?
        private var sent = CallFigureLevels()
        private var loaded: Bool = false
        private var busy: Bool = false
        private var link: CADisplayLink?

        func attach(_ webView: WKWebView, state: CallFigureState, levels: @escaping () -> (mic: Double, playback: Double)) {
            self.webView = webView
            self.state = state
            self.levels = levels
        }

        func show(_ next: CallFigureState) {
            state = next
            push()
        }

        func stop() {
            link?.invalidate()
            link = nil
            loaded = false
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            shown = nil
            busy = false
            sent.reset()
            push()
            if link == nil {
                let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
                link.add(to: .main, forMode: .common)
                self.link = link
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            loaded = false
            webView.reload()
        }

        private func push() {
            guard loaded, let webView, let state, state != shown else { return }
            shown = state
            webView.evaluateJavaScript(state.script) { [weak self] _, _ in
                self?.reveal()
            }
        }

        private func reveal() {
            guard let webView, webView.alpha < 1 else { return }
            UIView.animate(withDuration: 0.2) {
                webView.alpha = 1
            }
        }

        @objc private func tick(_ link: CADisplayLink) {
            guard loaded, !busy, let webView else { return }
            let now = levels()
            guard let script = sent.next(mic: now.mic, playback: now.playback) else { return }
            busy = true
            webView.evaluateJavaScript(script) { [weak self] _, _ in
                self?.busy = false
            }
        }
    }
}

struct CallStageBackground: View {
    var noMicrophone: Bool = false

    var body: some View {
        GeometryReader { geometry in
            let width: CGFloat = geometry.size.width
            let height: CGFloat = geometry.size.height
            ZStack {
                Color.hex(0x0D0E12)
                EllipticalGradient(colors: [Color.hex(0x5B5BD6, noMicrophone ? 0.28 : 0.34), Color.hex(0x5B5BD6, 0)], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
                    .frame(width: width * 1.8, height: height * 1.1)
                    .position(x: width / 2, y: 0)
            }
            .frame(width: width, height: height)
            .clipped()
        }
        #if targetEnvironment(macCatalyst)
        .ignoresSafeArea(edges: .vertical)
        #else
        .ignoresSafeArea()
        #endif
        .accessibilityHidden(true)
    }
}
