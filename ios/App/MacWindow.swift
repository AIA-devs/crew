#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

enum MacAction: Equatable {
    case select(CrewRoute)
    case next
    case previous
    case settings
    case find
    case attach
}

struct MacRequest: Equatable {
    let serial: Int
    let action: MacAction
}

struct MacChatEntry: Equatable, Identifiable {
    let id: String
    let name: String
}

@MainActor
@Observable
final class MacRouter {
    static var keptChats: Int {
        #if CREW_PERF
        let value: Int = UserDefaults.standard.integer(forKey: "crewKeepChats")
        return value > 0 ? value : 3
        #else
        return 3
        #endif
    }

    static var inlinePage: Bool {
        #if CREW_PERF
        return UserDefaults.standard.string(forKey: "crewAgentPane") != "inspector"
        #else
        return true
        #endif
    }

    static let pageAnimation: Animation = .smooth(duration: 0.3)

    var selection: CrewRoute? = nil
    var showInfo: Bool = false
    var pageHeld: Bool = false
    var deckNarrow: Bool = false
    var paging: Bool = false
    var pagePrepared: String? = nil
    @ObservationIgnored private var pageWaiting: Bool = false
    var sidebarHidden: Bool = false
    var chats: [MacChatEntry] = []
    var kept: [String] = []
    private(set) var request: MacRequest? = nil
    @ObservationIgnored private var serial: Int = 0

    func deck(showing agentId: String) -> [String] {
        var next: [String] = kept.filter { $0 != agentId }
        next.append(agentId)
        let limit: Int = max(1, MacRouter.keptChats)
        if next.count > limit {
            next.removeFirst(next.count - limit)
        }
        return next
    }

    var selectedChat: String? {
        selection?.chatId
    }

    func perform(_ action: MacAction) {
        serial += 1
        request = MacRequest(serial: serial, action: action)
    }

    func toggleInfo() {
        guard selectedChat != nil else { return }
        #if CREW_PERF
        SwitchProbe.shared.pane(showInfo || pageWaiting ? "close" : "open")
        #endif
        if showInfo {
            #if CREW_PERF
            SwitchProbe.shared.moved()
            #endif
            paging = true
            withAnimation(MacRouter.pageAnimation) {
                showInfo = false
            } completion: { [weak self] in
                guard let self, !self.showInfo, !self.pageWaiting else { return }
                self.pageHeld = false
                self.deckNarrow = false
                self.paging = false
            }
        } else if pageWaiting {
            pageWaiting = false
            pageHeld = false
        } else if pageHeld || !MacRouter.inlinePage || (pagePrepared != nil && pagePrepared == selectedChat) {
            pageHeld = true
            #if CREW_PERF
            SwitchProbe.shared.moved()
            #endif
            openPage()
        } else {
            pageWaiting = true
            pageHeld = true
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(250))
                self?.pageReady()
            }
        }
    }

    func pageReady() {
        guard pageWaiting else { return }
        pageWaiting = false
        #if CREW_PERF
        SwitchProbe.shared.moved()
        #endif
        openPage()
    }

    private func openPage() {
        paging = true
        withAnimation(MacRouter.pageAnimation) {
            showInfo = true
        } completion: { [weak self] in
            guard let self, self.showInfo else { return }
            self.deckNarrow = true
            self.paging = false
        }
    }

    func name(_ agentId: String) -> String {
        chats.first(where: { $0.id == agentId })?.name ?? agentId
    }

    func neighbour(_ step: Int) -> String? {
        guard !chats.isEmpty else { return nil }
        guard let current = selectedChat, let index = chats.firstIndex(where: { $0.id == current }) else {
            return step > 0 ? chats.first?.id : chats.last?.id
        }
        let count: Int = chats.count
        return chats[((index + step) % count + count) % count].id
    }

    func isSelected(_ route: CrewRoute) -> Bool {
        guard let selection else { return false }
        if route == .inbox { return selection == .inbox }
        return selection.agentId != nil && selection.agentId == route.agentId
    }
}

struct MacSplitView: View {
    @Binding var path: [CrewRoute]
    @Binding var showSettings: Bool
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router
    @State private var columns: NavigationSplitViewVisibility = .all

