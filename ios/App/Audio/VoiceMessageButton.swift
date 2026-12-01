import CrewKit
import SwiftUI

struct VoiceMessageButton: View {
    let agentId: String
    let replyTo: Int?
    let questionId: String?
    let isRecording: Binding<Bool>?

    @Environment(CrewModel.self) private var model
    @State private var recorder: VoiceRecorder?
    @State private var recording: Bool = false
    @State private var starting: Bool = false
    @State private var levels: [Double] = Array(repeating: 0, count: VoiceMessageButton.barCount)
    @State private var elapsed: TimeInterval = 0
    @State private var meterTask: Task<Void, Never>?
    @State private var showDenied: Bool = false
    @State private var showFailed: Bool = false

    static let barCount: Int = 24

    init(agentId: String, replyTo: Int? = nil, questionId: String? = nil, isRecording: Binding<Bool>? = nil) {
        self.agentId = agentId
        self.replyTo = replyTo
        self.questionId = questionId
        self.isRecording = isRecording
    }

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        Group {
            if recording {
                recordingBar
            } else {
                Button(action: begin) {
                    Image(systemName: "mic")
                        .font(.system(size: 20, weight: .regular))
                        .frame(width: 36, height: 36)
                }
                .disabled(inCall || starting)
                .accessibilityLabel("Record a voice message")
            }
        }
        .onDisappear(perform: cancel)
        .onChange(of: inCall) { _, calling in
            if calling { cancel() }
        }
        .alert("No microphone access", isPresented: $showDenied) {
            Button("Open Settings") { MicPermission.openSettings() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Turn it on in Settings → Crew → Microphone")
        }
        .alert("Couldn’t record", isPresented: $showFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("The microphone is unavailable right now.")
        }
    }

    private var recordingBar: some View {
        HStack(spacing: 10) {
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
                    .background(Color(uiColor: .tertiarySystemFill), in: Circle())
            }
            .accessibilityLabel("Cancel voice message")
            Circle()
                .fill(Color.red)
                .frame(width: 8, height: 8)
            VoiceLevelBars(levels: levels)
                .frame(height: 24)
                .frame(maxWidth: .infinity)
            Text(Self.clock(elapsed))
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(.secondary)
            Button(action: send) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 32))
            }
            .accessibilityLabel("Send voice message")
        }
        .frame(maxWidth: .infinity)
    }

    private func begin() {
        guard !recording, !starting, !inCall else { return }
        starting = true
        let recorder = VoiceRecorder()
        self.recorder = recorder
        Task { @MainActor in
            do {
                try await recorder.start()
                starting = false
                guard self.recorder === recorder, !inCall else {
                    recorder.cancel()
                    return
                }
                levels = Array(repeating: 0, count: Self.barCount)
                elapsed = 0
                setRecording(true)
                meter(recorder)
            } catch VoiceRecorderError.denied {
                starting = false
                self.recorder = nil
                showDenied = true
            } catch {
                starting = false
                self.recorder = nil
                showFailed = true
            }
        }
    }

    private func meter(_ recorder: VoiceRecorder) {
        meterTask?.cancel()
        meterTask = Task { @MainActor in
            while !Task.isCancelled && recorder.isRecording {
                levels.append(recorder.level())
                if levels.count > Self.barCount { levels.removeFirst(levels.count - Self.barCount) }
                elapsed = recorder.duration
                try? await Task.sleep(nanoseconds: 90_000_000)
            }
        }
    }

    private func send() {
        guard let recorder else { return }
        stopMeter()
        let data = recorder.stop()
        self.recorder = nil
        setRecording(false)
        guard let data else {
            showFailed = true
            return
        }
        model.calls.sendVoiceMessage(agentId: agentId, mime: VoiceRecorder.mime, data: data, questionId: questionId, replyTo: replyTo)
    }

    private func cancel() {
        stopMeter()
        recorder?.cancel()
        recorder = nil
        starting = false
        if recording { setRecording(false) }
    }

    private func stopMeter() {
        meterTask?.cancel()
        meterTask = nil
    }

    private func setRecording(_ value: Bool) {
        recording = value
        isRecording?.wrappedValue = value
    }

    static func clock(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

struct VoiceLevelBars: View {
    let levels: [Double]

    var body: some View {
        GeometryReader { geometry in
            let count = max(1, levels.count)
            let spacing: CGFloat = 2
            let width = max(1, (geometry.size.width - spacing * CGFloat(count - 1)) / CGFloat(count))
            HStack(alignment: .center, spacing: spacing) {
                ForEach(Array(levels.enumerated()), id: \.offset) { _, level in
                    Capsule()
                        .fill(Color.accentColor)
                        .frame(width: width, height: max(3, geometry.size.height * CGFloat(level)))
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height, alignment: .center)
            .animation(.linear(duration: 0.09), value: levels)
        }
    }
}
