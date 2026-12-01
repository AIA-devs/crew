import CrewKit
import SwiftUI

struct CallScreen: View {
    let session: CallSession
    @Environment(CrewModel.self) private var model

    private var calls: CallController { model.calls }

    private var name: String { model.agentName(session.agentId) }

    private var call: CallView? {
        session.callId.flatMap { model.state.calls[$0] }
    }

    private var phase: CallStagePhase {
        calls.stagePhase ?? .connecting
    }

    private var since: Date? {
        guard session.callId != nil else { return nil }
        if let call, call.direction == .incoming, let started = CrewDate.parse(call.startedAt) {
            return started
        }
        return session.since
    }

    var body: some View {
        ZStack {
            CallStyle.background
            VStack(spacing: 0) {
                HStack {
                    Button {
                        calls.minimize()
                    } label: {
                        Image(systemName: "arrow.down.right.and.arrow.up.left")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Minimize call")
                    Spacer()
                }
                .padding(.horizontal, 8)
                VStack(spacing: 4) {
                    Text(name)
                        .font(.system(size: 32, weight: .bold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                    CallTimer(since: since)
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Color.white.opacity(0.6))
                }
                CallFigure(agentId: session.agentId, name: name, phase: phase, size: 104, level: levelSource)
                    .padding(.top, 8)
                CallPhasePill(phase: phase)
                    .padding(.top, 4)
                let subtitle = CallStagePhase.subtitle(session)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.footnote)
                        .foregroundStyle(Color.white.opacity(0.7))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                        .padding(.top, 8)
                }
                VStack(spacing: 12) {
                    if let other = calls.otherRing {
                        CallOtherRingBanner(call: other, name: model.agentName(other.agentId))
                    }
                    if calls.connection != .open {
                        CallOfflineBanner(queued: session.queued)
                    }
                    if let problem = session.micProblem {
                        CallMicProblemCard(problem: problem, agentName: name)
                    } else {
                        CallTranscriptView(lines: call?.transcript ?? [], agentName: name, unspoken: session.unspoken, linked: session.callId != nil)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 16)
                .frame(maxHeight: .infinity, alignment: .top)
                HStack(spacing: 32) {
                    CallRoundButton(systemImage: calls.speaker ? "speaker.wave.2.fill" : "speaker.wave.2", label: "Speaker", on: calls.speaker) {
                        calls.toggleSpeaker()
                    }
                    CallRoundButton(systemImage: session.muted ? "mic.slash.fill" : "mic", label: session.muted ? "Unmute" : "Mute", on: session.muted || session.mic == .error, disabled: session.mic == .error) {
                        calls.toggleMute()
                    }
                    CallRoundButton(systemImage: "message", label: "Chat") {
                        calls.typeInChat()
                    }
                }
                .padding(.bottom, 24)
                CallEndButton(label: session.callId == nil ? "Cancel" : nil) {
                    calls.end()
                }
                .padding(.bottom, 12)
            }
        }
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Call with \(name)")
    }

    private var levelSource: () -> Double {
        let calls = self.calls
        let phase = self.phase
        return {
            switch phase {
            case .speaking: return calls.playbackLevel
            case .listening: return calls.micLevel
            default: return 0
            }
        }
    }
}

struct CallTranscriptView: View {
    let lines: [TranscriptLine]
    let agentName: String
    let unspoken: [Int]
    let linked: Bool

    var body: some View {
        let start = max(0, lines.count - 3)
        VStack(alignment: .leading, spacing: 10) {
            if lines.isEmpty {
                Text(linked ? "Speak any time. You can interrupt." : "You can start talking, \(agentName) will catch up")
                    .font(.callout)
                    .foregroundStyle(Color.white.opacity(0.55))
                    .frame(maxWidth: .infinity, alignment: .center)
                    .multilineTextAlignment(.center)
            } else {
                ForEach(start..<lines.count, id: \.self) { index in
                    let line = lines[index]
                    let latest = index == lines.count - 1
                    VStack(alignment: .leading, spacing: 3) {
                        Text(line.who == "andrei" ? "YOU" : agentName.uppercased())
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Color.white.opacity(0.45))
                        Text(unspoken.contains(index) ? "\(line.text) (not heard)" : line.text)
                            .font(.body)
                            .foregroundStyle(latest ? Color.white : Color.white.opacity(0.55))
                            .lineLimit(latest ? 6 : 2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
            }
        }
        .animation(.easeOut(duration: 0.2), value: lines.count)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Transcript")
    }
}

struct CallMicProblemCard: View {
    let problem: MicProblem
    let agentName: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 10) {
            Text(problem.title)
                .font(.headline)
                .foregroundStyle(.white)
            Text(problem.body(agentName: agentName))
                .font(.subheadline)
                .foregroundStyle(Color.white.opacity(0.6))
                .multilineTextAlignment(.center)
            HStack(spacing: 10) {
                if problem.opensSettings {
                    Button("Open Settings") {
                        MicPermission.openSettings()
                    }
                    .buttonStyle(CallPillButtonStyle(filled: true))
                    Button("Try again") {
                        model.calls.retryMic()
                    }
                    .buttonStyle(CallPillButtonStyle(filled: false))
                } else {
                    Button {
                        model.calls.retryMic()
                    } label: {
                        Label("Try again", systemImage: "arrow.clockwise")
                    }
                    .buttonStyle(CallPillButtonStyle(filled: true))
                    Button("Type in chat") {
                        model.calls.typeInChat()
                    }
                    .buttonStyle(CallPillButtonStyle(filled: false))
                }
            }
            .padding(.top, 4)
        }
        .padding(20)
        .frame(maxWidth: .infinity)
        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 1))
    }
}

struct CallPillButtonStyle: ButtonStyle {
    let filled: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(filled ? Color.black : Color.white)
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            .background(filled ? Color.white : CallStyle.glass, in: Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

struct CallOfflineBanner: View {
    let queued: Int

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "wifi.slash")
            Text(queued > 0 ? "Connection lost, reconnecting. What you say will be sent when it’s back (phrases: \(queued))." : "Connection lost, reconnecting.")
                .font(.footnote)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.25), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct CallOtherRingBanner: View {
    let call: CallView
    let name: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("\(name) is calling", systemImage: "phone.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
            HStack(spacing: 10) {
                Button("End and answer") {
                    model.calls.endAndAnswer(call)
                }
                .buttonStyle(CallPillButtonStyle(filled: true))
                Button("Decline") {
                    model.calls.decline(call)
                }
                .buttonStyle(CallPillButtonStyle(filled: false))
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CallStyle.green.opacity(0.3), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}
