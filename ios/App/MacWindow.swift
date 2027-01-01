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
    case findNext
    case findPrevious
    case searchChats
    case attach
    case record
    case save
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

    static var pageAtLaunch: Bool {
        #if CREW_PERF
        return UserDefaults.standard.string(forKey: "crewAgentPage") != "closed"
        #else
        return true
        #endif
    }

    static let pageAnimation: Animation = .smooth(duration: 0.3)

    private(set) var selection: CrewRoute? = nil
    var showInfo: Bool = MacRouter.pageAtLaunch
    private(set) var trail: CGFloat = 0
    private(set) var pageSettled: Bool = MacRouter.pageAtLaunch
    var pageAgent: String? = nil
    var sidebarHidden: Bool = false
    var chats: [MacChatEntry] = []
    var kept: [String] = []
    var canFindNext: Bool = false
    let files: ServerFileStack = ServerFileStack()
    private(set) var filesShown: Bool = false
    @ObservationIgnored private var pageUnderFiles: Bool = false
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

    func find() {
        perform(selectedChat == nil ? .searchChats : .find)
    }

    func toggleInfo() {
        guard let agentId = selectedChat else { return }
        let opening: Bool = !showInfo
        #if CREW_PERF
        SwitchProbe.shared.pane(opening ? "open" : "close")
        #endif
        if pageAgent != agentId {
            pageAgent = agentId
        }
        #if CREW_PERF
        SwitchProbe.shared.moved()
        #endif
        movePage(opening)
    }

    private func movePage(_ open: Bool) {
        withAnimation(MacRouter.pageAnimation) {
            showInfo = open
            followPage()
        } completion: { [weak self] in
            guard let self, self.pageSettled != self.showInfo else { return }
            self.pageSettled = self.showInfo
        }
    }

    func select(_ route: CrewRoute?) {
        guard selection != route else { return }
        selection = route
        followPage()
    }

    func setInfo(_ value: Bool) {
        showInfo = value
        pageSettled = value
        followPage()
    }

    func openFile(_ target: ServerFileTarget) {
        files.open(target)
        if !filesShown {
            filesShown = true
            pageUnderFiles = showInfo
            followPage()
        }
        guard showInfo else { return }
        movePage(false)
    }

    func openWorkspace() {
        openFile(.workspace)
    }

    func beforeServerChange(_ action: @escaping @MainActor () -> Void) {
        files.leave(.close) { [weak self] in
            guard let self else { return }
            self.files.clear()
            self.filesShown = false
            if self.pageUnderFiles { self.setInfo(true) }
            self.pageUnderFiles = false
            self.pageAgent = nil
            self.kept = []
            self.select(nil)
            action()
        }
    }

    func closeFiles() {
        files.leave(.close) { [weak self] in
            guard let self else { return }
            self.files.clear()
            self.filesShown = false
            self.followPage()
            if self.pageUnderFiles && !self.showInfo && self.selectedChat != nil {
                self.movePage(true)
            }
            self.pageUnderFiles = false
        }
    }

    func selectChat(at index: Int) {
        guard chats.indices.contains(index) else { return }
        perform(.select(.chat(chats[index].id)))
    }

    private func followPage() {
        let next: CGFloat = MacRouter.inlinePage && showInfo && selection?.chatId != nil && !filesShown ? MacWidth.page : 0
        if trail != next {
            trail = next
        }
    }

    func forget(_ gone: Set<String>) {
        guard !gone.isEmpty else { return }
        if let page = pageAgent, gone.contains(page) {
            pageAgent = nil
        }
        let left: [String] = kept.filter { !gone.contains($0) }
        if left != kept {
            kept = left
        }
    }

    func preparePage(_ agentId: String) {
        guard MacRouter.inlinePage, pageAgent != agentId, selectedChat == agentId else { return }
        pageAgent = agentId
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
        if route == .inbox || route == .flock { return selection == route }
        return selection.agentId != nil && selection.agentId == route.agentId
    }
}

