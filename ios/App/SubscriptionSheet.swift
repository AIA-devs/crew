import CrewKit
import SwiftUI

struct SubscriptionSheet: View {
    private enum Page: Hashable { case usage, accounts, birds }

    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var page: Page
    @State private var view: CrewKit.Subscriptions?
    @State private var error: String?
    @State private var pending: String?
    @State private var invalidated = false

    init(showUsage: Bool) {
        _page = State(initialValue: showUsage ? .usage : .accounts)
    }

    var body: some View {
        NavigationStack {
            VStack {
                Picker("Details", selection: $page) {
                    if !model.state.usage.isEmpty { Text("Usage").tag(Page.usage) }
                    Text("Accounts").tag(Page.accounts)
                    Text("Birds").tag(Page.birds)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                if page != .usage { status }
                List {
                    if page == .usage {
                        ForEach(model.state.usage) { meter in
                            TimelineView(.everyMinute) { context in
                                UsageDetailsBlock(details: UsageText.details(meter, now: context.date, calendar: .current))
                            }
                            .listRowBackground(Palette.cell)
                        }
                    } else if let view, model.state.isLive {
                        if page == .accounts {
                            accounts(view)
                        } else {
                            birds(view)
                        }
                    }
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
            }
            .background(Palette.canvas.ignoresSafeArea())
            .navigationTitle("Subscriptions & birds")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        if page == .usage { model.refreshUsage() }
                        else { request(.get(refresh: true)) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(pending != nil || !model.state.isLive)
                    .accessibilityLabel("Refresh subscriptions")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .modifier(SheetTheme())
        .onAppear {
            if page == .usage { model.refreshUsage() }
            else { request(.get()) }
        }
        .onChange(of: page) {
            if page != .usage && view == nil && pending == nil { request(.get()) }
        }
        .onChange(of: model.state.usage.isEmpty) {
            if model.state.usage.isEmpty && page == .usage { page = .accounts }
        }
        .onChange(of: model.state.subscriptionsVersion) {
            if pending != nil { invalidated = true }
            else if page != .usage { request(.get()) }
            else { view = nil }
        }
        .onChange(of: model.serverURL) { dismiss() }
        .onChange(of: model.state.isLive) {
            view = nil
            if model.state.isLive && page != .usage { request(.get()) }
        }
        .onChange(of: model.calls.coversScreen) {
            if model.calls.coversScreen { dismiss() }
        }
    }

    @ViewBuilder private var status: some View {
        if !model.state.isLive {
            Text("Offline. Reconnect to check settings.").foregroundStyle(Palette.waitText)
        } else if let error {
            Text(error + (view == nil ? "" : " Displayed settings may be stale. Refresh before editing."))
                .font(.crew(.footnote))
                .foregroundStyle(Palette.urgentText)
                .padding(.horizontal)
        } else if let pending {
            ProgressView(pending).font(.crew(.footnote))
        }
    }

    @ViewBuilder private func accounts(_ view: CrewKit.Subscriptions) -> some View {
        Section {
            if let error = view.projectsError { Text(error).foregroundStyle(Palette.waitText) }
            if view.accounts.isEmpty { Text("No accounts available.") }
            ForEach(view.accounts) { account in
                TimelineView(.everyMinute) { context in
                    SubscriptionRow(account: account, birds: view.birds, now: context.date)
                }
            }
        } header: {
            Text("Limits are shared across each account. No separate project limits are reported. Projects include sub-agents, fallbacks and T3 routes.")
                .textCase(nil)
        }
        .listRowBackground(Palette.cell)
    }

    @ViewBuilder private func birds(_ view: CrewKit.Subscriptions) -> some View {
        Section {
            if view.birds.isEmpty { Text("No birds configured.") }
            ForEach(view.birds) { bird in
                BirdSettingsRow(bird: bird, data: view) { change in
                    request(.set(agentId: bird.id, revision: bird.revision, change: change))
                }
                .disabled(pending != nil || error != nil)
            }
        } header: {
            Text("Model changes apply to the next turn. Voice changes apply to new speech.")
                .textCase(nil)
        }
        .listRowBackground(Palette.cell)
    }

    private func request(_ action: SubscriptionRequest) {
        guard pending == nil, model.state.isLive, let server = model.serverURL else { return }
        error = nil
        invalidated = false
        if case .set = action { pending = "Saving…" }
        else { pending = "Checking…" }
        Task { @MainActor in
            let result = await model.connection.subscriptions(action, server: server)
            guard model.serverURL == server else { return }
            pending = nil
            switch result {
            case .loaded(let updated):
                view = updated
                if invalidated { request(.get()) }
            case .failed(let reason):
                error = reason
            }
        }
    }
}

private struct SubscriptionRow: View {
    let account: SubscriptionAccount
    let birds: [BirdSettings]
    let now: Date

    private var current: [BirdSettings] {
        birds.filter { account.directInstance($0.instanceId) != nil }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(account.title)
                .font(.crew(.headline))
                .foregroundStyle(Palette.text)
            Text("\(account.driver) · \(account.plan ?? "Plan unavailable")")
            let status = account.status(at: now)
            if status != .current {
                Text(status == .stale ? "Stale reading" : "Usage unavailable")
                    .foregroundStyle(Palette.waitText)
            }
            if let error = account.error { Text(error) }
            ForEach(account.limits.indices, id: \.self) { index in
                let limit = account.limits[index]
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(limit.display)
                        Spacer()
                        Text("\(limit.usedPercent.formatted())% used").monospacedDigit()
                    }
                    .foregroundStyle(Palette.text)
                    if let reset = limit.resetsAt.flatMap(CrewDate.parse) {
                        Text("Resets \(reset.formatted(date: .abbreviated, time: .shortened))")
                    } else {
                        Text("Reset unavailable")
                    }
                }
                .padding(.vertical, 3)
                .accessibilityElement(children: .combine)
            }
            if let date = account.checkedAt.flatMap(CrewDate.parse) {
                Text("Checked \(date.formatted(date: .abbreviated, time: .shortened))")
            }
            Text("Projects · \(account.projects.isEmpty ? "None linked" : account.projects.joined(separator: ", "))")
            ForEach(current) { bird in
                Text("Current · \(bird.name) · \(bird.instanceId ?? "Account unavailable") · \(bird.model.map(AgentPanelModel.modelLabel) ?? "Model unavailable")")
            }
            ForEach(account.routeLines(for: birds), id: \.self) { line in
                Text(line)
            }
        }
        .font(.crew(.footnote))
        .foregroundStyle(Palette.text2)
    }
}

private struct BirdSettingsRow: View {
    let bird: BirdSettings
    let data: CrewKit.Subscriptions
    let save: (BirdChange) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(bird.name == bird.project ? bird.name : "\(bird.name) · \(bird.project)")
                .font(.crew(.headline))
            Text("Current · \(data.instanceName(bird.instanceId)) · \(bird.model.map(AgentPanelModel.modelLabel) ?? "Model unavailable")")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
            if let next = bird.nextInstanceId, next != bird.instanceId {
                Text("Next account · \(data.instanceName(next))")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
            }
            Picker("Next model", selection: Binding(get: { bird.nextModel ?? "" }, set: { save(.model($0)) })) {
                if !bird.modelChoices.contains(bird.nextModel ?? "") {
                    Text(bird.nextModel.map(AgentPanelModel.modelLabel) ?? "Read only").tag(bird.nextModel ?? "").disabled(true)
                }
                ForEach(bird.modelChoices, id: \.self) { model in Text(AgentPanelModel.modelLabel(model)).tag(model) }
            }
            .pickerStyle(.menu)
            .disabled(bird.modelChoices.isEmpty)
            if bird.modelChoices.isEmpty {
                Text("Model changes unavailable for this bird.")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
            }
            Picker("Voice", selection: Binding(get: { bird.voiceId ?? "" }, set: { save(.voice($0)) })) {
                if !data.voices.contains(where: { $0.id == bird.voiceId }) {
                    Text("Unavailable").tag(bird.voiceId ?? "").disabled(true)
                }
                ForEach(data.voices) { voice in Text(voice.name).tag(voice.id) }
            }
            .pickerStyle(.menu)
            .disabled(data.voices.isEmpty)
            Toggle("Allow this bird to change its own model and voice", isOn: Binding(
                get: { bird.allowSelfChanges },
                set: { save(.allowSelfChanges($0)) }
            ))
            .font(.crew(.footnote))
        }
        .padding(.vertical, 4)
    }
}