    var body: some View {
        let chats: [MacChatEntry] = model.state.chatList().rows.map { (item: ChatListItem) -> MacChatEntry in
            MacChatEntry(id: item.id, name: item.row.name)
        }
        NavigationSplitView(columnVisibility: $columns) {
            ChatListScreen(path: choosing, showSettings: $showSettings)
                .toolbar(removing: .sidebarToggle)
                .navigationSplitViewColumnWidth(min: 260, ideal: 330, max: 440)
        } detail: {
            if MacRouter.inlinePage {
                let held: Bool = router.pageHeld && path.first?.chatId != nil
                let pageAgent: String? = info.wrappedValue || held ? path.first?.chatId : router.pagePrepared
                GeometryReader { (proxy: GeometryProxy) in
                    let width: CGFloat = proxy.size.width
                    HStack(spacing: 0) {
                        chatColumn
                            .environment(\.macChatWidth, width > 0 ? width - (info.wrappedValue || held ? MacChrome.page : 0) : nil)
                            .environment(\.macDeckWidth, width > 0 ? width - (router.deckNarrow ? MacChrome.page : 0) : nil)
                            .environment(\.macPaneWidth, width > 0 ? width : nil)
                        MacPageColumn(width: info.wrappedValue ? MacChrome.page : 0, agentId: pageAgent)
                    }
                    .frame(width: width, height: proxy.size.height, alignment: .leading)
                }
                .task(id: path.first?.chatId) {
                    let agentId: String? = path.first?.chatId
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled, router.pagePrepared != agentId else { return }
                    router.pagePrepared = agentId
                }
            } else {
                chatColumn
                    .inspector(isPresented: info) {
                        inspector
                            .inspectorColumnWidth(min: 280, ideal: MacChrome.page, max: 440)
                    }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: path.first, initial: true) { _, route in
            if router.selection != route {
                router.selection = route
            }
        }
        .onChange(of: chats, initial: true) { _, list in
            if router.chats != list {
                router.chats = list
            }
        }
        .onChange(of: columns, initial: true) { _, value in
            let hidden: Bool = value == .detailOnly
            if router.sidebarHidden != hidden {
                router.sidebarHidden = hidden
            }
        }
        .onChange(of: router.request) { _, request in
            if let request {
                handle(request.action)
            }
        }
    }

    private var choosing: Binding<[CrewRoute]> {
        Binding(get: { [] }, set: { (routes: [CrewRoute]) in
            if let route = routes.last {
                path = [route]
            }
        })
    }

    private var pushed: Binding<[CrewRoute]> {
        Binding(get: { Array(path.dropFirst()) }, set: { (routes: [CrewRoute]) in
            path = Array(path.prefix(1)) + routes
        })
    }

    private var chatColumn: some View {
        NavigationStack(path: pushed) {
            root
                .navigationDestination(for: CrewRoute.self) { (route: CrewRoute) in
                    destination(route)
                }
        }
        .modifier(MacCallPane(path: $path))
    }

    private var info: Binding<Bool> {
        Binding(get: {
            router.showInfo && path.first?.chatId != nil
        }, set: { (value: Bool) in
            if path.first?.chatId != nil {
                router.showInfo = value
                router.pageHeld = value
            }
        })
    }

    @ViewBuilder
    private var root: some View {
        switch path.first {
        case .chat(let agentId):
            if MacRouter.keptChats > 1 {
                MacChatDeck(agentId: agentId)
            } else {
                ZStack {
                    MacMoveSpacer()
                    ChatView(agentId: agentId)
                        .id(agentId)
                }
            }
        case .info(let agentId):
            AgentPanelView(agentId: agentId)
                .id(agentId)
                .safeAreaInset(edge: .top, spacing: 0) {
                    MacCallStrip()
                }
        case .inbox:
            InboxView(path: choosing)
                .safeAreaInset(edge: .top, spacing: 0) {
                    MacCallStrip()
                }
        case nil:
            MacEmptyDetail()
                .safeAreaInset(edge: .top, spacing: 0) {
                    MacCallStrip()
                }
        }
    }

    @ViewBuilder
    private func destination(_ route: CrewRoute) -> some View {
        switch route {
        case .chat(let agentId):
            ChatView(agentId: agentId)
        case .info(let agentId):
            AgentPanelView(agentId: agentId)
        case .inbox:
            InboxView(path: choosing)
        }
    }

    @ViewBuilder
    private var inspector: some View {
        if info.wrappedValue || router.pageHeld, let agentId = path.first?.chatId {
            NavigationStack {
                AgentPanelView(agentId: agentId, inspector: true)
            }
            .id(agentId)
        }
    }

    private func handle(_ action: MacAction) {
        switch action {
        case .select(let route):
            path = [route]
        case .next:
            step(1)
        case .previous:
            step(-1)
        case .settings:
            openSettings()
        case .find:
            if columns == .detailOnly {
                columns = .all
            }
        case .attach:
            break
        }
    }

    private func step(_ offset: Int) {
        guard let agentId = router.neighbour(offset) else { return }
        path = [.chat(agentId)]
    }

    private func openSettings() {
        guard !showSettings else { return }
        if ScreenPresentations.dismissAll() {
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 700_000_000)
                showSettings = true
            }
            return
        }
        showSettings = true
    }
}

