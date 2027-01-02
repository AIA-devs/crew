import CrewKit
import Observation
import SwiftUI
import WebKit

@MainActor
@Observable
final class LocalDemoStage {
    private(set) var page: LocalDemoPage?
    private(set) var previews: [String: UIImage] = [:]
    @ObservationIgnored private var captures: [String: UUID] = [:]

    func update(_ display: PresentationDisplay, line: MeetingLine) {
        let ids = [display.active?.id, display.previous?.id]
        for id in Array(captures.keys) where !ids.contains(id) {
            captures[id] = nil
            previews[id] = nil
        }
        let current = display.active
        if let page, current?.id != page.share.id || current?.route.callId != page.share.route.callId ||
            current?.route.floorVersion != page.share.route.floorVersion || display.demo?.localEpoch == nil {
            if ids.contains(page.share.id) { snapshot(page) }
            page.invalidate()
            self.page = nil
        }
        guard let current, display.demo?.localEpoch != nil else { return }
        if page == nil && !current.frozen {
            page = LocalDemoPage(share: current, display: display, line: line)
        }
        page?.update(current)
    }

    func receive(_ frame: LocalDemoMessage) {
        page?.receive(frame)
    }

    func remember(_ share: LivePresentation) {
        if let page, page.share.id == share.id { snapshot(page) }
    }

    private func snapshot(_ page: LocalDemoPage) {
        let key = UUID()
        let id = page.share.id
        captures[id] = key
        page.snapshot { [weak self] image in
            guard let self, self.captures[id] == key, let image else { return }
            self.previews[id] = image
        }
    }
}

@MainActor
@Observable
final class LocalDemoPage: NSObject {
    private(set) var share: LivePresentation
    private(set) var failed = false
    private(set) var ready = false
    @ObservationIgnored private weak var display: PresentationDisplay?
    @ObservationIgnored private weak var line: MeetingLine?
    @ObservationIgnored private var browser: WKWebView?
    @ObservationIgnored private weak var holder: LocalDemoContainer?
    @ObservationIgnored private var mounted = false
    @ObservationIgnored private var epoch: Int?
    @ObservationIgnored private var waitingForReady = true
    @ObservationIgnored private var loadingTimeout: Task<Void, Never>?
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var initial = true
    @ObservationIgnored private var invalidated = false
    @ObservationIgnored private var attempt = UUID()
    private static let renderer = Bundle.main.url(forResource: "LocalDemo", withExtension: "html")

    init(share: LivePresentation, display: PresentationDisplay, line: MeetingLine) {
        self.share = share
        self.display = display
        self.line = line
        super.init()
    }

    private var activeEpoch: Int? {
        guard !invalidated, mounted, holder?.window != nil, let line,
              !line.machine.presentationSwitchPending, line.machine.session?.callId == share.route.callId else { return nil }
        return display?.localEpoch(for: share)
    }

    func update(_ next: LivePresentation) {
        if next != share { share = next }
        sync()
    }

    func mount(_ container: LocalDemoContainer, visible: Bool) {
        guard !invalidated else { return }
        holder = container
        mounted = visible
        if browser == nil && !failed && visible { load() }
        if let browser, browser.superview !== container {
            browser.removeFromSuperview()
            browser.frame = container.bounds
            container.addSubview(browser)
        }
        sync()
    }

    func detach(_ container: LocalDemoContainer) {
        guard holder === container else { return }
        mounted = false
        sync()
        browser?.removeFromSuperview()
        holder = nil
    }

    private func sync() {
        guard let view = browser, !failed else { return }
        let next = activeEpoch
        view.isUserInteractionEnabled = next != nil && ready
        guard next != epoch else { return }
        let previous = epoch
        epoch = next
        if next != nil && previous != nil { return }
        loadingTimeout?.cancel()
        ready = false
        waitingForReady = true
        view.isUserInteractionEnabled = false
        if previous != nil {
            view.endEditing(true)
            view.evaluateJavaScript("window.crewDemo?.freeze()")
        }
        if next != nil {
            noteProgress()
            if loaded { resume(view) }
        }
    }

