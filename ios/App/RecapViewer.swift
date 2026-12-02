import CrewKit
import SwiftUI
import UIKit
import WebKit

@MainActor
final class RecapPlayback: Identifiable {
    let id: UUID = UUID()
    let recapId: String
    let url: URL
    let title: String
    let origin: WebOrigin?
    weak var webView: WKWebView?
    private var holdsSession: Bool = false

    init(recapId: String, url: URL, title: String) {
        self.recapId = recapId
        self.url = url
        self.title = title
        origin = WebOrigin(url: url)
    }

    func takeAudio() {
        guard !holdsSession else { return }
        holdsSession = (try? AudioSession.activate(.viewer)) != nil
    }

    func releaseAudio() {
        guard holdsSession else { return }
        holdsSession = false
        AudioSession.deactivate(.viewer)
    }

    func hush() {
        guard let webView else { return }
        webView.pauseAllMediaPlayback(completionHandler: nil)
        webView.setMicrophoneCaptureState(.none, completionHandler: nil)
        webView.setCameraCaptureState(.none, completionHandler: nil)
    }

    func stop() {
        hush()
        if let webView {
            webView.stopLoading()
            webView.loadHTMLString("", baseURL: nil)
        }
        releaseAudio()
    }

    func allowsCapture(origin: WKSecurityOrigin, frame: WKFrameInfo, type: WKMediaCaptureType) -> Bool {
        guard type == .microphone, let own = self.origin else { return false }
        let asking = WebOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        let framed = WebOrigin(scheme: frame.securityOrigin.protocol, host: frame.securityOrigin.host, port: frame.securityOrigin.port)
        return asking == own && framed == own
    }
}

enum RecapLoadPhase: Equatable {
    case loading
    case shown
    case failed(String)
}

struct RecapViewer: View {
    let playback: RecapPlayback
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var phase: RecapLoadPhase = .loading
    @State private var reload: Int = 0

    var body: some View {
        let landscape: Bool = verticalSizeClass == .compact
        let ringing: CallView? = model.calls.incoming
        ZStack {
            Color.black
                .ignoresSafeArea()
            if landscape {
                HStack(spacing: 0) {
                    sideBar
                    page
                }
            } else {
                VStack(spacing: 0) {
                    topBar
                    page
                }
            }
            if let ringing {
                IncomingCallView(call: ringing)
                    .id(ringing.id)
                    .transition(.opacity)
                    .zIndex(3)
            }
        }
        .animation(.easeOut(duration: 0.26), value: ringing?.id)
        .environment(\.colorScheme, .dark)
        .statusBarHidden(landscape)
        .onAppear {
            model.recapShown(playback)
        }
        .onDisappear {
            model.recapGone(playback)
        }
        .onChange(of: ringing?.id) { _, id in
            model.recapRinging(playback, ringing: id != nil)
        }
    }

    private var page: some View {
        ZStack {
            RecapWebView(playback: playback, reload: reload) { (next: RecapLoadPhase) in
                phase = next
            } openExternally: { (url: URL) in
                openURL(url)
            }
            .opacity(phase == .shown ? 1 : 0.01)
            switch phase {
            case .loading:
                ProgressView()
                    .tint(Color.white)
                    .controlSize(.large)
                    .accessibilityLabel("Loading the recap")
            case .failed(let reason):
                failure(reason)
            case .shown:
                EmptyView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func failure(_ reason: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 28, weight: .regular))
                .foregroundStyle(Color.white.opacity(0.7))
            Text("Could not open the recap")
                .font(.crew(.headline))
                .foregroundStyle(Color.white)
                .multilineTextAlignment(.center)
            Text(verbatim: reason)
                .font(.crew(.footnote))
                .foregroundStyle(Color.white.opacity(0.7))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button {
                    phase = .loading
                    reload += 1
                } label: {
                    Text("Try again")
                        .font(.crew(.subheadline).weight(.semibold))
                        .foregroundStyle(Palette.onAccent)
                        .padding(.horizontal, 18)
                        .frame(minHeight: 40)
                        .background(Palette.accent, in: Capsule())
                }
                .buttonStyle(PressScale())
                Button {
                    openURL(playback.url)
                } label: {
                    Text("Open in Safari")
                        .font(.crew(.subheadline).weight(.medium))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 18)
                        .frame(minHeight: 40)
                        .glassCapsule(interactive: true)
                }
                .buttonStyle(PressScale())
            }
            .padding(.top, 4)
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: 420)
    }

    private var closeButton: some View {
        Button {
            model.closeRecap()
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Color.white)
                .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                .glassSurface(Circle(), interactive: true)
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel("Close")
    }

    private var safariIcon: some View {
        Button {
            openURL(playback.url)
        } label: {
            Image(systemName: "safari")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Color.white)
                .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                .glassSurface(Circle(), interactive: true)
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel("Open in Safari")
    }

    private var topBar: some View {
        HStack(spacing: 12) {
            closeButton
            Text(verbatim: playback.title)
                .font(.crew(.navTitle))
                .foregroundStyle(Color.white)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .accessibilityAddTraits(.isHeader)
            safariIcon
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    private var sideBar: some View {
        VStack(spacing: 12) {
            closeButton
            safariIcon
            Spacer(minLength: 0)
        }
        .padding(.leading, 8)
        .padding(.trailing, 8)
        .padding(.top, 8)
    }
}

struct RecapWebView: UIViewRepresentable {
    let playback: RecapPlayback
    let reload: Int
    let onPhase: (RecapLoadPhase) -> Void
    let openExternally: (URL) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(playback: playback, reload: reload, onPhase: onPhase, openExternally: openExternally)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore.default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.allowsAirPlayForMediaPlayback = true
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        playback.webView = webView
        webView.load(URLRequest(url: playback.url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onPhase = onPhase
        context.coordinator.openExternally = openExternally
        guard context.coordinator.reload != reload else { return }
        context.coordinator.reload = reload
        webView.load(URLRequest(url: playback.url))
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.pauseAllMediaPlayback(completionHandler: nil)
        webView.setMicrophoneCaptureState(.none, completionHandler: nil)
        webView.setCameraCaptureState(.none, completionHandler: nil)
        webView.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let playback: RecapPlayback
        var reload: Int
        var onPhase: (RecapLoadPhase) -> Void
        var openExternally: (URL) -> Void

        init(playback: RecapPlayback, reload: Int, onPhase: @escaping (RecapLoadPhase) -> Void, openExternally: @escaping (URL) -> Void) {
            self.playback = playback
            self.reload = reload
            self.onPhase = onPhase
            self.openExternally = openExternally
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onPhase(.shown)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            onPhase(.loading)
            webView.reload()
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
            decisionHandler(playback.allowsCapture(origin: origin, frame: frame, type: type) ? .grant : .deny)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
                openExternally(url)
            }
            return nil
        }

        private func failed(_ error: Error) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
            onPhase(.failed(ns.localizedDescription))
        }
    }
}