struct MacSplitView: View {
    @Binding var path: [CrewRoute]
    @Binding var showSettings: Bool
    @Binding var showNewAgent: Bool
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router
    @State private var columns: NavigationSplitViewVisibility = .all

    var body: some View {
        let chats: [MacChatEntry] = model.state.chatList().rows.map { (item: ChatListItem) -> MacChatEntry in
            MacChatEntry(id: item.id, name: item.row.name)
        }
        NavigationSplitView(columnVisibility: $columns) {
            ChatListScreen(path: choosing, showSettings: $showSettings, showNewAgent: $showNewAgent)
                .toolbar(removing: .sidebarToggle)
                .navigationSplitViewColumnWidth(min: 260, ideal: 330, max: 440)
        } detail: {
            if MacRouter.inlinePage {
                MacPagePane(agentId: path.first?.chatId) {
                    chatColumn
                }
            } else {
                MacFileSplit {
                    chatColumn
                }
                .inspector(isPresented: info) {
                    inspector
                        .inspectorColumnWidth(min: 280, ideal: MacChrome.page, max: 440)
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: path.first, initial: true) { _, route in
            router.select(route)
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
        .onChange(of: model.state.agents.map(\.id)) { old, new in
            router.forget(Set(old).subtracting(new))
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
                router.setInfo(value)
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
                ChatView(agentId: agentId)
                    .id(agentId)
            }
        case .info(let agentId):
            AgentPanelView(agentId: agentId)
                .id(agentId)
        case .inbox:
            InboxView(path: choosing)
        case .flock:
            FlockView(openChat: { (agentId: String) in path = [.chat(agentId)] })
        case nil:
            MacEmptyDetail()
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
        case .flock:
            FlockView(openChat: { (agentId: String) in path = [.chat(agentId)] })
        }
    }

    @ViewBuilder
    private var inspector: some View {
        if info.wrappedValue, let agentId = path.first?.chatId {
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
        case .searchChats:
            if columns == .detailOnly {
                columns = .all
            }
        case .find, .findNext, .findPrevious, .attach, .record, .save:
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

struct MacPagePane<Chat: View>: View {
    let agentId: String?
    @ViewBuilder let chat: Chat

    var body: some View {
        ZStack(alignment: .trailing) {
            MacFileSplit {
                chat
            }
            MacPageColumn(agentId: agentId)
        }
    }
}

struct MacPageColumn: View {
    let agentId: String?
    @Environment(MacRouter.self) private var router

    var body: some View {
        let open: Bool = router.showInfo && agentId != nil
        MacPageContent(agentId: open ? agentId : router.pageAgent)
            .offset(x: open ? 0 : MacWidth.page + 1)
            .accessibilityHidden(!(router.pageSettled && agentId != nil))
    }
}

struct MacPageContent: View {
    let agentId: String?

    var body: some View {
        ZStack {
            Palette.canvas
            if let agentId {
                NavigationStack {
                    AgentPanelView(agentId: agentId, inspector: true)
                }
                .id(agentId)
            }
        }
        .frame(width: MacWidth.page)
        .frame(maxHeight: .infinity)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(Palette.separator)
                .frame(width: 0.5)
        }
    }
}

struct MacChatDeck: View {
    let agentId: String
    @Environment(MacRouter.self) private var router

    var body: some View {
        let ids: [String] = router.deck(showing: agentId)
        ZStack {
            ForEach(ids.sorted(), id: \.self) { (id: String) in
                let shown: Bool = id == agentId
                ChatView(agentId: id, active: shown)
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

struct MacCallPane: ViewModifier {
    @Binding var path: [CrewRoute]
    @Environment(CrewModel.self) private var model

    func body(content: Content) -> some View {
        let calls: CallController = model.calls
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                MacCallStrip().macTrailPadding()
            }
            .accessibilityHidden(calls.coversScreen)
            .overlay {
                CallOverlay()
                    .macTrailPadding()
            }
            .onChange(of: path.first) { _, route in
                guard let session = calls.session else { return }
                if route != .chat(session.agentId) || calls.line.socket != model.serverURL {
                    calls.minimize()
                }
            }
            .onChange(of: calls.session != nil, initial: true) { _, active in
                if active, let session = calls.session, calls.line.socket == model.serverURL,
                   path.first?.chatId == nil, model.state.agent(session.agentId) != nil {
                    path = [.chat(session.agentId)]
                }
            }
    }
}

struct MacCallPageButton: View {
    @Environment(MacRouter.self) private var router

    var body: some View {
        if router.selectedChat != nil && !router.showInfo {
            MeetingButton(icon: "sidebar.right", label: "Show the agent page", fill: .clear) {
                router.toggleInfo()
            }
        }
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
    @AppStorage(InterfaceZoom.key) private var zoom: Double = InterfaceZoom.standard

    func body(content: Content) -> some View {
        content
            .background {
                MacWindowSetup(zoom: InterfaceZoom.level(zoom))
                    .frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
            #if DEBUG
            .overlay {
                if let mode = HitUpdateHook.mode {
                    HitUpdateProbeView(mode: mode)
                }
            }
            #endif
            .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
    }
}

struct MacWindowSetup: UIViewRepresentable {
    let zoom: Double

    func makeUIView(context: Context) -> MacWindowProbe {
        let probe: MacWindowProbe = MacWindowProbe()
        probe.zoom = zoom
        return probe
    }

    func updateUIView(_ uiView: MacWindowProbe, context: Context) {
        uiView.zoom = zoom
    }
}

final class MacWindowProbe: UIView {
    static let minimumSize: CGSize = CGSize(width: 860, height: 560)
    static let standardSize: CGSize = CGSize(width: 1240, height: 820)
    static let sizedKey: String = "crew.mac.windowSized"

    var zoom: Double = InterfaceZoom.standard {
        didSet {
            anchor?.zoom = CGFloat(zoom)
            if zoom != oldValue && !sizing {
                window?.windowScene?.sizeRestrictions?.minimumSize = minimum(MacWindowProbe.minimumSize)
            }
        }
    }
    private weak var configured: UIWindowScene?
    private weak var anchor: MacZoomAnchor?
    private var sizing: Bool = false

    private func minimum(_ base: CGSize) -> CGSize {
        let screen: CGSize = window?.windowScene?.screen.bounds.size ?? .zero
        let size: (width: Double, height: Double) = InterfaceZoom.minimumWindow(base: (Double(base.width), Double(base.height)), zoom: zoom, screen: (Double(screen.width), Double(screen.height)))
        return CGSize(width: size.width, height: size.height)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let scene = window?.windowScene, configured !== scene else { return }
        configured = scene
        scene.title = "Crew"
        if let window {
            let anchor: MacZoomAnchor = MacZoomAnchor(frame: window.bounds)
            window.insertSubview(anchor, at: 0)
            self.anchor = anchor
            anchor.zoom = CGFloat(zoom)
        }
        if let titlebar = scene.titlebar {
            titlebar.titleVisibility = .hidden
            titlebar.toolbar = nil
        }
        guard let limits = scene.sizeRestrictions else { return }
        let defaults: UserDefaults = UserDefaults.standard
        guard !defaults.bool(forKey: MacWindowProbe.sizedKey) else {
            limits.minimumSize = minimum(MacWindowProbe.minimumSize)
            return
        }
        defaults.set(true, forKey: MacWindowProbe.sizedKey)
        let standard: CGSize = minimum(MacWindowProbe.standardSize)
        sizing = true
        limits.minimumSize = standard
        limits.maximumSize = standard
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            limits.minimumSize = self?.minimum(MacWindowProbe.minimumSize) ?? MacWindowProbe.minimumSize
            limits.maximumSize = CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
            self?.sizing = false
        }
    }
}
#endif
