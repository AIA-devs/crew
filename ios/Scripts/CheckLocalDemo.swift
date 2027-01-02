import AppKit
import WebKit

@MainActor
final class LocalDemoProbe: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let source = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
    let token = UUID().uuidString
    let view: WKWebView
    let window: NSWindow
    var started = false
    var clicks = 0
    var requests = 0
    var epoch = 1
    var caller = false

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let box = NSRect(x: 0, y: 0, width: 390, height: 480)
        view = WKWebView(frame: box, configuration: config)
        window = NSWindow(contentRect: box, styleMask: .borderless, backing: .buffered, defer: false)
        super.init()
        window.contentView = view
        window.orderFrontRegardless()
        view.navigationDelegate = self
        config.userContentController.add(self, name: "crewDemo")
    }

    func start() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 40) {
            print("No demo response")
            exit(1)
        }
        let rules = #"[{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "crew-demo-test", encodedContentRuleList: rules) { [self] list, _ in
            guard let list else { exit(2) }
            view.configuration.userContentController.add(list)
            view.loadFileURL(source, allowingReadAccessTo: source)
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let frame = action.targetFrame, let url = action.request.url else { return decisionHandler(.cancel) }
        let allowed = frame.isMainFrame ? url == source : ["about:blank", "about:srcdoc"].contains(url.absoluteString)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func deliver(_ message: [String: Any]) {
        var data = message
        data["epoch"] = epoch
        data["token"] = token
        view.callAsyncJavaScript("window.crewDemo.receive(packet)", arguments: ["packet": data], in: nil, in: .page) { result in
            if case .failure(let error) = result { print(error); exit(3) }
        }
    }

    func userContentController(_ contentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        guard message.webView === view, view.url == source, message.frameInfo.request.url == source,
              let data = message.body as? [String: Any], let op = data["op"] as? String else { exit(4) }
        print("Demo operation", op)
        if op == "ready" {
            guard let viewer = data["viewer"] as? String else { exit(5) }
            deliver(["op": "bind", "viewer": viewer, "caller": false])
            return
        }
        guard data["token"] as? String == token else { exit(6) }
        switch op {
        case "request":
            requests += 1
            guard requests == 1, let n = data["n"] as? Int else { exit(7) }
            let html = """
            <!doctype html><meta charset="utf-8"><h1 id="state">Draft</h1>
            <button onclick="document.getElementById('state').textContent='Ready'">Publish</button>
            """
            deliver(["op": "response", "n": n, "offset": 0, "chunk": Data(html.utf8).base64EncodedString(),
                     "end": true, "status": 200, "contentType": "text/html", "path": "/"])
        case "loaded":
            if !started {
                started = true
                deliver(["op": "run", "n": 1, "action": "click", "target": "Publish"])
            } else {
                deliver(["op": "run", "n": 2, "action": "inspect"])
            }
        case "take":
            guard !caller, epoch == 1, clicks == 1 else { exit(12) }
            caller = true
            deliver(["op": "state", "caller": true])
            view.evaluateJavaScript("window.crewDemo.release()") { _, error in
                if let error { print(error); exit(13) }
            }
        case "release":
            guard caller, epoch == 1 else { exit(14) }
            caller = false
            epoch += 1
            deliver(["op": "state", "caller": false])
            epoch += 1
            view.evaluateJavaScript("window.crewDemo.freeze(); window.crewDemo.resume()") { _, error in
                if let error { print(error); exit(15) }
            }
        case "result":
            guard data["ok"] as? Bool == true, let n = data["n"] as? Int else { exit(8) }
            if n == 1 {
                clicks += 1
                view.evaluateJavaScript("window.crewDemo.take()") { _, error in
                    if let error { print(error); exit(9) }
                }
            } else if n == 2 {
                let content = data["view"] as? [String: Any]
                let labels = content?["visible"] as? [String] ?? []
                guard labels.contains("Ready"), !labels.contains("Draft"), clicks == 1, requests == 1, epoch == 3, !caller else { exit(10) }
                print("Verified local app click, handback, freeze, rebind and same-page state in WebKit")
                exit(0)
            }
        case "failed":
            exit(11)
        default:
            break
        }
    }
}

@main
struct CheckLocalDemo {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let probe = LocalDemoProbe()
        probe.start()
        withExtendedLifetime(probe) { app.run() }
    }
}
