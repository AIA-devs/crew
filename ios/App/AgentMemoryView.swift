import SwiftUI
import UIKit
import CrewKit

struct AgentMemoryListView: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        List {
            Section {
                ForEach(model.state.agents) { (agent: AgentView) in
                    NavigationLink {
                        AgentMemoryView(agentId: agent.id)
                    } label: {
                        AgentMemoryAgentRow(agent: agent)
                    }
                }
            } footer: {
                Text("What each agent carries into its next context. Swipe a line to correct or forget it.")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
            }
            .listRowBackground(Palette.cell)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .navigationTitle("Agent memory")
        .navigationBarTitleDisplayMode(.inline)
        .overlay {
            if model.state.agents.isEmpty {
                let title: String = model.state.ready ? "No agents yet" : "Loading…"
                ContentUnavailableView(title, systemImage: "person.2")
            }
        }
    }
}

struct AgentMemoryAgentRow: View {
    let agent: AgentView

    var body: some View {
        HStack(spacing: 12) {
            AgentAvatar(agentId: agent.id, name: agent.name, size: AvatarSize.header)
            VStack(alignment: .leading, spacing: 1) {
                Text(agent.name)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                if agent.hasAlias {
                    Text(agent.projectName)
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

struct AgentMemoryView: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @State private var correcting: MemoryRow? = nil
    @State private var forgetting: MemoryRow? = nil

    var body: some View {
        TimelineView(.everyMinute) { context in
            content(model.state.memoryPage(agentId: agentId, outbox: model.outbox, now: context.date, calendar: Calendar.current))
        }
        .background(Palette.canvas.ignoresSafeArea())
        .navigationTitle(model.agentName(agentId))
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            model.watchMemory(agentId)
        }
        .onDisappear {
            model.watchMemory(nil)
        }
        .sheet(item: $correcting) { (row: MemoryRow) in
            MemoryCorrectionSheet(row: row) { (text: String) in
                model.fixMemory(agentId: agentId, itemId: row.id, action: .correct, text: text)
            }
        }
        .confirmationDialog("Forget this line?", isPresented: forgetShown, titleVisibility: .visible, presenting: forgetting) { (row: MemoryRow) in
            Button("Forget", role: .destructive) {
                forget(row)
            }
            Button("Cancel", role: .cancel) {
                forgetting = nil
            }
        } message: { (row: MemoryRow) in
            Text(verbatim: MemoryText.quote(row.item.text))
        }
    }

    private var forgetShown: Binding<Bool> {
        Binding<Bool>(
            get: { forgetting != nil },
            set: { shown in
                if !shown {
                    forgetting = nil
                }
            }
        )
    }

    @ViewBuilder
    private func content(_ page: MemoryPage) -> some View {
        switch page.state {
        case .loaded:
            list(page)
        case .missing:
            ContentUnavailableView(MemoryText.missing, systemImage: "brain.head.profile")
        case .loading:
            if model.state.connection == .open {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView("No connection", systemImage: "wifi.slash", description: Text("The memory shows when Crew is connected."))
            }
        }
    }

    private func list(_ page: MemoryPage) -> some View {
        let lastId: String? = page.sections.last?.id
        return List {
            ForEach(page.sections) { (section: MemoryPageSection) in
                Section {
                    if section.isEmpty {
                        Text(MemoryText.empty)
                            .font(.crew(.subheadline))
                            .foregroundStyle(Palette.text3)
                    }
                    ForEach(section.rows) { (row: MemoryRow) in
                        memoryRow(row)
                    }
                } header: {
                    CrewSectionHeader(title: section.title, detail: section.detail)
                } footer: {
                    if section.id == lastId, let updated = page.updated {
                        Text(updated)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.text2)
                    }
                }
                .listRowBackground(Palette.cell)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .animation(.snappy, value: page.sections)
        .refreshable {
            await refresh()
        }
    }

    @ViewBuilder
    private func memoryRow(_ row: MemoryRow) -> some View {
        if row.canChange {
            MemoryRowView(row: row) { (clientId: String) in
                model.retry(clientId)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button {
                    forgetting = row
                } label: {
                    Label("Forget", systemImage: "trash")
                }
                .tint(Palette.urgent)
                Button {
                    correcting = row
                } label: {
                    Label("Correct", systemImage: "pencil")
                }
                .tint(Palette.swipe)
            }
            .contextMenu {
                Button {
                    correcting = row
                } label: {
                    Label("Correct", systemImage: "pencil")
                }
                Button(role: .destructive) {
                    forgetting = row
                } label: {
                    Label("Forget", systemImage: "trash")
                }
            }
        } else {
            MemoryRowView(row: row) { (clientId: String) in
                model.retry(clientId)
            }
        }
    }

    private func forget(_ row: MemoryRow) {
        forgetting = nil
        CrewHaptics.light()
        model.fixMemory(agentId: agentId, itemId: row.id, action: .forget)
    }

    private func refresh() async {
        model.refreshMemory()
        try? await Task.sleep(nanoseconds: 600_000_000)
    }
}

struct MemoryRowView: View {
    let row: MemoryRow
    let retry: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 2) {
                line
                    .font(row.emphasized ? Font.crew(.bodyEmphasized) : Font.crew(.body))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                if let secondary = row.secondary {
                    Text(verbatim: secondary)
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .opacity(row.status.faded ? 0.5 : 1)
            status
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .animation(.easeOut(duration: 0.2), value: row.status)
    }

    private var line: Text {
        guard let date = row.date else { return Text(verbatim: row.primary) }
        let stamp: Text = Text(verbatim: date).foregroundStyle(Palette.text3)
        return Text("\(stamp) \(Text(verbatim: row.primary))")
    }

    @ViewBuilder
    private var status: some View {
        switch row.status {
        case .normal:
            EmptyView()
        case .pending(let text):
            statusText(text)
        case .notDelivered(let text, let clientId):
            VStack(alignment: .leading, spacing: 2) {
                statusText(text)
                HStack(spacing: 0) {
                    Text(verbatim: MemoryText.notDelivered + " · ")
                        .foregroundStyle(Palette.urgentText)
                    Button("Retry") {
                        retry(clientId)
                    }
                    .font(.crew(.footnote).weight(.semibold))
                    .foregroundStyle(Palette.accentText)
                    .buttonStyle(.borderless)
                }
                .font(.crew(.footnote))
            }
        case .refused(let error, _):
            Text(verbatim: error)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.urgentText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func statusText(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.crew(.footnote))
            .foregroundStyle(Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct MemoryCorrectionSheet: View {
    let row: MemoryRow
    let save: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text: String = ""
    @State private var loaded: Bool = false
    @FocusState private var focused: Bool

    private var check: MemoryCorrection {
        MemoryCorrection.check(original: row.item.text, text: text)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("The corrected line", text: $text, axis: .vertical)
                        .lineLimit(3...12)
                        .focused($focused)
                } header: {
                    CrewSectionHeader(title: row.sectionTitle)
                } footer: {
                    footer
                }
                .listRowBackground(Palette.cell)
            }
            .scrollContentBackground(.hidden)
            .background(Palette.canvas.ignoresSafeArea())
            .navigationTitle("Correct")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton("Save") {
                        submit()
                    }
                    .fontWeight(.semibold)
                    .disabled(!check.canSave)
                }
            }
        }
        .modifier(SheetTheme(size: .compact))
        .presentationDetents([.medium, .large])
        .onAppear {
            guard !loaded else { return }
            text = row.item.text
            loaded = true
            focused = true
        }
    }

    private var footer: some View {
        Group {
            if let problem = check.message {
                Text(problem)
                    .foregroundStyle(Palette.urgentText)
            } else {
                Text("The agent changes it in its notes and acts on the corrected line from now on.")
                    .foregroundStyle(Palette.text2)
            }
        }
        .font(.crew(.footnote))
    }

    private func submit() {
        guard let value = check.text else { return }
        CrewHaptics.light()
        save(value)
        dismiss()
    }
}
