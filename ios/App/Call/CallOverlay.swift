import CrewKit
import SwiftUI

enum CallSince {
    static func of(_ session: CallSession, state: CrewState) -> Date? {
        guard let callId = session.callId else { return nil }
        if let call = state.calls[callId], call.direction == .incoming, let started = CrewDate.parse(call.startedAt) {
            return started
        }
        return session.since
    }
}

enum CallAction {
    @MainActor
    static func perform(model: CrewModel, agentId: String) {
        let calls = model.calls
        let session = calls.session
        let live = calls.liveCall(agentId: agentId)
        if let session, session.agentId == agentId {
            calls.maximize()
        } else if let live, live.status == .ringing, live.direction == .outgoing {
            calls.accept(live)
        } else if let live, live.status == .active {
            calls.rejoin(live)
        } else {
            calls.start(agentId: agentId)
        }
    }
}

struct CallOverlay: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        ZStack {
            if let session = calls.session, !calls.minimized {
                CallScreen(session: session)
                    .transition(.opacity.combined(with: .scale(scale: 0.97)))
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
                    ToastLabel(text: toast.text)
                        .padding(.bottom, 96)
                        .onTapGesture { calls.dismissToast() }
                }
                .transition(.opacity.combined(with: .offset(y: 10)))
                .zIndex(4)
                .id(toast.id)
            }
        }
        .animation(.spring(response: 0.42, dampingFraction: 0.9), value: calls.session?.agentId)
        .animation(.spring(response: 0.3, dampingFraction: 0.9), value: calls.minimized)
        .animation(.easeOut(duration: 0.26), value: calls.incoming?.id)
        .animation(.spring(response: 0.38, dampingFraction: 0.75), value: calls.toast)
    }
}

struct CallBar: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        if let session = calls.session, calls.minimized {
            HStack(spacing: 8) {
                Circle()
                    .fill(Palette.work)
                    .frame(width: 8, height: 8)
                Text("Call with \(model.agentName(session.agentId))")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.work)
                    .lineLimit(1)
                CallTimer(since: CallSince.of(session, state: model.state))
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
                Spacer(minLength: 4)
                Button {
                    calls.toggleMute()
                } label: {
                    Image(systemName: session.muted ? "mic.slash" : "mic")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(session.muted ? Palette.surface : Palette.text)
                        .frame(width: 32, height: 32)
                        .background(session.muted ? Palette.text : Palette.surface, in: Circle())
                        .overlay(Circle().strokeBorder(Palette.separator, lineWidth: 1))
                }
                .buttonStyle(PressScale(scale: 0.92))
                .disabled(session.mic == .error)
                .accessibilityLabel(session.muted ? "Unmute microphone" : "Mute microphone")
                Button {
                    calls.end()
                } label: {
                    Image(systemName: "phone.down.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 32, height: 32)
                        .background(Palette.callEnd, in: Circle())
                }
                .buttonStyle(PressScale(scale: 0.92))
                .accessibilityLabel("End call")
                Button {
                    calls.maximize()
                } label: {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Palette.text2)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(PressScale(scale: 0.92))
                .accessibilityLabel("Open call screen")
            }
            .padding(.leading, 16)
            .padding(.trailing, 10)
            .frame(height: 48)
            .frame(maxWidth: .infinity)
            .background(Palette.workSoft)
            .hairline(.bottom, color: Palette.separator)
            .contentShape(Rectangle())
            .onTapGesture {
                calls.maximize()
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Call with \(model.agentName(session.agentId))")
            .transition(.move(edge: .top).combined(with: .opacity))
        }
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
            CallAction.perform(model: model, agentId: agentId)
        } label: {
            Image(systemName: icon(session: session, live: live))
                .font(.system(size: 20, weight: .regular))
                .foregroundStyle(Palette.accent)
                .frame(width: 40, height: 40)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressScale(scale: 0.94))
        .disabled(session != nil && session?.agentId != agentId)
        .opacity(session != nil && session?.agentId != agentId ? 0.4 : 1)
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