struct MacPageColumn: View, Animatable {
    var width: CGFloat
    let agentId: String?
    @Environment(MacRouter.self) private var router

    var animatableData: CGFloat {
        get { width }
        set { width = newValue }
    }

    var body: some View {
        ZStack(alignment: .leading) {
            if let agentId {
                NavigationStack {
                    AgentPanelView(agentId: agentId, inspector: true)
                }
                .id(agentId)
                .frame(width: MacChrome.page)
                .accessibilityHidden(width < 0.5)
                .onAppear {
                    DispatchQueue.main.async {
                        router.pageReady()
                    }
                }
            }
        }
        .frame(width: width, alignment: .leading)
        .clipped()
        .overlay(alignment: .leading) {
            if width > 0.5 {
                Rectangle()
                    .fill(Palette.separator)
                    .frame(width: 0.5)
            }
        }
    }
}

struct MacChatDeck: View {
    let agentId: String
    @Environment(MacRouter.self) private var router
    @Environment(\.macChatWidth) private var chatWidth: CGFloat?
    @Environment(\.macDeckWidth) private var deckWidth: CGFloat?

    var body: some View {
        let ids: [String] = router.deck(showing: agentId)
        ZStack {
            MacMoveSpacer()
            ForEach(ids.sorted(), id: \.self) { (id: String) in
                let shown: Bool = id == agentId
                ChatView(agentId: id, active: shown)
                    .environment(\.macChatWidth, shown ? chatWidth : deckWidth)
                    .frame(width: shown ? nil : deckWidth)
                    .opacity(shown ? 1 : 0)
                    .allowsHitTesting(shown)
                    .accessibilityHidden(!shown)
                    .zIndex(shown ? 1 : 0)
            }
        }
        .onChange(of: ids, initial: true) { _, value in
            if router.kept != value {
                router.kept = value
            }
        }
        .onDisappear {
            router.kept = []
        }
    }
}

struct MacMoveSpacer: View {
    @Environment(MacRouter.self) private var router
    @Environment(\.macPaneWidth) private var paneWidth: CGFloat?

    var body: some View {
        Color.clear
            .frame(width: router.paging ? paneWidth ?? 0 : 0, height: 0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

struct MacCallPane: ViewModifier {
    @Binding var path: [CrewRoute]
    @Environment(CrewModel.self) private var model

    func body(content: Content) -> some View {
        let calls: CallController = model.calls
        content
            .accessibilityHidden(calls.coversScreen)
            .overlay {
                CallOverlay()
            }
            .onChange(of: path.first) { _, route in
                if let agentId = shown, route != CrewRoute.chat(agentId) {
                    calls.minimize()
                }
            }
            .onChange(of: shown, initial: true) { _, agentId in
                if let agentId, path.first != CrewRoute.chat(agentId) {
                    path = [.chat(agentId)]
                }
            }
    }

    private var shown: String? {
        let calls: CallController = model.calls
        guard let session = calls.session, !calls.minimized else { return nil }
        return session.agentId
    }
}

struct MacEmptyDetail: View {
    var body: some View {
        ContentUnavailableView {
            Label("No chat selected", systemImage: "bubble.left.and.bubble.right")
        } description: {
            Text("Choose a chat in the list.")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }
}

struct MacWindow: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background {
                MacWindowSetup()
                    .frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
            .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
    }
}

struct MacWindowSetup: UIViewRepresentable {
    func makeUIView(context: Context) -> MacWindowProbe {
        MacWindowProbe()
    }

    func updateUIView(_ uiView: MacWindowProbe, context: Context) {}
}

final class MacWindowProbe: UIView {
    static let minimumSize: CGSize = CGSize(width: 860, height: 560)
    static let standardSize: CGSize = CGSize(width: 1240, height: 820)
    static let sizedKey: String = "crew.mac.windowSized"

    private weak var configured: UIWindowScene?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let scene = window?.windowScene, configured !== scene else { return }
        configured = scene
        scene.title = "Crew"
        if let titlebar = scene.titlebar {
            titlebar.titleVisibility = .hidden
            titlebar.toolbar = nil
        }
        guard let limits = scene.sizeRestrictions else { return }
        let defaults: UserDefaults = UserDefaults.standard
        guard !defaults.bool(forKey: MacWindowProbe.sizedKey) else {
            limits.minimumSize = MacWindowProbe.minimumSize
            return
        }
        defaults.set(true, forKey: MacWindowProbe.sizedKey)
        limits.minimumSize = MacWindowProbe.standardSize
        limits.maximumSize = MacWindowProbe.standardSize
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            limits.minimumSize = MacWindowProbe.minimumSize
            limits.maximumSize = CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        }
    }
}
#endif
