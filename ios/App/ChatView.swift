import SwiftUI
import UIKit
import CrewKit

enum ChatRow: Identifiable {
    case unread
    case item(TimelineItem, BubbleLayout, TickState?)

    var id: String {
        switch self {
        case .unread: return UnreadDivider.itemId
        case .item(let item, _, _): return item.id
        }
    }

    static func build(_ items: [TimelineItem], divider: UnreadDivider, tick: (Message) -> TickState? = { _ in nil }) -> [ChatRow] {
        var breaks: Set<String> = []
        if let id = divider.messageId {
            breaks.insert(ChatDay.messageId(id))
        }
        let layouts: [String: BubbleLayout] = BubbleGrouping.layout(items, breaks: breaks)
        var rows: [ChatRow] = []
        rows.reserveCapacity(items.count + 1)
        for item in items {
            var mark: TickState? = nil
            if case .message(let message) = item {
                if divider.isBefore(message) {
                    rows.append(.unread)
                }
                mark = tick(message)
            }
            let layout: BubbleLayout = layouts[item.id] ?? BubbleLayout(side: nil, groupStart: true, tail: false)
            rows.append(.item(item, layout, mark))
        }
        return rows
    }
}

struct ChatRows {
    var rows: [ChatRow]
    var empty: Bool
}

final class ChatRowsCache {
    struct Key: Equatable {
        var messages: [Message]
        var pending: [OutboxItem]
        var typing: Bool
        var divider: UnreadDivider
        var day: String
        var deliveredUpTo: Int?
        var readUpTo: Int?
    }

    private var key: Key?
    private var value: ChatRows = ChatRows(rows: [], empty: true)

    func rows(_ next: Key, now: Date, calendar: Calendar) -> ChatRows {
        if let key, key == next {
            return value
        }
        let items: [TimelineItem] = CrewState.timeline(messages: next.messages, pending: next.pending, typing: next.typing, now: now, calendar: calendar)
        let rows: [ChatRow] = ChatRow.build(items, divider: next.divider) { (message: Message) -> TickState? in
            guard Ticks.carriesTicks(message) else { return nil }
            return Ticks.state(messageId: message.id, deliveredUpTo: next.deliveredUpTo, readUpTo: next.readUpTo)
        }
        key = next
        value = ChatRows(rows: rows, empty: items.isEmpty)
        return value
    }
}

struct ChatView: View {
    static let bottomId: String = "chat-bottom"

