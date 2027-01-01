import SwiftUI
import UIKit
import CrewKit

enum CrewRoute: Hashable {
    case chat(String)
    case info(String)
    case inbox
    case flock

    var agentId: String? {
        switch self {
        case .chat(let id): return id
        case .info(let id): return id
        case .inbox, .flock: return nil
        }
    }

    var chatId: String? {
        if case .chat(let id) = self { return id }
        return nil
    }

    static func openChat(in path: [CrewRoute]) -> String? {
        path.last(where: { $0.chatId != nil })?.chatId
    }
}

struct AgentListView: View {
    @Environment(CrewModel.self) private var model
    @State private var showSettings: Bool = false
    @State private var requestedServer: URL?
    @State private var showSendTo: Bool = false
    @State private var showNewAgent: Bool = false
    @State private var path: [CrewRoute] = []
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router
    #endif

    var body: some View {
        navigation
            .onChange(of: path) { old, new in
                syncOpenChat(old: CrewRoute.openChat(in: old), new: CrewRoute.openChat(in: new))
            }
            .onChange(of: model.serverURL) { _, _ in
                path = []
            }
            .onChange(of: model.calls.chatRequest, initial: true) { _, request in
                if let request {
                    model.calls.chatRequest = nil
                    if let socket = request.socket, socket != model.serverURL {
                        #if targetEnvironment(macCatalyst)
                        router.beforeServerChange { model.openCallChat(request) }
                        #else
                        model.openCallChat(request)
                        #endif
                    } else {
                        path = [.chat(request.agentId)]
                        model.questionRequest = request.questionId.map { CardLink(agentId: request.agentId, questionId: $0) }
                    }
                }
            }
            .overlay {
                if model.serverURL == nil {
                    NoServerView {
                        showSettings = true
                    }
                }
            }
            .onAppear {
                if model.serverURL == nil {
                    showSettings = true
                }
            }
            .sheet(isPresented: $showSettings, onDismiss: changeServerIfNeeded) {
                SettingsView { url in
                    #if targetEnvironment(macCatalyst)
                    if router.filesShown {
                        requestedServer = url
                        showSettings = false
                        return
                    }
                    #endif
                    model.moveServer(to: url)
                }
                .environment(model)
            }
            .sheet(isPresented: $showNewAgent) {
                NewAgentSheet { (agentId: String) in
                    model.composeOnOpen = agentId
                    showNewAgent = false
                    path = [.chat(agentId)]
                }
                .environment(model)
            }
            .onChange(of: model.state.agents.map(\.id)) { old, new in
                let gone: Set<String> = Set(old).subtracting(new)
                guard !gone.isEmpty else { return }
                let kept: [CrewRoute] = path.filter { (route: CrewRoute) -> Bool in
                    guard let agentId = route.agentId else { return true }
                    return !gone.contains(agentId)
                }
                if kept != path {
                    path = kept
                }
            }
            .sheet(isPresented: $showSendTo, onDismiss: {
                model.cancelShared()
            }) {
                SendToSheet(files: model.sharedFiles, onPick: { (agentId: String) in
                    sendShared(to: agentId)
                }, onCancel: {
                    showSendTo = false
                    model.cancelShared()
                })
                .environment(model)
            }
            .onChange(of: model.sharedFiles.isEmpty, initial: true) { _, empty in
                if empty {
                    showSendTo = false
                } else {
                    presentSendTo()
                }
            }
    }

    @ViewBuilder
    private var navigation: some View {
        #if targetEnvironment(macCatalyst)
        MacSplitView(path: $path, showSettings: $showSettings, showNewAgent: $showNewAgent)
        #else
        NavigationStack(path: $path) {
            ChatListScreen(path: $path, showSettings: $showSettings, showNewAgent: $showNewAgent)
                .navigationDestination(for: CrewRoute.self) { route in
                    destination(route)
                }
        }
        #endif
    }

