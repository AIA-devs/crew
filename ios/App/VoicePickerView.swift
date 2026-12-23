import CrewKit
import SwiftUI

struct VoicePickerSheet: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("crew.voiceSampleLanguage") private var languageCode: String = VoiceSampleLanguage.ru.rawValue
    @State private var choice: VoiceChoice = VoiceChoice()
    @State private var player: VoicePreviewPlayer = VoicePreviewPlayer()
    @State private var toast: String? = nil

    private var agent: AgentView? {
        model.state.agent(agentId)
    }

    private var language: VoiceSampleLanguage {
        VoiceSampleLanguage(rawValue: languageCode) ?? .ru
    }

    private var inCall: Bool {
        model.calls.session != nil || model.calls.incoming != nil
    }

    private var callText: String {
        if let session = model.calls.session { return "with \(session.agentId), \(session.callId ?? "not connected")" }
        return "\(model.calls.incoming?.agentId ?? "-") rings"
    }

    var body: some View {
        NavigationStack {
            list
                .navigationTitle(agent.map { "Voice for \($0.name)" } ?? "Voice")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        ConfirmButton("Done") {
                            dismiss()
                        }
                        .fontWeight(.semibold)
                    }
                }
        }
        .modifier(SheetTheme())
        .overlay(alignment: .bottom) {
            if let toast {
                ToastLabel(text: toast)
                    .padding(.bottom, 24)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
            }
        }
        .onChange(of: agent?.voiceId) { _, current in
            let waiting: Bool = choice.pending != nil
            choice.confirm(current: current)
            if waiting && choice.pending == nil {
                CrewHaptics.success()
            }
        }
        .onChange(of: inCall, initial: true) { _, busy in
            guard busy else { return }
            player.stop()
            player.report(.call(callText))
        }
        .onChange(of: model.calls.coversScreen) { _, covers in
            if covers { dismiss() }
        }
        .onChange(of: player.failures) {
            show(toast: "Couldn’t play the voice sample")
        }
        .modifier(ConfirmWindow(deadline: choice.deadline, restart: { choice.restart(at: $0) }, expire: { (now: Date) in
            if choice.expire(now: now) {
                CrewHaptics.warning()
                show(toast: VoiceChoice.failed)
            }
        }))
        .onDisappear {
            player.stop()
        }
    }

    private var list: some View {
        let voices: [VoiceView] = model.state.voices
        let selected: String? = choice.selected(current: agent?.voiceId)
        return List {
            Section {
                Picker("Sample in", selection: languageBinding) {
                    ForEach(VoiceSampleLanguage.allCases, id: \.self) { (option: VoiceSampleLanguage) in
                        Text(option.label).tag(option)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityLabel("Sample language")
            } header: {
                CrewSectionHeader(title: "Sample in")
            }
            .listRowBackground(Palette.cell)
            Section {
                if voices.isEmpty {
                    Text("No voices are available yet.")
                        .font(.crew(.body))
                        .foregroundStyle(Palette.text2)
                }
                ForEach(voices) { (voice: VoiceView) in
                    VoiceRow(
                        voice: voice,
                        selected: voice.id == selected,
                        pending: voice.id == choice.pending,
                        phase: player.phase(of: VoiceSampleKey(voiceId: voice.id, language: language)),
                        canPlay: !inCall,
                        play: { play(voice) },
                        pick: { pick(voice) }
                    )
                }
            } header: {
                CrewSectionHeader(title: "Voices")
            } footer: {
                Text("The agent speaks with this voice in calls, from its next line.")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
            }
            .listRowBackground(Palette.cell)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
    }

    private var languageBinding: Binding<VoiceSampleLanguage> {
        Binding<VoiceSampleLanguage>(
            get: { language },
            set: { (next: VoiceSampleLanguage) in
                player.stop()
                languageCode = next.rawValue
            }
        )
    }

    private func play(_ voice: VoiceView) {
        guard !inCall else { return }
        player.toggle(VoiceSampleKey(voiceId: voice.id, language: language), socket: model.serverURL, rate: model.state.speechRate)
    }

    private func pick(_ voice: VoiceView) {
        guard choice.choose(voice.id, current: agent?.voiceId, now: Date()) else { return }
        CrewHaptics.light()
        let voiceId: String = voice.id
        Task { @MainActor in
            let sent: Bool = await model.setVoice(voiceId, agentId: agentId)
            if !sent {
                choice.notSent()
                CrewHaptics.warning()
                show(toast: VoiceChoice.offline)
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

private struct VoiceRow: View {
    let voice: VoiceView
    let selected: Bool
    let pending: Bool
    let phase: VoicePreviewPlayer.Phase?
    let canPlay: Bool
    let play: () -> Void
    let pick: () -> Void

    private var gender: String {
        VoiceSamples.genderLabel(voice.gender)
    }

    var body: some View {
        HStack(spacing: 12) {
            VoiceSampleButton(name: voice.name, phase: phase, action: play)
                .disabled(!canPlay)
            Button(action: pick) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(voice.name)
                                .font(.crew(.body))
                                .fontWeight(selected ? .semibold : .regular)
                                .foregroundStyle(Palette.text)
                            Text(gender)
                                .font(.crew(.caption))
                                .foregroundStyle(Palette.text2)
                        }
                        if !voice.description.isEmpty {
                            Text(voice.description)
                                .font(.crew(.footnote))
                                .foregroundStyle(Palette.text2)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Group {
                        if pending {
                            ProgressView()
                                .controlSize(.small)
                        } else if selected {
                            Image(systemName: "checkmark")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Palette.accentText)
                        }
                    }
                    .frame(width: 22)
                }
                .padding(.vertical, 2)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(voice.name), \(gender)")
            .accessibilityValue(voice.description)
            .accessibilityHint(selected ? "" : "Makes it the agent’s voice")
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
    }
}

struct VoiceSampleButton: View {
    let name: String
    let phase: VoicePreviewPlayer.Phase?
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .fill(phase == nil ? Palette.accentSoft : Palette.accent)
                switch phase {
                case .some(.loading):
                    ProgressView()
                        .controlSize(.small)
                        .tint(Palette.onAccent)
                case .some(.playing):
                    Image(systemName: "stop.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(Palette.onAccent)
                case .none:
                    Image(systemName: "play.fill")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Palette.accentText)
                        .offset(x: 1)
                }
            }
            .frame(width: 34, height: 34)
            .opacity(enabled ? 1 : 0.45)
            .contentShape(Circle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(phase == nil ? "Play the \(name) sample" : "Stop the \(name) sample")
        .help(enabled ? (phase == nil ? "Play a sample" : "Stop") : "Not available during a call")
    }
}