    let agentId: String
    var active: Bool = true
    @Environment(CrewModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var rowsCache: ChatRowsCache = ChatRowsCache()
    @State private var dividerRequest: Int = 0
    @State private var atBottom: Bool = true
    @State private var unseen: Int = 0
    @State private var flashId: Int? = nil
    @State private var toast: String? = nil
    @State private var scrollRequest: Int = 0
    @State private var divider: UnreadDivider? = nil
    @State private var placed: Bool = false
    @State private var regainedAt: Date? = nil
    @State private var leftAtBottom: Bool = false
    @State private var pinRequest: Int = 0
    @State private var viewer: ImageViewerItem? = nil
    @State private var answerSheet: AnswerSheetItem? = nil

    var body: some View {
        let agentName: String = model.agentName(agentId)
        let requested: Message? = model.questionRequest.flatMap { (link: CardLink) in
            link.agentId == agentId ? model.state.openQuestion(agentId: agentId, questionId: link.questionId) : nil
        }
        let timeline: ChatRows = timelineRows()
        ScrollViewReader { (proxy: ScrollViewProxy) in
            messageList(rows: timeline.rows, empty: timeline.empty, agentName: agentName, proxy: proxy)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ChatComposer(agentId: agentId, agentName: agentName, active: active, onSent: {
                scrollRequest += 1
            }, onToast: { (text: String) in
                show(toast: text)
            })
            .macTrailPadding(active)
            .macPaneProbe(agentId, .composer)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            ChatTopBar(agentId: agentId)
                .macTrailPadding(active)
                .macPaneProbe(agentId, .header)
        }
        .macPaneProbe(agentId, .chat)
        .toolbar(.hidden, for: .navigationBar)
        .overlay(alignment: .bottom) {
            if let toast {
                ToastLabel(text: toast)
                    .padding(.bottom, 110)
                    .macTrailShift(0.5)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
            }
        }
        .fullScreenCover(item: $viewer) { (item: ImageViewerItem) in
            ImageViewer(item: item)
                .environment(model)
        }
        .serverFileLinks()
        #if targetEnvironment(macCatalyst)
        .modifier(MacFileDrop(agentId: agentId, enabled: active, onToast: { (text: String) in
            show(toast: text)
        }))
        #endif
        .sheet(item: $answerSheet) { (item: AnswerSheetItem) in
            AnswerSheet(message: item.message, card: item.card, agentName: agentName) { (value: String) in
                model.answer(agentId: agentId, questionId: item.card.questionId, value: value)
            }
            .environment(model)
        }
        .task(id: requested?.id) {
            guard let requested, let card = requested.question else { return }
            try? await Task.sleep(nanoseconds: 400_000_000)
            guard !Task.isCancelled else { return }
            answerSheet = AnswerSheetItem(message: requested, card: card)
            model.questionRequest = nil
        }
        .onDisappear {
            if model.questionRequest?.agentId == agentId {
                model.questionRequest = nil
            }
            #if targetEnvironment(macCatalyst)
            MacPaneDiag.shared.closed(agentId)
            #endif
        }
        .onAppear {
            #if CREW_PERF
            SwitchProbe.shared.appeared(agentId)
            #endif
            #if targetEnvironment(macCatalyst)
            if active {
                MacPaneDiag.shared.opened(agentId)
            }
            #endif
            if divider == nil {
                divider = currentDivider
            }
        }
        .onChange(of: scenePhase) { old, phase in
            if phase == .active {
                regainedAt = Date()
                regain()
                if leftAtBottom {
                    pinRequest += 1
                }
            } else if old == .active {
                leftAtBottom = atBottom
            }
        }
        .onChange(of: model.state.snapshotCount) { _, _ in
            guard leftAtBottom, let regainedAt, Date().timeIntervalSince(regainedAt) < 10 else { return }
            leftAtBottom = false
            pinRequest += 1
        }
        .onChange(of: model.state.agent(agentId)?.unread ?? 0) { _, unread in
            guard unread > 0, scenePhase == .active, active else { return }
            if let regainedAt, Date().timeIntervalSince(regainedAt) < 20 {
                regain()
            }
            model.markRead(agentId)
        }
        .onChange(of: active) { _, shown in
            #if targetEnvironment(macCatalyst)
            if shown {
                MacPaneDiag.shared.opened(agentId)
            } else {
                MacPaneDiag.shared.closed(agentId)
            }
            #endif
            guard shown else { return }
            #if CREW_PERF
            SwitchProbe.shared.appeared(agentId)
            #endif
            regainedAt = Date()
            if regain() {
                dividerRequest += 1
            }
            model.markRead(agentId)
        }
    }

    private func timelineRows() -> ChatRows {
        #if CREW_PERF
        let started: CFTimeInterval = CACurrentMediaTime()
        defer { SwitchProbe.shared.spend("rows", since: started) }
        #endif
        let state: CrewState = model.state
        let outbox: [OutboxItem] = model.outbox
        let agent: AgentView? = state.agent(agentId)
        let now: Date = Date()
        let calendar: Calendar = Calendar.current
        let key = ChatRowsCache.Key(
            messages: state.messages(for: agentId),
            pending: CrewState.chatPending(outbox, agentId: agentId),
            typing: state.wantsTyping(agentId: agentId, outbox: outbox, now: now),
            divider: currentDivider,
            day: ChatDay.key(now, calendar: calendar),
            deliveredUpTo: agent?.deliveredUpTo,
            readUpTo: agent?.readUpTo
        )
        return rowsCache.rows(key, now: now, calendar: calendar)
    }

    private var currentDivider: UnreadDivider {
        if let divider { return divider }
        return UnreadDivider(mark: UnreadMark(agent: model.state.agent(agentId)), messages: model.state.shownMessages(agentId: agentId))
    }

    private var actions: ChatActions {
        ChatActions(agentId: agentId, agentName: model.agentName(agentId), onJump: { (id: Int) in
            requestJump(id)
        }, onOpenImages: { (images: [Attachment], index: Int) in
            viewer = ImageViewerItem(images: images, index: index)
        }, onToast: { (text: String) in
            show(toast: text)
        })
    }

    @State private var jumpRequest: JumpRequest? = nil
    @State private var shownPages: ShownPages = ShownPages()

    struct ChatPage: Identifiable {
        let id: String
        let rows: Range<Int>
    }

    private final class ShownPages {
        var ids: Set<String> = []
    }

    private struct AnswerSheetItem: Identifiable {
        let message: Message
        let card: QuestionCard

        var id: Int { message.id }
    }

    private struct JumpRequest: Equatable {
        let id: Int
        let serial: Int
    }

    private func requestJump(_ id: Int) {
        jumpRequest = JumpRequest(id: id, serial: (jumpRequest?.serial ?? 0) + 1)
    }

    private func messageList(rows: [ChatRow], empty: Bool, agentName: String, proxy: ScrollViewProxy) -> some View {
        let lastKey: String = ChatView.lastKey(rows)
        let handlers: ChatActions = actions
        let tail: Int = ChatView.tailStart(rows.count)
        ChatPlaceProbe.shared.note("list rows \(rows.count) tail \(tail) agents \(model.state.agents.count) conn \(model.state.connection)")
        return ScrollView {
            LazyVStack(spacing: 0) {
                if empty {
                    ChatIntro(agentId: agentId, agentName: agentName)
                }
                if TracksBottom.byGeometry {
                    ForEach(ChatView.pages(before: tail)) { (page: ChatPage) in
                        VStack(spacing: 0) {
                            ForEach(rows[page.rows]) { (row: ChatRow) in
                                rowView(row, actions: handlers)
                                    .id(row.id)
                            }
                        }
                        .id(page.id)
                        .onAppear {
                            shownPages.ids.insert(page.id)
                        }
                        .onDisappear {
                            shownPages.ids.remove(page.id)
                        }
                    }
                } else {
                    ForEach(rows[..<tail]) { (row: ChatRow) in
                        rowView(row, actions: handlers)
                            .id(row.id)
                    }
                }
                VStack(spacing: 0) {
                    ForEach(rows[tail...]) { (row: ChatRow) in
                        rowView(row, actions: handlers)
                            .id(row.id)
                    }
                    Color.clear
                        .frame(height: 10)
                        .onAppear {
                            guard !TracksBottom.byGeometry else { return }
                            atBottom = true
                            unseen = 0
                        }
                        .onDisappear {
                            guard !TracksBottom.byGeometry else { return }
                            atBottom = false
                        }
                }
                .id(ChatView.bottomId)
            }
            .padding(.top, 4)
        }
        .defaultScrollAnchor(.bottom)
        .macPaneProbe(agentId, .list)
        .macPaneListWidth(agentId)
        .macBubbleCapReader()
        .macTrailIndicators(active)
        .modifier(KeepsBottomOnResize())
        .modifier(TracksBottom(atBottom: $atBottom, unseen: $unseen))
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            ChatPlaceProbe.shared.begin(agentId, rows: rows.count, tail: tail, snapshots: model.state.snapshotCount)
            placeInitially(proxy, rows: rows)
        }
        .modifier(PlaceProbeGeometry())
        .onChange(of: model.state.snapshotCount) { _, count in
            ChatPlaceProbe.shared.note("snapshot \(count) rows \(rows.count)")
        }
        .onChange(of: atBottom) { _, value in
            ChatPlaceProbe.shared.note("atBottom \(value)")
        }
        .onChange(of: lastKey) { _, key in
            ChatPlaceProbe.shared.note("lastKey \(key)")
            arrived(rows, proxy: proxy)
        }
        .onChange(of: scrollRequest) { _, _ in
            scrollToBottom(proxy, animation: .smooth(duration: 0.28))
        }
        .onChange(of: pinRequest) { _, _ in
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            DispatchQueue.main.async {
                proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            }
        }
        .onChange(of: dividerRequest) { _, _ in
            scrollToRow(UnreadDivider.itemId, anchor: .top, rows: rows, proxy: proxy)
        }
        .onChange(of: jumpRequest) { _, request in
            if let request {
                jump(to: request.id, rows: rows, proxy: proxy)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            guard atBottom else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                withAnimation(.easeOut(duration: 0.25)) {
                    proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
                }
            }
        }
        .overlay(alignment: .bottomTrailing) {
            JumpDownButton(count: unseen, visible: !atBottom) {
                unseen = 0
                scrollToBottom(proxy, animation: .smooth(duration: 0.3))
            }
            .padding(.trailing, Spacing.gutter)
            .padding(.bottom, 8)
            .macTrailShift(1)
        }
    }

