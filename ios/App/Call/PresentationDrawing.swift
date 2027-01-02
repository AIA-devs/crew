import CrewKit
import SwiftUI
import WebKit

struct PresentationDrawing: View {
    let renderer: URL
    let drawing: LiveDrawing
    let frozen: Bool
    let onSelect: (JSONValue) -> Void
    @State private var failed = false
    @AppStorage(CrewTheme.key) private var theme = CrewTheme.system.rawValue
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        if failed {
            Button("Retry drawing") { failed = false }
                .buttonStyle(.bordered)
        } else {
            DrawingWebView(renderer: renderer, drawing: drawing, frozen: frozen,
                           light: (CrewTheme(rawValue: theme)?.scheme ?? scheme) == .light, onSelect: onSelect) {
                failed = true
            }
            .id(renderer)
            .allowsHitTesting(!frozen)
        }
    }
}

private struct DrawingWebView: UIViewRepresentable {
    let renderer: URL
    let drawing: LiveDrawing
    let frozen: Bool
    let light: Bool
    let onSelect: (JSONValue) -> Void
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(renderer, onFailure: onFailure) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(context.coordinator, name: "crewDrawing")
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.isScrollEnabled = false
        view.isUserInteractionEnabled = !frozen
        view.allowsLinkPreview = false
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.load(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        view.isUserInteractionEnabled = !frozen
        view.backgroundColor = light ? .white : .clear
        context.coordinator.show(drawing, frozen: frozen, light: light, view: view, onSelect: onSelect)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "crewDrawing")
        coordinator.webView = nil
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        weak var webView: WKWebView?
        private var onSelect: ((JSONValue) -> Void)?
        private let renderer: URL
        private let onFailure: () -> Void
        private var loaded = false
        private var attempts = 0
        private var latest: LiveDrawing?
        private var frozen = false
        private var sent: Int?
        private var sentFrozen = false
        private var light = false
        private var sentLight = false
        private static let darkTheme = [
            "scheme": "dark", "ink": "#ededed", "muted": "#b2b2b6", "surface": "#141414",
            "accent": "#9b91ff", "ok": "#71d7b6", "warn": "#ffbf69", "danger": "#ff8e9b"
        ]
        private static let lightTheme = [
            "scheme": "light", "ink": "#171717", "muted": "#5f5f62", "surface": "#ffffff",
            "accent": "#3926ec", "ok": "#08795b", "warn": "#945000", "danger": "#b72139"
        ]

        init(_ renderer: URL, onFailure: @escaping () -> Void) {
            self.renderer = renderer
            self.onFailure = onFailure
        }

        func load(_ view: WKWebView) {
            webView = view
            loaded = false
            sent = nil
            attempts += 1
            if renderer.isFileURL {
                view.loadFileURL(renderer, allowingReadAccessTo: renderer)
            } else {
                view.load(URLRequest(url: renderer, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
            }
        }

        func show(_ drawing: LiveDrawing, frozen: Bool, light: Bool, view: WKWebView, onSelect: @escaping (JSONValue) -> Void) {
            latest = drawing
            self.light = light
            self.frozen = frozen
            self.onSelect = onSelect
            push(view)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard loaded, !frozen, !sentFrozen, let webView, webView.window != nil,
                  message.name == "crewDrawing", message.webView === webView, message.frameInfo.isMainFrame,
                  webView.url == renderer, message.frameInfo.request.url == renderer,
                  let body = message.body as? [String: Any], body.count == 5,
                  JSONSerialization.isValidJSONObject(body), let data = try? JSONSerialization.data(withJSONObject: body),
                  let value = try? JSONDecoder().decode(JSONValue.self, from: data),
                  let sent, value["rev"]?.intValue == sent else { return }
            onSelect?(value)
        }

        private func push(_ view: WKWebView) {
            guard loaded, let latest, sent != latest.rev || sentFrozen != frozen || sentLight != light else { return }
            let messages: [[String: Any]]
            do {
                let selection: Any
                if !frozen, let picked = latest.selection { selection = try object(picked) }
                else { selection = NSNull() }
                if let sent, !frozen, !sentFrozen, sentLight == light, let ops = latest.operations(after: sent) {
                    messages = try ops.enumerated().map { index, op -> [String: Any] in
                        ["crewSheet": 1, "type": "op", "rev": sent + index + 1, "op": try object(op),
                         "selection": selection]
                    }
                } else {
                    let animate = sent == nil && !frozen && latest.animate && attempts == 1
                    messages = [["crewSheet": 1, "type": "init", "animate": animate, "frozen": frozen,
                                 "rev": latest.rev, "sheet": try object(latest.sheet), "theme": light ? Self.lightTheme : Self.darkTheme,
                                 "selection": selection]]
                }
            } catch {
                onFailure()
                return
            }
            sent = latest.rev
            sentFrozen = frozen
            sentLight = light
            let attempt = attempts
            view.callAsyncJavaScript(
                "for (const message of messages) window.crewSheet.receive(message); return true",
                arguments: ["messages": messages], in: nil, in: .page
            ) { [weak self, weak view] result in
                guard let self, let view, self.webView === view, attempt == self.attempts, case .failure = result else { return }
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
