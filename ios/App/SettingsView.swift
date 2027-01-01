import SwiftUI
import UIKit
import UserNotifications
import CrewKit

struct SettingsView: View {
    let changeServer: (URL) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(CrewTheme.key) private var theme: String = CrewTheme.system.rawValue
    @State private var urlText: String = ""
    @State private var invalid: Bool = false
    @State private var sleepPending: Bool? = nil
    @State private var pinnedOrder: Bool? = nil
    @State private var notifications: UNAuthorizationStatus? = nil

    private var serverFirst: Bool {
        pinnedOrder ?? (model.serverURL == nil)
    }

    private var addressChanged: Bool {
        let text: String = urlText.trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty && text != model.serverURL?.absoluteString
    }

    private var online: Bool {
        model.serverURL != nil && model.state.connection == .open
    }

    var body: some View {
        NavigationStack {
            form
                .navigationTitle("Settings")
                .navigationBarTitleDisplayMode(.large)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            done()
                        }
                        .fontWeight(.semibold)
                    }
                }
        }
        .modifier(SheetTheme())
        .interactiveDismissDisabled(addressChanged)
        .onAppear {
            urlText = model.serverURL?.absoluteString ?? ""
            if pinnedOrder == nil {
                pinnedOrder = model.serverURL == nil
            }
        }
        .task {
            await loadNotifications()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await loadNotifications() }
            }
        }
        .onChange(of: model.state.isAsleep) { _, asleep in
            if sleepPending == asleep {
                sleepPending = nil
            }
        }
        .task(id: sleepPending) {
            guard sleepPending != nil else { return }
            do {
                try await Task.sleep(nanoseconds: 6_000_000_000)
            } catch {
                return
            }
            sleepPending = nil
        }
    }

    private var form: some View {
        Form {
            if serverFirst {
                serverSection
            }
            sleepSection
            callsSection
            notificationsSection
            appearanceSection
            agentsSection
            if !serverFirst {
                serverSection
            }
            statusSection
        }
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
    }

    private var sleepSection: some View {
        Section {
            Toggle(isOn: sleepBinding) {
                SettingsIconLabel(title: "Sleep mode", systemImage: "moon.fill", color: Palette.accent, ink: Palette.onAccent)
            }
            .tint(Palette.switchOn)
            .disabled(!online)
        } footer: {
            Text(sleepFooter)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
        }
        .listRowBackground(Palette.cell)
    }

    private var sleepBinding: Binding<Bool> {
        Binding<Bool>(
            get: { sleepPending ?? model.state.isAsleep },
            set: { on in
                CrewHaptics.light()
                sleepPending = on
                model.setSleep(on)
            }
        )
    }

    private var sleepFooter: String {
        let base: String = "Message and question alerts arrive silently, calls still ring. It turns off when you write again; an agent turns it on when you say good night."
        guard let sleep = model.state.sleep else { return base }
        let agentName: String? = sleep.by.flatMap { model.state.agent($0)?.name }
        guard let detail = ChatListText.sleep(sleep, agentName: agentName, calendar: Calendar.current) else { return base }
        return "\(detail). \(base)"
    }

    private var callsSection: some View {
        Section {
            SpeechSpeedControl()
        } header: {
            CrewSectionHeader(title: "Calls and voice")
        }
        .listRowBackground(Palette.cell)
    }

    private var notificationsSection: some View {
        Section {
            Button {
                openAppSettings()
            } label: {
                HStack(spacing: 8) {
                    SettingsIconLabel(title: "Notifications", systemImage: "bell.fill", color: Palette.urgent, ink: Palette.onUrgent)
                    Spacer(minLength: 8)
                    Text(notificationText)
                        .font(.crew(.body))
                        .foregroundStyle(Palette.text2)
                    Image(systemName: "arrow.up.forward")
                        .font(.crew(.footnote))
                        .fontWeight(.semibold)
                        .foregroundStyle(Palette.text3)
                }
                .contentShape(Rectangle())
            }
            .accessibilityValue(notificationText)
            .accessibilityHint("Opens Crew in the iPhone’s Settings")
        } header: {
            CrewSectionHeader(title: "Notifications")
        } footer: {
            Text("Alerts, sounds, badges and previews are set in the iPhone’s Settings.")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
        }
        .listRowBackground(Palette.cell)
    }

    private var notificationText: String {
        guard let status = notifications else { return "" }
        switch status {
        case .authorized, .provisional, .ephemeral: return "On"
        case .denied: return "Off"
        case .notDetermined: return "Not asked"
        @unknown default: return ""
        }
    }

    private var appearanceSection: some View {
        Section {
            Picker(selection: $theme) {
                ForEach(CrewTheme.allCases) { option in
                    Text(option.label)
                        .tag(option.rawValue)
                }
            } label: {
                SettingsIconLabel(title: "Theme", systemImage: "circle.lefthalf.filled", color: Palette.placeholderBottom)
            }
            .pickerStyle(.menu)
        } header: {
            CrewSectionHeader(title: "Appearance")
        } footer: {
            Text("Text follows the iPhone’s text size.")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
        }
        .listRowBackground(Palette.cell)
    }

    private var agentsSection: some View {
        Section {
            NavigationLink {
                AgentMemoryListView()
            } label: {
                SettingsIconLabel(title: "Agent memory", systemImage: "brain.head.profile", color: Palette.actMemory, ink: Palette.onUrgent)
            }
            .disabled(model.serverURL == nil)
        } header: {
            CrewSectionHeader(title: "Agents")
        } footer: {
            Text("What each agent remembers for its next context. Correct or forget a line.")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
        }
        .listRowBackground(Palette.cell)
    }

    private var serverSection: some View {
        Section {
            TextField("wss://my-server.my-tailnet.ts.net:8443/ws", text: $urlText)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .font(.system(.subheadline, design: .monospaced))
                .foregroundStyle(Palette.text)
                .onSubmit {
                    saveAddress()
                }
                .onChange(of: urlText) {
                    invalid = false
                }
                .accessibilityLabel("Server address")
        } header: {
            CrewSectionHeader(title: "Server")
        } footer: {
            serverFooter
        }
        .listRowBackground(Palette.cell)
    }

    private var serverFooter: some View {
        VStack(alignment: .leading, spacing: 4) {
            if invalid {
                Text("Enter a ws:// or wss:// address.")
                    .foregroundStyle(Palette.urgentText)
            }
            Text("The address of your own Crew server, reached over Tailscale: wss://<server>.<tailnet>.ts.net:8443/ws. Keep Tailscale on.")
                .foregroundStyle(Palette.text2)
        }
        .font(.crew(.footnote))
    }

    private var statusSection: some View {
        Section {
            LabeledContent("Connection") {
                HStack(spacing: 6) {
                    Circle()
                        .fill(statusColor)
                        .frame(width: 7, height: 7)
                    Text(statusText)
                        .foregroundStyle(Palette.text2)
                }
            }
            .accessibilityElement(children: .combine)
            LabeledContent("Version", value: versionText)
        } header: {
            CrewSectionHeader(title: "Status")
        }
        .listRowBackground(Palette.cell)
    }

    private var statusText: String {
        guard model.serverURL != nil else { return "No server" }
        switch model.state.link {
        case .live: return "Connected"
        case .updating: return "Updating…"
        case .connecting: return "Connecting…"
        case .offline: return "No connection"
        }
    }

    private var statusColor: Color {
        guard model.serverURL != nil else { return Palette.quiet }
        switch model.state.link {
        case .live: return Palette.work
        case .updating, .connecting: return Palette.wait
        case .offline: return Palette.urgent
        }
    }

    private var versionText: String {
        let version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(version) (\(build))"
    }

    @discardableResult
    private func saveAddress() -> Bool {
        let text: String = urlText.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty || text == model.serverURL?.absoluteString {
            return true
        }
        if let url = ServerAddress.parse(text) {
            changeServer(url)
            urlText = url.absoluteString
            return true
        }
        invalid = true
        CrewHaptics.warning()
        return false
    }

    private func done() {
        if saveAddress() {
            dismiss()
        }
    }

    private func openAppSettings() {
        #if targetEnvironment(macCatalyst)
        let address: String = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "dev.aiadevs.crew")"
        #else
        let address: String = UIApplication.openSettingsURLString
        #endif
        guard let url = URL(string: address) else { return }
        UIApplication.shared.open(url)
    }

    private func loadNotifications() async {
        let settings: UNNotificationSettings = await UNUserNotificationCenter.current().notificationSettings()
        notifications = settings.authorizationStatus
    }
}