    @ViewBuilder
    private func rowView(_ row: ChatRow, actions: ChatActions) -> some View {
        switch row {
        case .unread:
            UnreadDividerRow()
                .padding(.top, 14)
                .padding(.bottom, 4)
        case .item(let item, let layout, let tick):
            TimelineRowView(item: item, layout: layout, tick: tick, flashed: isFlashed(item), actions: actions)
                .equatable()
                .padding(.horizontal, TimelineRowView.sideInset(item))
                .padding(.top, TimelineRowView.gap(item, layout: layout))
        }
    }

    static func tailStart(_ count: Int) -> Int {
        TracksBottom.byGeometry ? ChatTail.start(count: count) : count
    }

    static func pages(before tail: Int) -> [ChatPage] {
        ChatTail.pages(before: tail).map { ChatPage(id: "chat-page-\($0.lowerBound)", rows: $0) }
    }

    static func container(of id: String, rows: [ChatRow]) -> String? {
        guard TracksBottom.byGeometry, let index = rows.firstIndex(where: { $0.id == id }) else { return nil }
        return index >= tailStart(rows.count) ? bottomId : "chat-page-\(ChatTail.pageStart(index))"
    }

    static func lastKey(_ rows: [ChatRow]) -> String {
        guard let last = rows.last else { return "" }
        return last.id
    }

