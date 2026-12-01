import CrewKit
import SwiftUI

struct CallOverlay: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        ZStack {
            if let session = calls.session, !calls.minimized {
                CallScreen(session: session)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(2)
            } else if let call = calls.incoming {
                IncomingCallView(call: call)
                    .id(call.id)
                    .transition(.opacity)
                    .zIndex(3)
            }
            if let toast = calls.toast {
                VStack {
                    Spacer()
                    Text(toast.text)
                        .font(.subheadline)
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(Color.black.opacity(0.82), in: Capsule())
                        .padding(.horizontal, 24)
                        .padding(.bottom, 120)
                        .onTapGesture { calls.dismissToast() }
                }
                .transition(.opacity)
                .zIndex(4)
                .id(toast.id)
            }
        }
        .animation(.spring(response: 0.38, dampingFraction: 0.9), value: calls.session?.agentId)
        .animation(.spring(response: 0.38, dampingFraction: 0.9), value: calls.minimized)
        .animation(.easeOut(duration: 0.2), value: calls.incoming?.id)
        .animation(.easeOut(duration: 0.2), value: calls.toast)
    }
}

struct CallBar: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        if let session = calls.session, calls.minimized {
            let phase = calls.stagePhase ?? .connecting
            HStack(spacing: 10) {
                Circle()
                    .fill(Color.white)
                    .frame(width: 7, height: 7)
                Text("Call with \(model.agentName(session.agentId))")
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                CallTimer(since: since(session))
                    .font(.subheadline.monospacedDigit())
                Text(phase.label)
                    .font(.footnote)
                    .opacity(0.85)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button {
                    calls.toggleMute()
                } label: {
                    Image(systemName: session.muted ? "mic.slash.fill" : "mic.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 30, height: 30)
                        .background(Color.white.opacity(session.muted ? 0.9 : 0.2), in: Circle())
                        .foregroundStyle(session.muted ? CallStyle.green : Color.white)
                }
                .buttonStyle(.plain)
                .disabled(session.mic == .error)
                .accessibilityLabel(session.muted ? "Unmute microphone" : "Mute microphone")
                Button {
                    calls.end()
                } label: {
                    Image(systemName: "phone.down.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 30, height: 30)
                        .background(CallStyle.red, in: Circle())
                        .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("End call")
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(CallStyle.green.ignoresSafeArea(edges: .top))
            .contentShape(Rectangle())
            .onTapGesture {
                calls.maximize()
            }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("Opens the call screen")
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    private func since(_ session: CallSession) -> Date? {
        guard let callId = session.callId else { return nil }
        if let call = model.state.calls[callId], call.direction == .incoming, let started = CrewDate.parse(call.startedAt) {
            return started
        }
        return session.since
    }
}

struct CallButton: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        let session = calls.session
        let live = calls.liveCall(agentId: agentId)
        Button {
            if let session, session.agentId == agentId {
                calls.maximize()
            } else if let live, live.status == .ringing, live.direction == .outgoing {
                calls.accept(live)
            } else if let live, live.status == .active {
                calls.rejoin(live)
            } else {
                calls.start(agentId: agentId)
            }
        } label: {
            Image(systemName: icon(session: session, live: live))
                .font(.system(size: 17, weight: .regular))
        }
        .disabled(session != nil && session?.agentId != agentId)
        .accessibilityLabel(label(session: session, live: live))
    }

    private func icon(session: CallSession?, live: CallView?) -> String {
        if session?.agentId == agentId || live != nil { return "phone.fill" }
        return "phone"
    }

    private func label(session: CallSession?, live: CallView?) -> String {
        if session?.agentId == agentId { return "Open the call" }
        if let live, live.status == .ringing, live.direction == .outgoing { return "Answer the call" }
        if live?.status == .active { return "Join the call" }
        return "Call \(model.agentName(agentId))"
    }
}
