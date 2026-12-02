import CrewKit
import SwiftUI
import UIKit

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
        return CallSince.of(session, state: model.state)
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
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(Color.white.opacity(0.85))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressScale(scale: 0.94))
                    .accessibilityLabel("Minimize call")
                    Spacer()
                }
                .padding(.horizontal, 8)
                .frame(height: 52)
                VStack(spacing: 2) {
                    Text(name)
                        .font(.largeTitle.weight(.semibold))
                        .tracking(-0.5)
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                    CallTimer(since: since)
                        .font(.callout)
                        .monospacedDigit()
                        .foregroundStyle(Color.white.opacity(0.6))
                }
                .padding(.horizontal, 24)
                CallFigure(agentId: session.agentId, name: name, phase: phase, size: 216, level: levelSource)
                    .padding(.top, 18)
                CallPhasePill(phase: phase)
                    .padding(.top, 14)
                let subtitle: String = CallStagePhase.subtitle(session)
                Text(subtitle.isEmpty ? " " : subtitle)
                    .font(.footnote)
                    .foregroundStyle(Color.white.opacity(0.55))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .padding(.top, 10)
                    .opacity(subtitle.isEmpty ? 0 : 1)
                VStack(spacing: 16) {
                    Spacer(minLength: 0)
                    if let other = calls.otherRing {
                        CallOtherRingBanner(call: other, name: model.agentName(other.agentId))
                    }
                    if calls.connection != .open {
                        CallOfflineBanner(queued: session.queued)
                    }
                    if let problem = session.micProblem {
                        CallMicProblemCard(problem: problem, agentName: name)
                            .transition(.scale(scale: 0.96).combined(with: .opacity))
                    } else {
                        CallTranscriptView(lines: call?.transcript ?? [], agentName: name, unspoken: session.unspoken, linked: session.callId != nil)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
                .frame(maxHeight: .infinity)
                .animation(.easeOut(duration: 0.28), value: session.micProblem)
                VStack(spacing: 22) {
                    HStack(spacing: 20) {
                        CallRoundButton(systemImage: session.muted ? "mic.slash" : "mic", label: session.muted ? "Unmute" : "Mute", on: session.muted, disabled: session.mic == .error) {
                            calls.toggleMute()
                        }
                        CallRoundButton(systemImage: calls.speaker ? "speaker.wave.2.fill" : "speaker.wave.2", label: "Speaker", on: calls.speaker) {
                            calls.toggleSpeaker()
                        }
                        CallRoundButton(systemImage: "bubble.left", label: "Chat") {
                            calls.typeInChat()
                        }
                    }
                    CallEndButton(label: session.callId == nil ? "Cancel" : nil) {
                        calls.end()
                    }
                }
                .padding(.bottom, 36)
            }
        }
        .ignoresSafeArea(.keyboard)
        .onAppear {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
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
        VStack(alignment: .leading, spacing: 14) {
            if lines.isEmpty {
                Text(linked ? "Speak any time. You can interrupt." : "You can start talking, \(agentName) will catch up")
                    .font(.footnote)
                    .foregroundStyle(Color.white.opacity(0.45))
                    .frame(maxWidth: .infinity, alignment: .center)
                    .multilineTextAlignment(.center)
            } else {
                ForEach(start..<lines.count, id: \.self) { index in
                    let line = lines[index]
                    let latest = index == lines.count - 1
                    VStack(alignment: .leading, spacing: 3) {
                        Text(line.who == "andrei" ? "YOU" : agentName.uppercased())
                            .font(.caption2.weight(.semibold))
                            .tracking(0.44)
                            .foregroundStyle(Color.white.opacity(latest ? 0.5 : 0.32))
                        Text(unspoken.contains(index) ? "\(line.text) (not heard)" : line.text)
                            .font(.callout)
                            .foregroundStyle(Color.white.opacity(latest ? 0.93 : 0.5))
                            .lineLimit(latest ? 6 : 2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity.combined(with: .offset(y: 8)))
                }
            }
        }
        .animation(.smooth(duration: 0.26), value: lines.count)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Transcript")
    }
}

struct CallMicProblemCard: View {
    let problem: MicProblem
    let agentName: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: "mic.slash")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(CallStyle.alertText)
                .frame(width: 44, height: 44)
                .background(CallStyle.alert.opacity(0.16), in: Circle())
                .padding(.bottom, 6)
            Text(problem.title)
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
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
            .padding(.top, 12)
        }
        .padding(.horizontal, 24)
        .padding(.top, 24)
        .padding(.bottom, 20)
        .frame(maxWidth: .infinity)
        .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
    }
}

struct CallPillButtonStyle: ButtonStyle {
    let filled: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.semibold))
            .foregroundStyle(filled ? Color.hex(0x18181B) : Color.white)
            .padding(.horizontal, 16)
            .frame(height: 36)
            .background(filled ? Color.white : CallStyle.glass, in: Capsule())
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct CallOfflineBanner: View {
    let queued: Int

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "wifi.slash")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Color.hex(0xF5A524))
            Text(queued > 0 ? "Connection lost, reconnecting. What you say will be sent when it’s back (phrases: \(queued))." : "Connection lost, reconnecting.")
                .font(.footnote)
                .foregroundStyle(CallStyle.thinking)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.hex(0xF5A524, 0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.hex(0xF5A524, 0.28), lineWidth: 1))
    }
}

struct CallOtherRingBanner: View {
    let call: CallView
    let name: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                AgentAvatar(agentId: call.agentId, name: name, size: AvatarSize.header)
                VStack(alignment: .leading, spacing: 1) {
                    Text("\(name) is calling")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                    if let reason = call.reason, !reason.isEmpty {
                        Text(reason)
                            .font(.footnote)
                            .foregroundStyle(Color.white.opacity(0.6))
                            .lineLimit(2)
                    }
                }
            }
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
        .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
    }
}
