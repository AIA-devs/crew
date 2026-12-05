import SwiftUI
import UIKit
import CrewKit

struct AgentPanelView: View {
    let agentId: String
    var inspector: Bool = false
    @Environment(CrewModel.self) private var model
    @State private var editing: Bool = false
    @State private var heroVisible: Bool = true

    var body: some View {
        if inspector {
            page
                .toolbar(.hidden, for: .navigationBar)
        } else {
            page
                .navigationTitle(model.agentName(agentId))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar(.visible, for: .navigationBar)
                .toolbar {
                    toolbarContent
                }
        }
    }

    private var page: some View {
        TimelineView(.everyMinute) { context in
            content(now: context.date)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .sheet(isPresented: $editing) {
            ProfileEditor(agentId: agentId)
                .environment(model)
        }
        .serverFileLinks()
    }

    @ViewBuilder
    private func content(now: Date) -> some View {
        if let panel = model.state.panel(agentId: agentId, now: now, calendar: Calendar.current) {
            AgentPageList(panel: panel, now: now, heroVisible: $heroVisible) {
                editing = true
            }
        } else {
            ContentUnavailableView("No such agent", systemImage: "person.crop.circle.badge.questionmark")
        }
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Text(model.agentName(agentId))
                .font(.crew(.headline))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .opacity(heroVisible ? 0 : 1)
                .animation(.easeOut(duration: 0.2), value: heroVisible)
                .accessibilityHidden(heroVisible)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button("Edit") {
                editing = true
            }
            .disabled(model.state.agent(agentId) == nil)
            .accessibilityLabel("Edit name and character")
        }
    }
}

struct AgentPageList: View {
    let panel: AgentPanelModel
    let now: Date
    @Binding var heroVisible: Bool
    let edit: () -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var showDone: Bool = false
    @State private var removals: AgendaRemovals = AgendaRemovals()
    @State private var scheduleRemovals: ScheduleRemovals = ScheduleRemovals()
    @State private var toast: String? = nil
    @State private var changingLook: Bool = false
    @State private var choosingVoice: Bool = false
    @State private var confirmArchive: Bool = false
    @State private var archiving: Bool = false

    private var agent: AgentView { panel.agent }

    var body: some View {
        List {
            heroSection
            if !agent.agenda.isEmpty {
                agendaSection
            }
            if !agent.schedules.isEmpty {
                schedulesSection
            }
            subAgentsSection
            if let catalog = model.state.newAgent?.looks {
                lookSection(catalog)
            }
            profileSection
            voiceSection
            if model.state.newAgent != nil {
                archiveSection
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .animation(.snappy, value: agent.agenda)
        .animation(.snappy, value: agent.schedules)
        .onChange(of: agent.agenda) { _, items in
            removals.confirm(items)
        }
        .onChange(of: agent.schedules) { _, items in
            scheduleRemovals.confirm(items)
        }
        .task(id: removals.deadline) {
            guard let deadline = removals.deadline else { return }
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow)
            do {
                try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            } catch {
                return
            }
            removals.expire(now: max(Date(), deadline))
        }
        .task(id: scheduleRemovals.deadline) {
            guard let deadline = scheduleRemovals.deadline else { return }
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow)
            do {
                try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            } catch {
                return
            }
            let late: [String] = scheduleRemovals.expire(now: max(Date(), deadline))
            if !late.isEmpty {
                CrewHaptics.warning()
                show(toast: ScheduleText.removeFailed)
            }
        }
        .overlay(alignment: .bottom) {
            if let toast {
                ToastLabel(text: toast)
                    .padding(.bottom, 24)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
            }
        }
        .sheet(isPresented: $changingLook) {
            LookPickerSheet(agentId: agent.id)
                .environment(model)
        }
        .sheet(isPresented: $choosingVoice) {
            VoicePickerSheet(agentId: agent.id)
                .environment(model)
        }
        .alert(NewAgentText.archiveQuestion(agent.name), isPresented: $confirmArchive) {
            Button("Cancel", role: .cancel) {}
            Button("Archive", role: .destructive) {
                archive()
            }
        } message: {
            Text(NewAgentText.archiveDetail)
        }
    }