    private func isFlashed(_ item: TimelineItem) -> Bool {
        guard let flashId else { return false }
        return item.id == ChatDay.messageId(flashId)
    }

    private func placeInitially(_ proxy: ScrollViewProxy, rows: [ChatRow]) {
        ChatPlaceProbe.shared.note("place placed=\(placed) divider=\(String(describing: currentDivider.messageId))")
        guard !placed else { return }
        placed = true
        guard currentDivider.messageId != nil else {
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            return
        }
        if let page = ChatView.container(of: UnreadDivider.itemId, rows: rows), page != ChatView.bottomId {
            proxy.scrollTo(page, anchor: .top)
        }
        proxy.scrollTo(UnreadDivider.itemId, anchor: .top)
        DispatchQueue.main.async {
            proxy.scrollTo(UnreadDivider.itemId, anchor: .top)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            proxy.scrollTo(UnreadDivider.itemId, anchor: .top)
        }
    }

    @discardableResult
    private func regain() -> Bool {
        var next: UnreadDivider = currentDivider
        let agent: AgentView? = model.state.agent(agentId)
        guard next.regained(agent: agent, messages: model.state.shownMessages(agentId: agentId)) else { return false }
        divider = next
        return true
    }

    private func arrived(_ rows: [ChatRow], proxy: ScrollViewProxy) {
        guard let last = rows.last, case .item(let item, _, _) = last else { return }
        let mine: Bool
        switch item {
        case .pending:
            mine = true
        case .message(let message):
            mine = message.role == .andrei
        case .day, .typing:
            mine = false
        }
        if mine || atBottom {
            withAnimation(.smooth(duration: 0.26)) {
                proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            }
        } else if case .message(let message) = item, message.role == .agent {
            unseen += 1
        }
    }

    private func scrollToRow(_ id: String, anchor: UnitPoint, rows: [ChatRow], proxy: ScrollViewProxy) {
        guard let container = ChatView.container(of: id, rows: rows) else {
            proxy.scrollTo(id, anchor: anchor)
            return
        }
        proxy.scrollTo(container, anchor: container == ChatView.bottomId ? .bottom : anchor)
        DispatchQueue.main.async {
            proxy.scrollTo(id, anchor: anchor)
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy, animation: Animation) {
        withAnimation(animation) {
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) {
            guard !atBottom else { return }
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
        }
    }

    private func jump(to id: Int, rows: [ChatRow], proxy: ScrollViewProxy) {
        let key: String = ChatDay.messageId(id)
        guard rows.contains(where: { $0.id == key }) else {
            show(toast: "The original message is no longer in this chat")
            return
        }
        if let page = ChatView.container(of: key, rows: rows), page != ChatView.bottomId, !shownPages.ids.contains(page) {
            proxy.scrollTo(page, anchor: .center)
            DispatchQueue.main.async {
                withAnimation(.easeInOut(duration: 0.3)) {
                    proxy.scrollTo(key, anchor: .center)
                }
            }
        } else {
            withAnimation(.easeInOut(duration: 0.3)) {
                proxy.scrollTo(key, anchor: .center)
            }
        }
        flashId = id
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if flashId == id {
                flashId = nil
            }
        }
    }