    private func noteProgress() {
        guard !ready else { return }
        loadingTimeout?.cancel()
        loadingTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(18))
            guard !Task.isCancelled, let self, !self.ready, self.activeEpoch != nil else { return }
            self.fail()
        }
    }

    private func resume(_ view: WKWebView) {
        view.evaluateJavaScript("window.crewDemo.resume()") { [weak self, weak view] _, error in
            guard let self, let view, self.browser === view, self.activeEpoch != nil else { return }
            if error != nil { self.fail() }
        }
    }

    func retry() {
        guard !invalidated else { return }
        failed = false
        if let holder { mount(holder, visible: mounted) }
    }

    private func load() {
        guard let renderer = Self.renderer else { fail(); return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.userContentController.add(WeakHandler(self), name: "crewDemo")
        let view = WKWebView(frame: .zero, configuration: config)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        view.isUserInteractionEnabled = false
        view.navigationDelegate = self
        view.uiDelegate = self
        browser = view
        let current = UUID()
        attempt = current
        let rules = #"[{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "crew-demo-offline-v1", encodedContentRuleList: rules) { [weak self, weak view] list, _ in
            guard let self, let view, self.attempt == current, self.browser === view else { return }
            guard let list else { self.fail(); return }
            view.configuration.userContentController.add(list)
            view.loadFileURL(renderer, allowingReadAccessTo: renderer)
        }
    }

    func receive(_ message: LocalDemoMessage) {
        guard let view = browser, view.url == Self.renderer, !waitingForReady, let epoch, epoch == activeEpoch,
              let data = display?.payload(message, for: share), let object = try? data.object() else { return }
        if let message = object as? [String: Any], let operation = message["op"] as? String, operation == "bind" || operation == "response" {
            noteProgress()
        }
        view.callAsyncJavaScript("window.crewDemo.receive(packet)", arguments: ["packet": object], in: nil, in: .page) { [weak self, weak view] result in
            guard let self, let view, self.browser === view, self.epoch == epoch else { return }
            if case .failure = result { self.fail() }
        }
    }

    func control(_ action: LocalDemoControl) {
        guard let epoch, epoch == activeEpoch, ready, let browser,
              let frame = display?.localControl(action, epoch: epoch, for: share) else { return }
        if action == .take || action == .release {
            browser.evaluateJavaScript("window.crewDemo.\(action.rawValue)()") { [weak self, weak browser] _, error in
                guard let self, let browser, self.browser === browser, self.epoch == epoch else { return }
                if error != nil { self.fail() }
            }
        } else {
            line?.send(frame)
        }
    }

    fileprivate func handle(_ message: WKScriptMessage) {
        guard !invalidated, let browser, let renderer = Self.renderer, message.webView === browser,
              browser.url == renderer, message.frameInfo.isMainFrame, message.frameInfo.request.url == renderer,
              message.name == "crewDemo", let epoch, epoch == activeEpoch,
              let body = message.body as? [String: Any], let op = body["op"] as? String,
              !waitingForReady || op == "ready", JSONSerialization.isValidJSONObject(body),
              let data = try? JSONSerialization.data(withJSONObject: body, options: [.withoutEscapingSlashes]),
              data.count <= LocalDemoData.maxBytes,
              let packet = try? JSONDecoder().decode(JSONValue.self, from: data),
              let frame = display?.localInput(packet, epoch: epoch, for: share) else { return }
        if op == "ready" {
            guard waitingForReady else { return }
            waitingForReady = false
        }
        line?.send(frame)
        if op == "failed" {
            fail()
        } else if op == "loaded" {
            loadingTimeout?.cancel()
            ready = true
            browser.isUserInteractionEnabled = true
        }
    }

    func snapshot(_ completion: @escaping (UIImage?) -> Void) {
        guard let browser, !browser.bounds.isEmpty else { return }
        let options = WKSnapshotConfiguration()
        options.snapshotWidth = NSNumber(value: min(768, Double(browser.bounds.width)))
        browser.takeSnapshot(with: options) { image, _ in completion(image) }
    }

    func invalidate() {
        invalidated = true
        dispose()
        holder = nil
        display = nil
        line = nil
    }

    private func fail() {
        dispose()
        failed = true
    }

    private func dispose() {
        loadingTimeout?.cancel()
        loadingTimeout = nil
        attempt = UUID()
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "crewDemo")
        browser?.navigationDelegate = nil
        browser?.uiDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
        browser = nil
        epoch = nil
        loaded = false
        initial = true
        ready = false
        waitingForReady = true
    }
}

@MainActor
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LocalDemoPage?

    init(_ owner: LocalDemoPage) {
        self.owner = owner
    }

    func userContentController(_ contentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.handle(message)
    }
}

extension LocalDemoPage: WKNavigationDelegate, WKUIDelegate {
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard view === browser, let target = action.targetFrame, let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        if target.isMainFrame {
            let allowed = initial && url == Self.renderer
            if allowed { initial = false }
            decisionHandler(allowed ? .allow : .cancel)
        } else {
            decisionHandler(["about:srcdoc", "about:blank"].contains(url.absoluteString) ? .allow : .cancel)
        }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard view === browser, view.url == Self.renderer else { return }
        loaded = true
        if epoch == nil {
            view.evaluateJavaScript("window.crewDemo?.freeze()")
        } else if waitingForReady {
            resume(view)
        }
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if view === browser && (error as NSError).code != NSURLErrorCancelled { fail() }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if view === browser && (error as NSError).code != NSURLErrorCancelled { fail() }
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        if view === browser { fail() }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}

final class LocalDemoContainer: UIView {
    weak var page: LocalDemoPage?
    var visible = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { page?.detach(self) }
        else { page?.mount(self, visible: visible) }
    }
}

struct LocalDemoView: UIViewRepresentable {
    let page: LocalDemoPage
    @Environment(\.scenePhase) private var phase

    func makeUIView(context: Context) -> LocalDemoContainer {
        let container = LocalDemoContainer()
        container.page = page
        return container
    }

    func updateUIView(_ container: LocalDemoContainer, context: Context) {
        if container.page !== page {
            container.page?.detach(container)
            container.page = page
        }
        container.visible = phase == .active
        if container.window != nil { page.mount(container, visible: container.visible) }
    }

    static func dismantleUIView(_ container: LocalDemoContainer, coordinator: ()) {
        container.page?.detach(container)
        container.page = nil
    }
}
