import SwiftUI
import UIKit
import CrewKit

enum MacPanePart: String, CaseIterable {
    case chat
    case header
    case list
    case composer
}

#if targetEnvironment(macCatalyst)

@MainActor
final class MacPaneDiag {
    static let shared: MacPaneDiag = MacPaneDiag()

    private final class Weak {
        weak var view: UIView?

        init(_ view: UIView) {
            self.view = view
        }
    }

    private var shown: String? = nil
    private var probes: [String: Weak] = [:]
    private var lists: [String: (content: Double, width: Double)] = [:]
    private var lastKey: String = ""
    private var logged: Set<String> = []
    private var due: String? = nil
    private var timer: Timer?

    private func slot(_ agentId: String, _ part: MacPanePart) -> String {
        "\(agentId)|\(part.rawValue)"
    }

    func register(_ view: UIView, agentId: String, part: MacPanePart) {
        probes[slot(agentId, part)] = Weak(view)
    }

    func opened(_ agentId: String) {
        shown = agentId
        schedule("open", after: 0.6)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.shown == agentId else { return }
                self.check("settled")
            }
        }
        if timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] (_: Timer) in
                MainActor.assumeIsolated {
                    self?.check("check")
                }
            }
        }
    }

    func closed(_ agentId: String) {
        guard shown == agentId else { return }
        shown = nil
    }

    func moved(_ agentId: String) {
        guard shown == agentId else { return }
        schedule("layout", after: 0.5)
    }

    func list(_ agentId: String, content: Double, width: Double) {
        lists[agentId] = (content, width)
        moved(agentId)
    }

    private func schedule(_ reason: String, after delay: Double) {
        let waiting: Bool = due != nil
        if due != "open" {
            due = reason
        }
        guard !waiting else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let reason = self.due else { return }
                self.due = nil
                self.check(reason)
            }
        }
    }

    private func check(_ reason: String) {
        guard let agentId = shown, !MacWindowDiag.shared.isResizing else { return }
        guard let geometry = measure(agentId) else { return }
        let problems: [String] = geometry.problems
        let chat: CGRect = geometry.parts.first(where: { $0.name == MacPanePart.chat.rawValue })?.frame ?? .zero
        let key: String = "\(geometry.root) \(chat) " + problems.joined()
        let first: Bool = reason == "open" && !logged.contains(agentId)
        guard first || key != lastKey || (reason == "open" && !problems.isEmpty) else { return }
        lastKey = key
        logged.insert(agentId)
        var lines: [String] = ["\(reason) · chat \(agentId) · \(problems.isEmpty ? "fits" : "MISMATCH") · \(geometry.line)"]
        lines.append(contentsOf: problems)
        AppHealth.shared.log("pane", lines.joined(separator: "\n"))
    }

    private func measure(_ agentId: String) -> ChatPaneGeometry? {
        guard let chat = probes[slot(agentId, .chat)]?.view, let window = chat.window, let host = window.rootViewController?.view else { return nil }
        var parts: [ChatPaneGeometry.Part] = []
        for part in MacPanePart.allCases {
            guard let view = probes[slot(agentId, part)]?.view, view.window === window else { continue }
            parts.append(ChatPaneGeometry.Part(name: part.rawValue, frame: view.convert(view.bounds, to: host)))
        }
        var chain: [ChatPaneGeometry.Part] = []
        var previous: CGRect? = nil
        var current: UIView? = chat.superview
        while let view = current, view !== host, chain.count < 16 {
            let frame: CGRect = view.convert(view.bounds, to: host)
            if frame != previous {
                chain.append(ChatPaneGeometry.Part(name: MacPaneDiag.name(view), frame: frame))
                previous = frame
            }
            current = view.superview
        }
        let list = lists[agentId]
        return ChatPaneGeometry(zoom: Double(host.transform.a), root: host.bounds.size, parts: parts, listContent: list?.content, listWidth: list?.width, chain: chain)
    }

    private static func name(_ view: UIView) -> String {
        let full: String = String(describing: type(of: view))
        guard let cut = full.firstIndex(of: "<") else { return full }
        return String(full[..<cut])
    }
}

struct MacPaneProbe: UIViewRepresentable {
    let agentId: String
    let part: MacPanePart

    func makeUIView(context: Context) -> MacPaneProbeView {
        let view: MacPaneProbeView = MacPaneProbeView()
        view.place(agentId: agentId, part: part)
        return view
    }

    func updateUIView(_ uiView: MacPaneProbeView, context: Context) {
        uiView.place(agentId: agentId, part: part)
    }
}

final class MacPaneProbeView: UIView {
    private var agentId: String = ""
    private var part: MacPanePart = .chat

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func place(agentId: String, part: MacPanePart) {
        guard self.agentId != agentId || self.part != part else { return }
        self.agentId = agentId
        self.part = part
        MacPaneDiag.shared.register(self, agentId: agentId, part: part)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil, !agentId.isEmpty else { return }
        MacPaneDiag.shared.register(self, agentId: agentId, part: part)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !agentId.isEmpty else { return }
        MacPaneDiag.shared.moved(agentId)
    }
}

struct MacPaneListWidth: ViewModifier {
    let agentId: String

    private struct Widths: Equatable {
        var content: CGFloat
        var width: CGFloat
    }

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content
                .onScrollGeometryChange(for: Widths.self) { (geometry: ScrollGeometry) in
                    Widths(content: geometry.contentSize.width, width: geometry.containerSize.width)
                } action: { _, widths in
                    MacPaneDiag.shared.list(agentId, content: Double(widths.content), width: Double(widths.width))
                }
        } else {
            content
        }
    }
}
#endif

extension View {
    @ViewBuilder
    func macPaneProbe(_ agentId: String, _ part: MacPanePart) -> some View {
        #if targetEnvironment(macCatalyst)
        background {
            MacPaneProbe(agentId: agentId, part: part)
                .accessibilityHidden(true)
        }
        #else
        self
        #endif
    }

    @ViewBuilder
    func macPaneListWidth(_ agentId: String) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacPaneListWidth(agentId: agentId))
        #else
        self
        #endif
    }
}
