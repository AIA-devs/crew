import SwiftUI
import UIKit
import CrewKit

enum ChatRow: Identifiable, Equatable {
    static let introId: String = "intro"

    case intro
    case unread(Int)
    case item(TimelineItem, BubbleLayout, TickState?)

    var id: String {
        switch self {
        case .intro: return ChatRow.introId
        case .unread(let messageId): return UnreadDivider.itemId(messageId)
        case .item(let item, _, _): return item.id
        }
    }

    var isUnreadLine: Bool {
        if case .unread = self { return true }
        return false
    }

    var item: TimelineItem? {
        if case .item(let item, _, _) = self { return item }
        return nil
    }

    func guess(width: Double) -> Double {
        switch self {
        case .intro: return ChatRowHeight.card
        case .unread: return ChatRowHeight.small
        case .item(let item, _, _): return ChatRowHeight.guess(item, width: width)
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
                    rows.append(.unread(message.id))
                }
                mark = tick(message)
            }
            let layout: BubbleLayout = layouts[item.id] ?? BubbleLayout(side: nil, groupStart: true, tail: false)
            rows.append(.item(item, layout, mark))
        }
        return rows
    }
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
    private var value: [ChatRow] = [.intro]

    func rows(_ next: Key, now: Date, calendar: Calendar) -> [ChatRow] {
        if let key, key == next {
            return value
        }
        let items: [TimelineItem] = CrewState.timeline(messages: next.messages, pending: next.pending, typing: next.typing, now: now, calendar: calendar)
        let rows: [ChatRow] = ChatRow.build(items, divider: next.divider) { (message: Message) -> TickState? in
            guard Ticks.carriesTicks(message) else { return nil }
            return Ticks.state(messageId: message.id, deliveredUpTo: next.deliveredUpTo, readUpTo: next.readUpTo)
        }
        key = next
        value = items.isEmpty ? [.intro] : rows
        return value
    }
}

struct ChatView: View {
    let agentId: String
    var active: Bool = true
    @Environment(CrewModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var rowsCache: ChatRowsCache = ChatRowsCache()
    @State private var list: ChatListHandle = ChatListHandle()
    @State private var opening: UnreadOpening? = nil
    @State private var openings: Int = 0
    @State private var atBottom: Bool = true
    @State private var unseen: Int = 0
    @State private var flashId: Int? = nil
    @State private var toast: String? = nil
    @State private var regainedAt: Date? = nil
    @State private var viewer: ImageViewerItem? = nil
    @State private var answerSheet: AnswerSheetItem? = nil

    var body: some View {
        let agentName: String = model.agentName(agentId)
        let requested: Message? = model.questionRequest.flatMap { (link: CardLink) in
            link.agentId == agentId ? model.state.openQuestion(agentId: agentId, questionId: link.questionId) : nil
        }
        messageList(rows: timelineRows())
        .background(Palette.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ChatComposer(agentId: agentId, agentName: agentName, active: active, onSent: {
                list.toBottom()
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
            if opening == nil {
                opening = UnreadOpening(state: model.state, agentId: agentId)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            regainedAt = Date()
            regain()
        }
        .onChange(of: model.state.snapshotCount) { _, _ in
            confirmOpening()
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
            opening = UnreadOpening(state: model.state, agentId: agentId)
            openings += 1
            unseen = 0
            model.markRead(agentId)
        }
    }

    private func timelineRows() -> [ChatRow] {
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
        (opening ?? UnreadOpening(state: model.state, agentId: agentId)).divider
    }

    private var actions: ChatActions {
        ChatActions(agentId: agentId, agentName: model.agentName(agentId), onJump: { (id: Int) in
            jump(to: id)
        }, onOpenImages: { (images: [Attachment], index: Int) in
            viewer = ImageViewerItem(images: images, index: index)
        }, onToast: { (text: String) in
            show(toast: text)
        })
    }

    private struct AnswerSheetItem: Identifiable {
        let message: Message
        let card: QuestionCard

        var id: Int { message.id }
    }

    private func messageList(rows: [ChatRow]) -> some View {
        ChatList(
            input: ChatListInput(agentId: agentId, rows: rows, flashId: flashId, actions: actions, active: active, opening: openings),
            handle: list,
            onFollow: { (following: Bool) in
                atBottom = following
                if following {
                    unseen = 0
                }
            },
            onUnseen: { (count: Int) in
                unseen += count
            }
        )
        .macPaneProbe(agentId, .list)
        .overlay(alignment: .bottomTrailing) {
            JumpDownButton(count: unseen, visible: !atBottom && active) {
                unseen = 0
                list.toBottom()
            }
            .padding(.trailing, Spacing.gutter)
            .padding(.bottom, 8)
            .macTrailShift(1)
        }
    }

    private func regain() {
        confirmOpening()
        var next: UnreadOpening = opening ?? UnreadOpening(state: model.state, agentId: agentId)
        if next.regained(state: model.state, agentId: agentId) {
            opening = next
        }
    }

    private func confirmOpening() {
        guard var next = opening else { return }
        let moved: Bool = next.confirm(state: model.state, agentId: agentId)
        if next != opening {
            opening = next
        }
        if moved, list.untouched {
            openings += 1
        }
    }

    private func jump(to id: Int) {
        guard list.jump(to: ChatDay.messageId(id)) else {
            show(toast: "The original message is no longer in this chat")
            return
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
