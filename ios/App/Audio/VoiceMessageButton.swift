import CrewKit
import SwiftUI

@Observable
final class VoiceDraft {
    static let historyLimit: Int = 120

    private(set) var recording: Bool = false
    private(set) var starting: Bool = false
    private(set) var levels: [Double] = []
    private(set) var elapsed: TimeInterval = 0
    var showDenied: Bool = false
    var showFailed: Bool = false

    @ObservationIgnored private var recorder: VoiceRecorder?
    @ObservationIgnored private var meterTask: Task<Void, Never>?

    var active: Bool { recording || starting }

    @MainActor
    func begin(blocked: @escaping @MainActor () -> Bool) {
        guard !recording, !starting, !blocked() else { return }
        starting = true
        let recorder = VoiceRecorder()
        self.recorder = recorder
        Task { @MainActor in
            do {
                try await recorder.start()
                self.starting = false
                guard self.recorder === recorder, !blocked() else {
                    recorder.cancel()
                    if self.recorder === recorder { self.recorder = nil }
                    return
                }
                self.levels = []
                self.elapsed = 0
                self.recording = true
                self.meter(recorder)
            } catch VoiceRecorderError.denied {
                self.starting = false
                self.recorder = nil
                self.showDenied = true
            } catch {
                self.starting = false
                self.recorder = nil
                self.showFailed = true
            }
        }
    }

    @MainActor
    func finish() -> Data? {
        guard let recorder else { return nil }
        stopMeter()
        let data: Data? = recorder.stop()
        self.recorder = nil
        recording = false
        if data == nil {
            showFailed = true
        }
        return data
    }

    @MainActor
    func cancel() {
        stopMeter()
        recorder?.cancel()
        recorder = nil
        starting = false
        recording = false
    }

    @MainActor
    private func meter(_ recorder: VoiceRecorder) {
        meterTask?.cancel()
        meterTask = Task { @MainActor in
            while !Task.isCancelled && recorder.isRecording {
                var next: [Double] = self.levels
                next.append(recorder.level())
                if next.count > VoiceDraft.historyLimit {
                    next.removeFirst(next.count - VoiceDraft.historyLimit)
                }
                self.levels = next
                self.elapsed = recorder.duration
                try? await Task.sleep(nanoseconds: 90_000_000)
            }
        }
    }

    @MainActor
    private func stopMeter() {
        meterTask?.cancel()
        meterTask = nil
    }

    static func clock(_ seconds: TimeInterval) -> String {
        let total: Int = max(0, Int(seconds))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

struct VoiceAlerts: ViewModifier {
    @Bindable var draft: VoiceDraft

    func body(content: Content) -> some View {
        content
            .alert("No microphone access", isPresented: $draft.showDenied) {
                Button("Open Settings") { MicPermission.openSettings() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Turn it on in Settings → Crew → Microphone")
            }
            .alert("Couldn’t record", isPresented: $draft.showFailed) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("The microphone is unavailable right now.")
            }
    }
}

extension View {
    func voiceAlerts(_ draft: VoiceDraft) -> some View {
        modifier(VoiceAlerts(draft: draft))
    }
}

struct RoundIconButton: View {
    let systemImage: String
    var size: CGFloat = 38
    var iconSize: CGFloat = 18
    var weight: Font.Weight = .semibold
    let foreground: Color
    let background: Color
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: iconSize, weight: weight))
                .foregroundStyle(foreground)
                .frame(width: size, height: size)
                .background(background, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(PressScale(scale: 0.92))
        .accessibilityLabel(label)
    }
}

struct VoiceRecordingRow: View {
    let draft: VoiceDraft
    var barCountHint: Int = 60
    let onCancel: () -> Void
    let onSend: () -> Void
    @State private var blink: Bool = false

    var body: some View {
        HStack(spacing: 10) {
            RoundIconButton(systemImage: "xmark", size: 32, iconSize: 14, foreground: Palette.text2, background: Palette.muted, label: "Cancel voice message", action: onCancel)
                .macCancelKey()
            Circle()
                .fill(Palette.urgent)
                .frame(width: 8, height: 8)
                .opacity(blink ? 0.3 : 1)
            Text(VoiceDraft.clock(draft.elapsed))
                .font(.body.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Palette.text)
            if draft.recording {
                VoiceLevelBars(levels: draft.levels)
                    .frame(height: 28)
                    .frame(maxWidth: .infinity)
            } else {
                Text("Turning on the microphone…")
                    .font(.footnote)
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            RoundIconButton(systemImage: "arrow.up", size: 32, iconSize: 15, weight: .bold, foreground: Palette.onAccent, background: Palette.accent, label: "Send voice message", action: onSend)
                .disabled(!draft.recording)
                .macSendKey()
        }
        .onAppear {
            withAnimation(.easeInOut(duration: 0.5).repeatForever(autoreverses: true)) {
                blink = true
            }
        }
    }
}

extension View {
    @ViewBuilder
    func macCancelKey() -> some View {
        #if targetEnvironment(macCatalyst)
        keyboardShortcut(.cancelAction)
        #else
        self
        #endif
    }

    @ViewBuilder
    func macSendKey() -> some View {
        #if targetEnvironment(macCatalyst)
        keyboardShortcut(.defaultAction)
        #else
        self
        #endif
    }
}

struct VoiceLevelBars: View {
    let levels: [Double]

    var body: some View {
        GeometryReader { geometry in
            let count: Int = max(1, Int((geometry.size.width + 2) / 5))
            let shown: [Double] = Array(levels.suffix(count))
            let empty: Int = max(0, count - shown.count)
            HStack(alignment: .center, spacing: 2) {
                ForEach(0..<empty, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(Palette.separator)
                        .frame(width: 3, height: 3)
                }
                ForEach(Array(shown.enumerated()), id: \.offset) { pair in
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(Palette.accent)
                        .frame(width: 3, height: VoiceLevelBars.height(pair.element))
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height, alignment: .trailing)
            .animation(.linear(duration: 0.09), value: levels)
        }
        .accessibilityHidden(true)
    }

    static func height(_ level: Double) -> CGFloat {
        let value: Double = max(3, (3 + level * 21).rounded())
        return CGFloat(value)
    }
}