    private func changeServerIfNeeded() {
        #if targetEnvironment(macCatalyst)
        guard let requestedServer else { return }
        self.requestedServer = nil
        router.beforeServerChange { model.moveServer(to: requestedServer) }
        #endif
    }

    private func presentSendTo() {
        if model.serverURL == nil {
            model.cancelShared()
            showSettings = true
            return
        }
        guard !showSendTo else { return }
        showSettings = false
        if ScreenPresentations.dismissAll() {
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 700_000_000)
                if !model.sharedFiles.isEmpty {
                    showSendTo = true
                }
            }
            return
        }
        showSendTo = true
    }

    private func sendShared(to agentId: String) {
        model.sendShared(to: agentId)
        showSendTo = false
        path = [.chat(agentId)]
    }

    @ViewBuilder
    private func destination(_ route: CrewRoute) -> some View {
        switch route {
        case .chat(let agentId):
            ChatView(agentId: agentId)
        case .info(let agentId):
            AgentPanelView(agentId: agentId)
        case .inbox:
            InboxView(path: $path)
        case .flock:
            FlockView(openChat: { (agentId: String) in path.append(.chat(agentId)) })
        }
    }

    private func syncOpenChat(old: String?, new: String?) {
        if old == new { return }
        if let old {
            model.closeChat(old)
        }
        if let new {
            model.openChat(new)
        }
    }
}

struct NoServerView: View {
    let openSettings: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("No server yet", systemImage: "server.rack")
        } description: {
            Text("Enter the address of your Crew server.")
        } actions: {
            Button(action: openSettings) {
                Text("Open Settings")
                    .foregroundStyle(Palette.onAccent)
            }
            .buttonStyle(.borderedProminent)
        }
        .background(Palette.canvas.ignoresSafeArea())
    }
}