    private func lookSection(_ catalog: LookCatalog) -> some View {
        Section {
            Button {
                changingLook = true
            } label: {
                AgentLookRow(agent: agent, label: NewAgentText.lookLabel(agent, catalog: catalog, hasArt: AgentArt.avatar(agent.id) != nil))
            }
            .accessibilityLabel("Change the look of \(agent.name)")
        } header: {
            CrewSectionHeader(title: "Look")
        }
        .listRowBackground(Palette.cell)
    }

    private var archiveSection: some View {
        Section {
            Button(role: .destructive) {
                confirmArchive = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "archivebox")
                    Text(archiving ? "Archiving…" : "Archive agent")
                    Spacer(minLength: 8)
                    if archiving {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
                .font(.crew(.body))
                .foregroundStyle(Palette.urgent)
                .contentShape(Rectangle())
            }
            .disabled(archiving)
        }
        .listRowBackground(Palette.cell)
    }

    private func archive() {
        guard !archiving else { return }
        archiving = true
        let agentId: String = agent.id
        Task { @MainActor in
            let result: AgentResult = await model.archiveAgent(agentId: agentId)
            archiving = false
            if result.isOK {
                CrewHaptics.success()
            } else {
                CrewHaptics.warning()
                show(toast: result.error ?? AgentResult.refused)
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

    private var statusLine: AgentStatusLine {
        model.state.statusLine(agentId: agent.id) ?? AgentStatusLine.of(agent)
    }

    private var heroSection: some View {
        Section {
            AgentHero(agent: agent, dot: model.state.dot(for: agent), line: statusLine, tail: AgentPageText.statusTail(statusLine, agent: agent))
                .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
                .onAppear {
                    heroVisible = true
                }
                .onDisappear {
                    heroVisible = false
                }
            tiles
                .listRowInsets(EdgeInsets(top: 12, leading: 0, bottom: 4, trailing: 0))
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private var tiles: some View {
        HStack(spacing: 8) {
            callTile
            AgentPinTile(agent: agent)
            if let dir = agent.projectDir, let files = ServerFileLink.url(path: dir, line: nil) {
                Button {
                    openURL(files)
                } label: {
                    AgentActionTile(systemImage: "folder", title: "Files")
                }
                .buttonStyle(PressScale(scale: 0.97))
                .accessibilityLabel("Files of \(agent.name)")
            }
            if let link = panel.link {
                Button {
                    openURL(link)
                } label: {
                    AgentActionTile(systemImage: "arrow.up.right.square", title: "Open T3")
                }
                .buttonStyle(PressScale(scale: 0.97))
                .accessibilityLabel("Open \(agent.name) in T3")
            }
        }
    }

    private var callTile: some View {
        let session: CallSession? = model.calls.session
        let mine: Bool = session?.agentId == agent.id
        let busy: Bool = session != nil && !mine
        return Button {
            call()
        } label: {
            AgentActionTile(systemImage: "phone.fill", title: mine ? "In a call" : "Call")
        }
        .buttonStyle(PressScale(scale: 0.97))
        .disabled(busy)
        .opacity(busy ? 0.45 : 1)
        .accessibilityLabel(mine ? "Open the call" : "Call \(agent.name)")
    }

    private func call() {
        let calls: CallController = model.calls
        let agentId: String = agent.id
        if let session = calls.session, session.agentId == agentId {
            calls.maximize()
            return
        }
        if let live = calls.liveCall(agentId: agentId) {
            if live.status == .ringing && live.direction == .outgoing {
                calls.accept(live)
                return
            }
            if live.status == .active {
                calls.rejoin(live)
                return
            }
        }
        calls.start(agentId: agentId)
    }

    private var agendaSection: some View {
        Section {
            ForEach(agent.agenda) { item in
                agendaRow(item)
            }
        } header: {
            CrewSectionHeader(title: "To discuss", detail: "\(agent.agenda.count)")
        }
        .listRowBackground(Palette.cell)
    }

    private func agendaRow(_ item: AgendaItem) -> some View {
        AgendaRow(item: item, age: AgentPageText.age(item.createdAt, now: now, calendar: Calendar.current), busy: removals.isPending(item.id)) {
            remove(item)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button {
                remove(item)
            } label: {
                Label("Discussed", systemImage: "checkmark")
            }
            .tint(Palette.work)
        }
    }

    private func remove(_ item: AgendaItem) {
        guard removals.begin(item.id, at: Date()) else { return }
        CrewHaptics.light()
        model.removeAgendaItem(agentId: agent.id, itemId: item.id)
    }

    private var schedulesSection: some View {
        Section {
            ForEach(agent.schedules) { item in
                scheduleRow(item)
            }
        } header: {
            CrewSectionHeader(title: ScheduleText.sectionTitle, detail: "\(agent.schedules.count)")
        }
        .listRowBackground(Palette.cell)
    }

    private func scheduleRow(_ item: ScheduleItem) -> some View {
        let busy: Bool = scheduleRemovals.isPending(item.id)
        return ScheduleRow(item: item, line: ScheduleText.line(item, now: now, calendar: Calendar.current), busy: busy)
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                Button {
                    cancel(item)
                } label: {
                    Label("Remove", systemImage: "trash")
                }
                .tint(Palette.urgent)
            }
            .contextMenu {
                Button(role: .destructive) {
                    cancel(item)
                } label: {
                    Label("Remove", systemImage: "trash")
                }
                .disabled(busy)
            }
    }

    private func cancel(_ item: ScheduleItem) {
        guard scheduleRemovals.begin(item.id, at: Date()) else { return }
        CrewHaptics.light()
        model.cancelSchedule(agentId: agent.id, itemId: item.id)
    }

    private var subAgentsSection: some View {
        Section {
            if panel.active.isEmpty {
                Text("No sub-agents at work")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
            }
            ForEach(panel.active) { row in
                subRow(row)
            }
            if !panel.finished.isEmpty {
                completedRow
                if showDone {
                    ForEach(panel.finished) { row in
                        subRow(row)
                    }
                }
            }
        } header: {
            CrewSectionHeader(title: "Sub-agents", detail: AgentPageText.activeSubAgents(panel.active.count))
        }
        .listRowBackground(Palette.cell)
    }

    @ViewBuilder
    private func subRow(_ row: SubRowModel) -> some View {
        if let link = row.link {
            Button {
                openURL(link)
            } label: {
                AgentSubRow(row: row, chevron: true)
            }
            .accessibilityHint("Opens it in T3")
        } else {
            AgentSubRow(row: row, chevron: false)
        }
    }

    private var completedRow: some View {
        Button {
            withAnimation(.snappy) {
                showDone.toggle()
            }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(Palette.text3)
                    .frame(width: Metrics.subStateIcon)
                Text(AgentPageText.completed(panel.finished.count))
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.down")
                    .font(.crew(.footnote))
                    .fontWeight(.semibold)
                    .foregroundStyle(Palette.text3)
                    .rotationEffect(.degrees(showDone ? 180 : 0))
            }
            .contentShape(Rectangle())
        }
        .accessibilityValue(showDone ? "Shown" : "Hidden")
    }

    private var profileSection: some View {
        Section {
            Button(action: edit) {
                AgentProfileCard(agent: agent)
            }
            .accessibilityHint("Edits the name and character")
        } header: {
            CrewSectionHeader(title: "Name and character")
        }
        .listRowBackground(Palette.cell)
    }

    private var voiceSection: some View {
        Section {
            Button {
                choosingVoice = true
            } label: {
                AgentVoiceRow(voice: panel.voice)
            }
            .disabled(model.state.voices.isEmpty)
            .accessibilityLabel("Change the voice of \(agent.name)")
            .accessibilityValue(panel.voice?.name ?? "Not chosen")
            LabeledContent("Model", value: panel.modelLabel.isEmpty ? "Unknown" : panel.modelLabel)
        } header: {
            CrewSectionHeader(title: "Voice and model")
        } footer: {
            Text(panel.contextLabel)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
        }
        .listRowBackground(Palette.cell)
    }
}

struct AgentVoiceRow: View {
    let voice: VoiceView?

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(voice?.name ?? "No voice yet")
                        .font(.crew(.body))
                        .foregroundStyle(Palette.text)
                    if let voice {
                        Text(VoiceSamples.genderLabel(voice.gender))
                            .font(.crew(.caption))
                            .foregroundStyle(Palette.text2)
                    }
                }
                if let description = voice?.description, !description.isEmpty {
                    Text(description)
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text("Change")
                .font(.crew(.body))
                .foregroundStyle(Palette.accent)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

struct CrewSectionHeader: View {
    let title: String
    var detail: String? = nil

    var body: some View {
        HStack(spacing: 0) {
            Text(title)
                .fontWeight(.semibold)
            if let detail {
                Text(" · " + detail)
            }
        }
        .textRole(.sectionHeader)
        .foregroundStyle(Palette.text2)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

struct AgentHero: View {
    let agent: AgentView
    let dot: StatusDot
    let line: AgentStatusLine
    let tail: String

    var body: some View {
        VStack(spacing: 4) {
            AgentAvatar(agentId: agent.id, name: agent.name, size: AvatarSize.profile, dot: dot, ring: Palette.canvas)
                .padding(.bottom, 6)
            Text(agent.name)
                .textRole(.title)
                .foregroundStyle(Palette.text)
                .multilineTextAlignment(.center)
            if agent.hasAlias {
                Text(agent.projectName)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
            }
            statusLine
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
    }

    private var statusLine: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(Palette.status(line.tone))
                .frame(width: 7, height: 7)
            statusText
                .font(.crew(.subheadline))
                .multilineTextAlignment(.center)
                .foregroundStyle(Palette.text2)
                .accessibilityLabel(line.text + tail)
        }
        .padding(.horizontal, Spacing.gutter)
    }

    private var statusText: Text {
        guard let kind = line.activity else { return Text(verbatim: line.text + tail) }
        let activity: Text = ActivityGlyph.text(kind, label: line.text).fontWeight(.medium)
        let rest: Text = Text(verbatim: tail)
        return Text("\(activity)\(rest)")
    }
}

struct AgentActionTile: View {
    let systemImage: String
    let title: String
    var on: Bool = false

    var body: some View {
        VStack(spacing: 5) {
            Image(systemName: systemImage)
                .font(.title3)
            Text(title)
                .font(.crew(.caption))
                .fontWeight(.medium)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .foregroundStyle(on ? Palette.onAccent : Palette.accent)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: Metrics.tileHeight)
        .background(on ? Palette.accent : Palette.cell, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
    }
}

struct AgentPinTile: View {
    let agent: AgentView
    @Environment(CrewModel.self) private var model
    @State private var pending: Bool? = nil

    var body: some View {
        let shown: Bool = pending ?? agent.isPinned
        Button {
            toggle()
        } label: {
            AgentActionTile(systemImage: shown ? "pin.fill" : "pin", title: shown ? "Pinned" : "Pin", on: shown)
        }
        .buttonStyle(PressScale(scale: 0.97))
        .animation(.snappy, value: shown)
        .accessibilityLabel(shown ? "Unpin \(agent.name)" : "Pin \(agent.name)")
        .accessibilityAddTraits(shown ? .isSelected : [])
        .onChange(of: agent.isPinned) { _, pinned in
            if pending == pinned {
                pending = nil
            }
        }
        .task(id: pending) {
            guard pending != nil else { return }
            do {
                try await Task.sleep(nanoseconds: 6_000_000_000)
            } catch {
                return
            }
            pending = nil
        }
    }

    private func toggle() {
        let next: Bool = !(pending ?? agent.isPinned)
        CrewHaptics.light()
        pending = next
        model.setPinned(next, agentId: agent.id)
    }
}

struct AgendaRow: View {
    let item: AgendaItem
    let age: String
    let busy: Bool
    let done: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.text)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                if !age.isEmpty {
                    Text(age)
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Button(action: done) {
                Image(systemName: "checkmark.circle")
                    .font(.title3)
                    .foregroundStyle(Palette.accent)
                    .frame(minWidth: 32, minHeight: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(busy)
            .accessibilityLabel("Discussed, remove: \(item.text)")
        }
        .opacity(busy ? 0.5 : 1)
        .animation(.easeOut(duration: 0.2), value: busy)
    }
}

struct ScheduleRow: View {
    let item: ScheduleItem
    let line: ScheduleLine
    let busy: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: ScheduleRow.symbol(item.icon))
                .font(.crew(.subheadline))
                .fontWeight(.semibold)
                .foregroundStyle(failing ? Palette.wait : Palette.text2)
                .frame(width: Metrics.subStateIcon, height: Metrics.subStateIcon)
                .background(failing ? Palette.waitSoft : Palette.muted, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(item.text)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                if !line.text.isEmpty || line.failing {
                    detail
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .opacity(busy ? 0.5 : 1)
        .animation(.easeOut(duration: 0.2), value: busy)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ScheduleText.kindLabel(item.icon) + ": " + item.text)
        .accessibilityValue(line.spoken)
    }

    private var failing: Bool {
        item.isWatch && line.failing
    }

    private var detail: Text {
        let when: Text = Text(verbatim: line.text)
        guard line.failing else { return when }
        let warning: Text = Text(verbatim: ScheduleText.failing).foregroundStyle(Palette.wait).fontWeight(.medium)
        if line.text.isEmpty { return warning }
        let separator: Text = Text(verbatim: " · ")
        return Text("\(when)\(separator)\(warning)")
    }

    static func symbol(_ icon: ScheduleIcon) -> String {
        switch icon {
        case .once: return "bell"
        case .repeating: return "repeat"
        case .watch: return "eye"
        }
    }
}

struct AgentSubRow: View {
    let row: SubRowModel
    let chevron: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            indicator
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title)
                    .font(.crew(.body))
                    .fontWeight(.medium)
                    .foregroundStyle(dimmed ? Palette.text2 : Palette.text)
                    .lineLimit(2)
                Text(row.activity)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(2)
                Text(row.meta)
                    .font(.crew(.caption))
                    .foregroundStyle(metaColor)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.crew(.footnote))
                    .fontWeight(.semibold)
                    .foregroundStyle(Palette.text3)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var dimmed: Bool {
        row.tone == .done || row.tone == .stopped
    }

    private var metaColor: Color {
        switch row.tone {
        case .wait: return Palette.wait
        case .run: return Palette.work
        case .fail, .warn: return Palette.urgent
        default: return Palette.text3
        }
    }

    @ViewBuilder
    private var indicator: some View {
        if row.tone == .done {
            Image(systemName: "checkmark")
                .font(.crew(.caption))
                .fontWeight(.semibold)
                .foregroundStyle(Palette.text3)
                .frame(width: Metrics.subStateIcon, height: Metrics.subStateIcon)
                .background(Palette.muted, in: Circle())
        } else {
            Circle()
                .fill(Palette.tone(row.tone))
                .frame(width: 10, height: 10)
                .frame(width: Metrics.subStateIcon, height: Metrics.subStateIcon)
                .background(Palette.toneSoft(row.tone), in: Circle())
        }
    }
}

struct AgentProfileCard: View {
    let agent: AgentView

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(agent.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                if agent.hasAlias {
                    Text(agent.projectName)
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                }
                Text(persona)
                    .font(.crew(.subheadline))
                    .foregroundStyle(hasPersona ? Palette.text : Palette.text3)
                    .lineLimit(6)
                    .multilineTextAlignment(.leading)
                    .padding(.top, 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text("Edit")
                .font(.crew(.body))
                .foregroundStyle(Palette.accent)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }

    private var hasPersona: Bool {
        !(agent.persona ?? "").isEmpty
    }

    private var persona: String {
        hasPersona ? (agent.persona ?? "") : "No character set"
    }
}

struct SheetTheme: ViewModifier {
    var size: SheetKind = .form
    @AppStorage(CrewTheme.key) private var theme: String = CrewTheme.system.rawValue

    func body(content: Content) -> some View {
        content
            .tint(Palette.accent)
            .preferredColorScheme((CrewTheme(rawValue: theme) ?? .system).scheme)
            .sheetSize(size)
    }
}

struct ProfileEditor: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: ProfileDraft = ProfileDraft()
    @State private var loaded: Bool = false
    @State private var saving: Bool = false
    @State private var failed: String? = nil
    @FocusState private var nameFocused: Bool

    #if targetEnvironment(macCatalyst)
    private let characterLines: ClosedRange<Int> = 12...30
    #else
    private let characterLines: ClosedRange<Int> = 4...12
    #endif

    private var agent: AgentView? {
        model.state.agent(agentId)
    }

    private var online: Bool {
        model.state.connection == .open
    }

    var body: some View {
        NavigationStack {
            form
                .navigationTitle("Name and Character")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    toolbarContent
                }
        }
        .modifier(SheetTheme())
        .interactiveDismissDisabled(saving)
        .onAppear {
            load()
        }
        .onChange(of: model.state.agent(agentId)) { _, next in
            confirm(next)
        }
        .task(id: saving) {
            guard saving else { return }
            do {
                try await Task.sleep(nanoseconds: 6_000_000_000)
            } catch {
                return
            }
            saving = false
            failed = "The name and character didn’t change. Try again."
            CrewHaptics.warning()
        }
    }

    private var form: some View {
        Form {
            Section {
                TextField(agent?.projectName ?? "Name", text: $draft.name)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .focused($nameFocused)
                    .submitLabel(.done)
                    .onSubmit {
                        save()
                    }
            } header: {
                CrewSectionHeader(title: "Name")
            } footer: {
                nameFooter
            }
            Section {
                TextField("A few traits, for fun: how it talks, what it’s like", text: $draft.character, axis: .vertical)
                    .lineLimit(characterLines)
            } header: {
                CrewSectionHeader(title: "Character")
            } footer: {
                characterFooter
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .disabled(saving)
        .onChange(of: draft) {
            failed = nil
        }
    }

    private var nameFooter: some View {
        Group {
            if draft.nameTooLong {
                Text(draft.problem ?? "")
                    .foregroundStyle(Palette.urgent)
            } else {
                Text("Empty: the agent is called \(agent?.projectName ?? "by its project name").")
                    .foregroundStyle(Palette.text2)
            }
        }
        .font(.crew(.footnote))
    }

    private var characterFooter: some View {
        VStack(alignment: .leading, spacing: 4) {
            if draft.characterTooLong {
                Text(draft.problem ?? "")
                    .foregroundStyle(Palette.urgent)
            } else if let count = draft.characterCount {
                Text(count)
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
            } else {
                Text("It colours how the agent speaks and writes, never its rules.")
                    .foregroundStyle(Palette.text2)
            }
            if let failed {
                Text(failed)
                    .foregroundStyle(Palette.urgent)
            } else if !online {
                Text("No connection to the server.")
                    .foregroundStyle(Palette.urgent)
            }
        }
        .font(.crew(.footnote))
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") {
                dismiss()
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            if saving {
                ProgressView()
            } else {
                Button("Save") {
                    save()
                }
                .fontWeight(.semibold)
                .disabled(!canSave)
            }
        }
    }

    private func load() {
        guard !loaded, let agent else { return }
        draft = ProfileDraft(agent: agent)
        loaded = true
        nameFocused = true
    }

    private var canSave: Bool {
        guard let agent else { return false }
        return draft.canSave(for: agent, online: online)
    }

    private func save() {
        guard !saving, let agent else { return }
        failed = nil
        switch draft.save(for: agent, online: online) {
        case .close:
            dismiss()
        case .tooLong:
            CrewHaptics.warning()
        case .offline:
            failed = "No connection to the server."
            CrewHaptics.warning()
        case .send(let alias, let persona):
            saving = true
            model.setProfile(agentId: agent.id, alias: alias, persona: persona)
        }
    }

    private func confirm(_ next: AgentView?) {
        guard saving, let next, draft.isSaved(in: next) else { return }
        saving = false
        CrewHaptics.success()
        dismiss()
    }
}
