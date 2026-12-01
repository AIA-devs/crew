import SwiftUI
import UIKit
import CrewKit

struct SettingsView: View {
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var urlText: String = ""
    @State private var invalid: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("wss://host:port/ws", text: $urlText)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())
                    if invalid {
                        Text("Enter a ws:// or wss:// address.")
                            .font(.footnote)
                            .foregroundStyle(Color.red)
                    }
                    Button("Use default") {
                        urlText = model.defaultURL.absoluteString
                        invalid = false
                    }
                } header: {
                    Text("Server")
                } footer: {
                    Text("Crew is reached over Tailscale. Keep Tailscale on.")
                }
                Section("Calls") {
                    SpeechSpeedControl()
                }
                Section("Status") {
                    LabeledContent("Connection", value: statusText)
                    LabeledContent("Version", value: versionText)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if model.setServerURL(urlText) {
                            dismiss()
                        } else {
                            invalid = true
                        }
                    }
                }
            }
            .onAppear {
                urlText = model.serverURL.absoluteString
            }
        }
    }

    private var statusText: String {
        switch model.state.connection {
        case .open: return "Connected"
        case .connecting: return "Connecting…"
        case .offline: return "No connection"
        }
    }

    private var versionText: String {
        let version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(version) (\(build))"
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
                Text("Speech speed")
                Spacer()
                Text(label)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            Slider(value: binding, in: SpeechRate.min...SpeechRate.max, step: SpeechRate.step)
                .accessibilityLabel("Speech speed")
                .accessibilityValue(label)
            if failed {
                Text("No connection to the server")
                    .font(.footnote)
                    .foregroundStyle(Color.red)
            }
        }
        .onChange(of: stored) { _, value in
            if let draft, abs(draft - value) < 0.001 {
                self.draft = nil
            }
        }
        .onDisappear {
            flush()
        }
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