    private func show(toast text: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            toast = text
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_400_000_000)
            if toast == text {
                withAnimation(.easeOut(duration: 0.2)) {
                    toast = nil
                }
            }
        }
    }
}

final class ChatPlaceProbe {
    static let shared: ChatPlaceProbe = ChatPlaceProbe()
    private var start: CFTimeInterval = 0
    private var lines: [String] = []
    private var open: Bool = false

    func begin(_ agentId: String, rows: Int, tail: Int, snapshots: Int) {
        if open { finish() }
        start = CACurrentMediaTime()
        lines = ["appear \(agentId) rows \(rows) tail \(tail) snapshots \(snapshots)"]
        open = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            self?.finish()
        }
    }

    func note(_ text: String) {
        guard open, lines.count < 110 else { return }
        let ms: Int = Int((CACurrentMediaTime() - start) * 1000)
        lines.append("+\(ms) \(text)")
    }

    func finish() {
        guard open else { return }
        open = false
        AppHealth.shared.log("chat-place", lines.joined(separator: "\n"))
    }
}

struct PlaceProbeGeometry: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content
                .onScrollGeometryChange(for: [Int].self) { (geometry: ScrollGeometry) in
                    [Int(geometry.contentSize.height), Int(geometry.contentOffset.y), Int(geometry.containerSize.height), Int(geometry.contentInsets.bottom)]
                } action: { _, value in
                    ChatPlaceProbe.shared.note("geo h \(value[0]) y \(value[1]) box \(value[2]) inset \(value[3]) gap \(value[0] - value[1] - value[2] + value[3])")
                }
        } else {
            content
        }
    }
}

struct KeepsBottomOnResize: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content
                .defaultScrollAnchor(.bottom, for: .sizeChanges)
        } else {
            content
        }
    }
}

struct TracksBottom: ViewModifier {
    static let slack: CGFloat = 80

    static var byGeometry: Bool {
        if #available(iOS 18, *) { return true }
        return false
    }

    @Binding var atBottom: Bool
    @Binding var unseen: Int
    @State private var latest: BottomLatch = BottomLatch()

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content
                .onScrollGeometryChange(for: Bool.self) { (geometry: ScrollGeometry) in
                    let bottom: Bool = geometry.visibleRect.maxY >= geometry.contentSize.height - TracksBottom.slack
                    if latest.bottom != bottom {
                        latest.bottom = bottom
                        DispatchQueue.main.async {
                            apply()
                        }
                    }
                    return bottom
                } action: { _, _ in
                    apply()
                }
        } else {
            content
        }
    }

    private func apply() {
        let bottom: Bool = latest.bottom
        if atBottom != bottom {
            atBottom = bottom
        }
        if bottom && unseen != 0 {
            unseen = 0
        }
    }
}

final class BottomLatch {
    var bottom: Bool = true
}

struct ChatTopBar: View {
    let agentId: String
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    var body: some View {
        #if targetEnvironment(macCatalyst)
        VStack(spacing: 0) {
            MacChatHeader(agentId: agentId)
            MacCallStrip()
            if router?.sidebarHidden ?? true {
                ConnectionBanner()
            }
        }
        #else
        VStack(spacing: 6) {
            ChatHeader(agentId: agentId)
            CallBar()
            ConnectionBanner()
        }
        .background(alignment: .top) {
            TopFade()
        }
        #endif
    }
}

struct TopFade: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: Palette.canvas, location: 0),
                .init(color: Palette.canvas.opacity(0.86), location: 0.55),
                .init(color: Palette.canvas.opacity(0), location: 1),
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        .padding(.bottom, -30)
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }
}

