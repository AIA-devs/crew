import SwiftUI
import UIKit
import CrewKit

struct SettingsView: View {
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage(CrewTheme.key) private var theme: String = CrewTheme.system.rawValue
    @State private var urlText: String = ""
    @State private var invalid: Bool = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    SectionTitle(text: "Theme")
                    ThemePicker(selection: $theme)
                    SectionTitle(text: "Calls")
                    SettingsGroup {
                        SpeechSpeedControl()
                            .padding(.horizontal, 16)
                            .padding(.vertical, 14)
                    }
                    SectionTitle(text: "Server")
                    SettingsGroup {
                        VStack(alignment: .leading, spacing: 10) {
                            TextField("wss://host:port/ws", text: $urlText)
                                .keyboardType(.URL)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .font(.system(size: 15, design: .monospaced))
                                .foregroundStyle(Palette.text)
                            if invalid {
                                Text("Enter a ws:// or wss:// address.")
                                    .font(.footnote)
                                    .foregroundStyle(Palette.urgent)
                            }
                            Rectangle()
                                .fill(Palette.separator)
                                .frame(height: 0.5)
                            Button {
                                urlText = model.defaultURL.absoluteString
                                invalid = false
                            } label: {
                                Text("Use default")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Palette.accent)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(DimOnPress())
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                    }
                    Text("Crew is reached over Tailscale. Keep Tailscale on.")
                        .font(.caption)
                        .foregroundStyle(Palette.text3)
                        .padding(.horizontal, 14)
                        .padding(.top, 7)
                    SectionTitle(text: "Status")
                    SettingsGroup {
                        VStack(spacing: 0) {
                            SettingsRow(title: "Connection", value: statusText)
                            Rectangle()
                                .fill(Palette.separator)
                                .frame(height: 0.5)
                                .padding(.leading, 16)
                            SettingsRow(title: "Version", value: versionText)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 32)
            }
            .background(Palette.canvas.ignoresSafeArea())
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
                    .fontWeight(.semibold)
                }
            }
            .onAppear {
                urlText = model.serverURL.absoluteString
            }
        }
        .tint(Palette.accent)
        .preferredColorScheme((CrewTheme(rawValue: theme) ?? .system).scheme)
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

struct SettingsGroup<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct SettingsRow: View {
    let title: String
    let value: String

    var body: some View {
        HStack {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(Palette.text)
            Spacer(minLength: 8)
            Text(value)
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }
}

struct ThemePicker: View {
    @Binding var selection: String

    var body: some View {
        HStack(spacing: 2) {
            ForEach(CrewTheme.allCases) { option in
                let on: Bool = selection == option.rawValue
                Button {
                    withAnimation(.easeInOut(duration: 0.25)) {
                        selection = option.rawValue
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: option.icon)
                            .font(.system(size: 14, weight: .medium))
                        Text(option.label)
                            .font(.subheadline.weight(on ? .semibold : .regular))
                    }
                    .foregroundStyle(on ? Palette.text : Palette.text2)
                    .frame(maxWidth: .infinity)
                    .frame(height: 36)
                    .background {
                        if on {
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(Palette.surface)
                                .shadow(color: Color.black.opacity(0.08), radius: 2, x: 0, y: 1)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(3)
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
                    .font(.subheadline)
                    .foregroundStyle(Palette.text)
                Spacer()
                Text(label)
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text)
                    .accessibilityHidden(true)
            }
            Slider(value: binding, in: SpeechRate.min...SpeechRate.max, step: SpeechRate.step)
                .tint(Palette.accent)
                .accessibilityLabel("Speech speed")
                .accessibilityValue(label)
            if failed {
                Text("No connection to the server")
                    .font(.footnote)
                    .foregroundStyle(Palette.urgent)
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