struct SettingsIconLabel: View {
    let title: String
    let systemImage: String
    let color: Color
    var ink: Color = Color.white
    @ScaledMetric(relativeTo: .body) private var tile: CGFloat = Metrics.settingsIcon

    var body: some View {
        Label {
            Text(title)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
        } icon: {
            Image(systemName: systemImage)
                .font(.system(size: tile * 0.52, weight: .semibold))
                .foregroundStyle(ink)
                .frame(width: tile, height: tile)
                .background(color, in: RoundedRectangle(cornerRadius: Radius.settingsIcon, style: .continuous))
        }
    }
}

struct SpeechSpeedControl: View {
    @Environment(CrewModel.self) private var model
    @State private var draft: Double?
    @State private var pending: Double?
    @State private var sendTask: Task<Void, Never>?
    @State private var failed: Bool = false

    var body: some View {
        let stored: Double = model.state.speechRate
        let rate: Double = draft ?? stored
        let label: String = SpeechRate.label(rate)
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                SettingsIconLabel(title: "Speech speed", systemImage: "waveform", color: Palette.work, ink: Palette.onWork)
                Spacer()
                Text(label)
                    .font(.crew(.body))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
                    .accessibilityHidden(true)
            }
            slider(label: label)
            if failed {
                Text("No connection to the server")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.urgentText)
            }
        }
        .padding(.vertical, 4)
        .onChange(of: stored) { _, value in
            if let draft, abs(draft - value) < 0.001 {
                self.draft = nil
            }
        }
        .onDisappear {
            flush()
        }
    }

    private func slider(label: String) -> some View {
        Slider(value: binding, in: SpeechRate.min...SpeechRate.max, step: SpeechRate.step) {
            Text("Speech speed")
        } minimumValueLabel: {
            bound(SpeechRate.min)
        } maximumValueLabel: {
            bound(SpeechRate.max)
        }
        .tint(Palette.accent)
        .accessibilityValue(label)
    }

    private func bound(_ value: Double) -> Text {
        Text("\(Int(value))×")
            .font(.crew(.footnote))
            .foregroundStyle(Palette.text2)
    }

    private var binding: Binding<Double> {
        Binding<Double>(
            get: { draft ?? model.state.speechRate },
            set: { change($0) }
        )
    }

    private func change(_ value: Double) {
        guard value.isFinite else { return }
        let snapped: Double = SpeechRate.snapped(value)
        draft = snapped
        pending = snapped
        failed = false
        sendTask?.cancel()
        let delay: UInt64 = UInt64(SpeechRate.sendDelay * 1_000_000_000)
        sendTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: delay)
            guard !Task.isCancelled else { return }
            await send()
        }
    }

    private func send() async {
        sendTask = nil
        guard let value = pending else { return }
        pending = nil
        let sent: Bool = await model.setSpeechRate(value)
        if !sent {
            draft = nil
            failed = true
        }
    }

    private func flush() {
        sendTask?.cancel()
        sendTask = nil
        guard let value = pending else { return }
        pending = nil
        let model = self.model
        Task { @MainActor in
            _ = await model.setSpeechRate(value)
        }
    }
}