struct ChatHeader: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    var body: some View {
        let agentName: String = model.agentName(agentId)
        ZStack {
            HStack(spacing: 0) {
                #if !targetEnvironment(macCatalyst)
                GlassBackButton(count: model.state.backCount(excluding: agentId)) {
                    dismiss()
                }
                #endif
                Spacer(minLength: 8)
                CallButton(agentId: agentId)
                    .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                    .glassSurface(Circle(), interactive: true)
            }
            title
                .buttonStyle(PressScale(scale: 0.97))
                .padding(.horizontal, 82)
                .accessibilityLabel(Text("\(agentName): details and sub-agents"))
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, 6)
    }

    @ViewBuilder
    private var title: some View {
        #if targetEnvironment(macCatalyst)
        Button {
            router?.toggleInfo()
        } label: {
            HeaderTitle(agentId: agentId)
        }
        #else
        NavigationLink(value: CrewRoute.info(agentId)) {
            HeaderTitle(agentId: agentId)
        }
        #endif
    }
}

struct GlassBackButton: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 3) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 19, weight: .semibold))
                if count > 0 {
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.crew(.headline))
                        .monospacedDigit()
                }
            }
            .foregroundStyle(Palette.text)
            .padding(.leading, count > 0 ? 12 : 0)
            .padding(.trailing, count > 0 ? 14 : 0)
            .frame(minWidth: Metrics.glassButton, minHeight: Metrics.glassButton)
            .glassCapsule(interactive: true)
            .contentShape(Capsule())
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel(count > 0 ? Text("Back to agents, \(count) unread") : Text("Back to agents"))
    }
}

struct HeaderTitle: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        let agent: AgentView? = model.state.agent(agentId)
        HStack(spacing: 9) {
            AgentAvatar(agentId: agentId, name: model.agentName(agentId), size: AvatarSize.header, dot: agent.map { model.state.dot(for: $0) }, ring: Palette.canvas)
            VStack(alignment: .leading, spacing: 0) {
                Text(model.agentName(agentId))
                    .font(.crew(.navTitle))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                status
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, 16)
        .frame(minHeight: Metrics.glassButton)
        .glassCapsule(interactive: true)
        .contentShape(Capsule())
    }

    @ViewBuilder
    private var status: some View {
        if model.state.connection != .open {
            ConnIndicator(status: model.state.connection)
        } else if let line = model.state.statusLine(agentId: agentId) {
            StatusLabel(line: HeaderTitle.withEllipsis(line), style: .tinted, role: .caption)
        }
    }

    static func withEllipsis(_ line: AgentStatusLine) -> AgentStatusLine {
        guard line.isActivity, !line.text.hasSuffix("…") else { return line }
        var copy: AgentStatusLine = line
        copy.text = line.text + "…"
        return copy
    }
}

struct JumpDownButton: View {
    let count: Int
    let visible: Bool
    let action: () -> Void

    var body: some View {
        ZStack {
            if visible {
                Button(action: action) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Palette.text)
                        .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                        .glassSurface(Circle(), interactive: true)
                        .overlay(alignment: .top) {
                            if count > 0 {
                                BadgeView(count: count, kind: .unread)
                                    .offset(y: -9)
                            }
                        }
                }
                .buttonStyle(PressScale(scale: 0.92))
                .accessibilityLabel(count > 0 ? Text("\(count) new messages, scroll down") : Text("Scroll to the latest message"))
                .transition(.opacity.combined(with: .scale(scale: 0.85)))
            }
        }
        .animation(.spring(response: 0.3, dampingFraction: 0.75), value: visible)
    }
}

struct ToastLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Color.white)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.hex(0x1C1C21), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .shadow(color: Color.black.opacity(0.22), radius: 16, x: 0, y: 12)
            .padding(.horizontal, 16)
    }
}

struct ChatIntro: View {
    let agentId: String
    let agentName: String

    var body: some View {
        VStack(spacing: 6) {
            AgentAvatar(agentId: agentId, name: agentName, size: 72)
            Text(agentName)
                .font(.crew(.headline))
                .foregroundStyle(Palette.text)
                .padding(.top, 6)
            Text("Nothing here yet. Write, record a voice message or call.")
                .font(.crew(.subheadline))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: 360)
        .padding(24)
        .macCentered()
        .padding(.top, 80)
    }
}