struct ChatListScreen: View {
    @Binding var path: [CrewRoute]
    @Binding var showSettings: Bool
    @Binding var showNewAgent: Bool
    @Environment(CrewModel.self) private var model
    @State private var query: String = ""
    @State private var barWidth: CGFloat = 375
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    var body: some View {
        let page: ChatListPage = model.state.chatList(query: query)
        let inbox: InboxPage = model.state.inboxPage(now: Date(), calendar: Calendar.current, outbox: model.outbox)
        #if targetEnvironment(macCatalyst)
        styled(list(page, inbox: inbox), page: page, inbox: inbox)
            .navigationTitle("Crew")
            .toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    MacSidebarHeader(summary: page.summary, sleep: sleepDetail, query: $query, wake: {
                        model.setSleep(false)
                    }, openSettings: {
                        showSettings = true
                    }, newAgent: {
                        showNewAgent = true
                    })
                    ConnectionBanner()
                }
            }
        #else
        styled(list(page, inbox: inbox), page: page, inbox: inbox)
            .modifier(ChatListSearch(query: $query))
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                toolbarContent
            }
            .onGeometryChange(for: CGFloat.self) { (proxy: GeometryProxy) -> CGFloat in
                proxy.size.width
            } action: { (width: CGFloat) in
                barWidth = width
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    ConnectionBanner()
                }
            }
            .background {
                SwipeBackEnabler()
                    .frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
        #endif
    }

    private func styled(_ content: some View, page: ChatListPage, inbox: InboxPage) -> some View {
        content
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 0)
            .background(Palette.canvas.ignoresSafeArea())
            .overlay {
                if page.noResults {
                    ContentUnavailableView.search(text: page.query)
                }
            }
            .animation(.snappy, value: page.rows.map(\.id))
            .animation(.snappy, value: inbox.isEmpty)
    }

    private func list(_ page: ChatListPage, inbox: InboxPage) -> some View {
        List {
            if !page.searching {
                #if !targetEnvironment(macCatalyst)
                header(page)
                MeetingsEntry()
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 4, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                environmentRow
                #endif
                inboxRow(inbox)
            }
            rows(page.rows)
            footer
        }
    }

    private func header(_ page: ChatListPage) -> some View {
        ChatListHeader(summary: page.summary, sleep: sleepDetail) {
            CrewHaptics.light()
            model.setSleep(false)
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    @ViewBuilder
    private var environmentRow: some View {
        if model.environments.count >= 2 {
            EnvironmentSwitch()
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 10, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
    }

    private func inboxRow(_ inbox: InboxPage) -> some View {
        Button {
            path.append(.inbox)
        } label: {
            HoverRow(selected: isSelected(.inbox)) { (_: Bool) in
                TasksRow(page: inbox)
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowBackground(rowBackground(.inbox))
        .listRowSeparator(.hidden)
        .accessibilityLabel(TasksRow.accessibility(inbox))
        .accessibilityHint("Opens the list")
    }

    private var sleepDetail: String? {
        guard let sleep = model.state.sleep else { return nil }
        let agentName: String? = sleep.by.flatMap { model.state.agent($0)?.name }
        return ChatListText.sleep(sleep, agentName: agentName, calendar: Calendar.current)
    }

    private func rows(_ items: [ChatListItem]) -> some View {
        let lastId: String? = items.last?.id
        return ForEach(items) { item in
            row(item, last: item.id == lastId)
        }
    }

    private func row(_ item: ChatListItem, last: Bool) -> some View {
        let selected: Bool = isSelected(.chat(item.id))
        return Button {
            open(item.id)
        } label: {
            HoverRow(selected: selected) { (hovered: Bool) in
                AgentRowView(item: item, ring: selected ? Palette.selected : hovered ? Palette.rowHover : Palette.canvas)
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowBackground(rowBackground(.chat(item.id)))
        .listRowSeparatorTint(Palette.separator)
        .listRowSeparator(.hidden, edges: last ? .all : .top)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            readAction(item)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            pinAction(item)
        }
        .contextMenu {
            menu(item)
        }
        .accessibilityLabel(ChatListText.accessibility(item, time: TimeText.short(item.row.time)))
    }

    private func isSelected(_ route: CrewRoute) -> Bool {
        #if targetEnvironment(macCatalyst)
        return router?.isSelected(route) ?? false
        #else
        return false
        #endif
    }

    @ViewBuilder
    private func rowBackground(_ route: CrewRoute) -> some View {
        if isSelected(route) {
            Palette.canvas
                .overlay {
                    RoundedRectangle(cornerRadius: Radius.selection, style: .continuous)
                        .fill(Palette.selected)
                        .padding(.horizontal, 8)
                }
        } else {
            Palette.canvas
        }
    }

    @ViewBuilder
    private func readAction(_ item: ChatListItem) -> some View {
        if item.canMarkRead {
            Button {
                markRead(item.id)
            } label: {
                Label("Read", systemImage: "checkmark.message.fill")
            }
            .tint(Palette.swipe)
        }
    }

    private func pinAction(_ item: ChatListItem) -> some View {
        let pinned: Bool = item.row.pinned
        return Button {
            togglePin(item)
        } label: {
            Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash.fill" : "pin.fill")
        }
        .tint(Palette.wait)
    }

    @ViewBuilder
    private func menu(_ item: ChatListItem) -> some View {
        let pinned: Bool = item.row.pinned
        Button {
            togglePin(item)
        } label: {
            Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
        }
        if item.canMarkRead {
            Button {
                markRead(item.id)
            } label: {
                Label("Mark as Read", systemImage: "checkmark.message")
            }
        }
        Button {
            path.append(.info(item.id))
        } label: {
            Label("Open Agent Page", systemImage: "person.crop.circle")
        }
    }

    @ViewBuilder
    private var footer: some View {
        if !model.state.ready {
            note("Loading…")
        } else if model.state.agents.isEmpty {
            note("No agents yet")
        }
    }

    private func note(_ text: String) -> some View {
        ListNote(text: text)
            .listRowInsets(EdgeInsets(top: 0, leading: 26, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }

    private var barLeading: CGFloat {
        ListBar.leading(barWidth, buttons: model.state.newAgent == nil ? 3 : 4)
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        if model.serverURL != nil && !model.state.isLive {
            ToolbarItem(placement: .topBarLeading) {
                WidthLimit(width: barLeading) {
                    ViewThatFits(in: .horizontal) {
                        ConnIndicator(status: model.state.link, hint: true)
                            .padding(.horizontal, 6)
                        ConnIndicator(status: model.state.link)
                            .padding(.horizontal, 6)
                    }
                }
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            }
        }
        if model.state.isLive {
            ToolbarItem(placement: .topBarLeading) {
                UsageIndicators(width: barLeading)
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            barButtons
        }
    }

    private var barButtons: some View {
        HStack(spacing: 0) {
            Button {
                path.append(.flock)
            } label: {
                Image(systemName: "bird")
            }
            .disabled(model.serverURL == nil)
            .accessibilityLabel("Flock")
            .accessibilityHint("Shows every agent with its sub-agents and threads")
            .accessibilityIdentifier("flock.open")
            sleepButton
            Button {
                showSettings = true
            } label: {
                Image(systemName: "gearshape")
            }
            .accessibilityLabel("Settings")
            if model.state.newAgent != nil {
                Button {
                    showNewAgent = true
                } label: {
                    Image(systemName: "plus")
                }
                .disabled(model.serverURL == nil)
                .accessibilityLabel("New agent")
            }
        }
        .buttonStyle(ListBarButton(width: ListBar.button(barWidth)))
    }

    private var sleepButton: some View {
        let asleep: Bool = model.state.isAsleep
        return Button {
            CrewHaptics.light()
            model.setSleep(!asleep)
        } label: {
            Image(systemName: asleep ? "moon.fill" : "moon")
        }
        .disabled(model.serverURL == nil || model.state.connection != .open)
        .accessibilityLabel("Sleep mode")
        .accessibilityValue(asleep ? "On" : "Off")
        .accessibilityHint(asleep ? "Turns sleep mode off" : "Turns sleep mode on")
    }

    private func open(_ agentId: String) {
        #if CREW_PERF
        SwitchProbe.shared.begin(agentId, via: "list")
        #endif
        path.append(.chat(agentId))
    }

    private func markRead(_ agentId: String) {
        CrewHaptics.light()
        model.markRead(agentId)
    }

    private func togglePin(_ item: ChatListItem) {
        CrewHaptics.light()
        model.setPinned(!item.row.pinned, agentId: item.id)
    }
}

struct ChatListSearch: ViewModifier {
    @Binding var query: String

    func body(content: Content) -> some View {
        content
            .searchable(text: $query, prompt: Text("Search"))
    }
}

struct ListNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.crew(.footnote))
            .foregroundStyle(Palette.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12)
    }
}

struct ChatListHeader: View {
    let summary: String
    let sleep: String?
    var usage: Bool = false
    let wake: () -> Void
    @ScaledMetric(relativeTo: .largeTitle) private var logoHeight: CGFloat = 27

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                CrewLogoView(height: logoHeight)
                    .accessibilityAddTraits(.isHeader)
                    .layoutPriority(1)
                if usage {
                    Spacer(minLength: 0)
                    UsageIndicators()
                }
            }
            if !summary.isEmpty {
                Text(summary)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let sleep {
                SleepPill(detail: sleep, action: wake)
                    .padding(.top, 6)
                    .transition(.opacity.combined(with: .scale(scale: 0.9)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.snappy, value: sleep)
    }
}

struct SleepPill: View {
    let detail: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "moon.fill")
                    .font(.crew(.footnote))
                Text("Sleep mode")
                    .font(.crew(.footnoteEmphasized))
                Image(systemName: "xmark")
                    .font(.caption2.weight(.bold))
                    .opacity(0.6)
            }
            .foregroundStyle(Palette.accentText)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.smallButton, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: Radius.smallButton, style: .continuous))
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Sleep mode is on")
        .accessibilityValue(detail)
        .accessibilityHint("Turns sleep mode off")
    }
}

struct RowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.pressed : Color.clear)
    }
}

