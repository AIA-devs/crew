import CrewKit
import SwiftUI
import WebKit

struct PresentationDrawing: View {
    let renderer: URL
    let drawing: LiveDrawing
    let frozen: Bool
    @State private var failed = false

    var body: some View {
        if failed {
            Button("Retry drawing") { failed = false }
                .buttonStyle(.bordered)
        } else {
            DrawingWebView(renderer: renderer, drawing: drawing, frozen: frozen) {
                failed = true
            }
            .id(renderer)
            .allowsHitTesting(false)
        }
    }
}

private struct DrawingWebView: UIViewRepresentable {
    let renderer: URL
    let drawing: LiveDrawing
    let frozen: Bool
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(renderer, onFailure: onFailure) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.isScrollEnabled = false
        view.isUserInteractionEnabled = false
        view.allowsLinkPreview = false
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.load(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.show(drawing, frozen: frozen, view: view)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let renderer: URL
        private let onFailure: () -> Void
        private var loaded = false
        private var attempts = 0
        private var latest: LiveDrawing?
        private var frozen = false
        private var sent: Int?
        private var sentFrozen = false
        private static let theme = [
            "scheme": "dark", "ink": "#F5F7FA", "muted": "#BBCADB", "surface": "#14191F",
            "accent": "#8BBFFF", "ok": "#6BDCB6", "warn": "#FFD181", "danger": "#FF9398"
        ]

        init(_ renderer: URL, onFailure: @escaping () -> Void) {
            self.renderer = renderer
            self.onFailure = onFailure
        }

        func load(_ view: WKWebView) {
            loaded = false
            sent = nil
            attempts += 1
            if renderer.isFileURL {
                view.loadFileURL(renderer, allowingReadAccessTo: renderer)
            } else {
                view.load(URLRequest(url: renderer, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
            }
        }

        func show(_ drawing: LiveDrawing, frozen: Bool, view: WKWebView) {
            latest = drawing
            self.frozen = frozen
            push(view)
        }

        private func push(_ view: WKWebView) {
            guard loaded, let latest, sent != latest.rev || sentFrozen != frozen else { return }
            let messages: [[String: Any]]
            do {
                if let sent, !frozen, !sentFrozen, let ops = latest.operations(after: sent) {
                    messages = try ops.map { op -> [String: Any] in
                        ["crewSheet": 1, "type": "op", "op": try object(op)]
                    }
                } else {
                    let animate = sent == nil && !frozen && latest.animate && attempts == 1
                    messages = [["crewSheet": 1, "type": "init", "animate": animate, "frozen": frozen,
                                 "sheet": try object(latest.sheet), "theme": Self.theme]]
                }
            } catch {
                onFailure()
                return
            }
            sent = latest.rev
            sentFrozen = frozen
            let attempt = attempts
            view.callAsyncJavaScript(
                "for (const message of messages) window.crewSheet.receive(message); return true",
                arguments: ["messages": messages], in: nil, in: .page
            ) { [weak self, weak view] result in
                guard let self, let view, attempt == self.attempts, case .failure = result else { return }
                self.retry(view)
            }
        }

        private func object<T: Encodable>(_ value: T) throws -> Any {
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
        }

        private func retry(_ view: WKWebView) {
            guard attempts < 3 else { return onFailure() }
            load(view)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let allowed = navigationAction.targetFrame?.isMainFrame == true && navigationAction.request.url == renderer
            decisionHandler(allowed ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard webView.url == renderer else { return onFailure() }
            loaded = true
            push(webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { retry(webView) }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { retry(webView) }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            retry(webView)
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
            decisionHandler(.deny)
        }
    }
}