struct CrewLogoView: View {
    var height: CGFloat = 27

    var body: some View {
        Image("crew-logo")
            .resizable()
            .interpolation(.high)
            .scaledToFit()
            .frame(height: height)
            .accessibilityLabel("Crew")
    }
}

struct HoverRow<Content: View>: View {
    let selected: Bool
    @ViewBuilder let content: (Bool) -> Content
    @State private var hovered: Bool = false

    var body: some View {
        let shown: Bool = hovered && !selected
        content(shown)
            .background {
                if shown {
                    RoundedRectangle(cornerRadius: Radius.selection, style: .continuous)
                        .fill(Palette.rowHover)
                        .padding(.horizontal, -8)
                }
            }
            #if targetEnvironment(macCatalyst)
            .onHover { (inside: Bool) in
                hovered = inside
            }
            #endif
    }
}

struct AgentRowView: View {
    let item: ChatListItem
    var ring: Color = Palette.canvas

    private var row: AgentRow { item.row }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            AgentAvatar(agentId: row.id, name: row.name, size: AvatarSize.row, dot: row.dot, ring: ring)
            VStack(alignment: .leading, spacing: 2) {
                titleLine
                detailLine
            }
            .alignmentGuide(.listRowSeparatorLeading) { dimensions in
                dimensions[.leading]
            }
        }
        .padding(.vertical, 10)
        .frame(minHeight: Metrics.listRowHeight)
        .contentShape(Rectangle())
    }

    private var titleLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(row.name)
                .font(.crew(.headline))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
            Spacer(minLength: 8)
            if row.pinned {
                Image(systemName: "pin.fill")
                    .font(.caption2)
                    .foregroundStyle(Palette.text3)
                    .accessibilityHidden(true)
            }
            Text(TimeText.short(row.time))
                .font(.crew(.subheadline))
                .monospacedDigit()
                .foregroundStyle(Palette.text3)
                .lineLimit(1)
        }
    }

    private var detailLine: some View {
        HStack(alignment: .top, spacing: 8) {
            AgentRowPreview(item: item)
                .frame(maxWidth: .infinity, alignment: .leading)
            if row.counter > 0 {
                BadgeView(count: row.counter, kind: BadgeView.kind(for: row))
                    .padding(.top, 1)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .animation(.snappy, value: row.counter)
    }
}

struct AgentRowPreview: View {
    let item: ChatListItem

    private var row: AgentRow { item.row }

    var body: some View {
        if let since = row.callStartedAt {
            callTimer(since)
        } else if row.ringing {
            iconLine("phone", tint: Palette.work)
        } else if item.typing {
            VStack(alignment: .leading, spacing: 1) {
                StatusLabel(line: row.status, style: .typing, role: .subheadline)
                previewText(lines: 1)
            }
        } else if row.previewIsVoice {
            iconLine("mic", tint: Palette.text2)
        } else {
            previewText(lines: 2)
        }
    }

    private func previewText(lines: Int) -> some View {
        Text(row.preview.isEmpty ? "No messages yet" : row.preview)
            .font(.crew(.subheadline))
            .foregroundStyle(Palette.text2)
            .lineLimit(lines)
            .multilineTextAlignment(.leading)
    }

    private func iconLine(_ systemImage: String, tint: Color) -> some View {
        HStack(spacing: 5) {
            Image(systemName: systemImage)
                .font(.crew(.footnote))
                .foregroundStyle(tint)
            Text(row.preview)
                .font(.crew(.subheadline))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
        }
    }

    private func callTimer(_ since: Date) -> some View {
        TimelineView(.periodic(from: Date(), by: 1)) { context in
            HStack(spacing: 5) {
                Image(systemName: "phone.fill")
                    .font(.crew(.footnote))
                Text(ChatDay.duration(context.date.timeIntervalSince(since)))
                    .font(.crew(.subheadline))
                    .monospacedDigit()
            }
            .foregroundStyle(Palette.workText)
        }
    }
}
