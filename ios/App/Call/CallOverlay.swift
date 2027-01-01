import Accessibility
import CrewKit
import SwiftUI

enum CallAction {
    @MainActor
    static func perform(model: CrewModel, agentId: String) {
        let calls = model.calls
        let session = calls.session
        let live = calls.liveCall(agentId: agentId)
        if let session, session.agentId == agentId {
            calls.maximize()
        } else if let live, live.status == .ringing, live.direction == .outgoing {
            CallHaptics.accept()
            calls.accept(live)
        } else if let live, live.status == .active {
            calls.rejoin(live)
        } else {
            calls.start(agentId: agentId)
        }
    }
}

private struct CallHapticState: Equatable {
    var active: Bool
    var linked: Bool
}

extension CallController {
    var coversScreen: Bool {
        (session != nil && !minimized) || incoming != nil
    }
}

struct CallOverlay: View {
    @Environment(CrewModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    @State private var hiddenPresentation: String?

    var body: some View {
        let calls = model.calls
        let meeting = calls.session.flatMap { model.meetingLayout($0) }
        ZStack {
            if let session = calls.session, !calls.minimized {
                Group {
                    if let meeting, let id = session.callId, let call = model.state.calls[id] {
                        MeetingScreen(session: session, call: call, layout: meeting, hidden: $hiddenPresentation)
                    } else {
                        CallScreen(session: session)
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .zIndex(2)
            } else if let call = calls.incoming {
                IncomingCallView(call: call)
                    .id(call.id)
                    .transition(.opacity)
                    .zIndex(3)
            }
            if let toast = calls.toast {
                let onStage: Bool = calls.session != nil && !calls.minimized
                VStack {
                    if !onStage { Spacer() }
                    CallToastLabel(text: toast.text)
                        .environment(\.colorScheme, calls.coversScreen ? .dark : scheme)
                        .frame(maxWidth: onStage ? 360 : nil)
                        .padding(.top, onStage ? 4 : 0)
                        .padding(.bottom, onStage ? 0 : 120)
                        .onTapGesture { calls.dismissToast() }
                    if onStage { Spacer() }
                }
                .transition(.opacity.combined(with: .offset(y: onStage ? -10 : 10)))
                .zIndex(4)
                .id(toast.id)
            }
        }
        .animation(.spring(response: 0.42, dampingFraction: 0.9), value: calls.session?.agentId)
        .animation(.spring(response: 0.36, dampingFraction: 0.9), value: calls.minimized)
        .animation(.easeOut(duration: 0.26), value: calls.incoming?.id)
        .animation(.spring(response: 0.38, dampingFraction: 0.75), value: calls.toast)
        .onChange(of: calls.presentations.main?.id, initial: true) { _, id in
            if hiddenPresentation != id { hiddenPresentation = nil }
        }
        .onChange(of: meeting?.active.id) { old, _ in
            if old != nil, let meeting {
                AccessibilityNotification.Announcement("Now with \(meeting.active.identity)").post()
            }
        }
        .onChange(of: hapticState) { old, new in
            if old.active && !new.active {
                hiddenPresentation = nil
                CallHaptics.end()
            } else if old.active && !old.linked && new.active && new.linked {
                CallHaptics.connect()
            }
        }
    }

    private var hapticState: CallHapticState {
        let session = model.calls.session
        return CallHapticState(active: session != nil, linked: session?.callId != nil)
    }
}

struct CallToastLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(Palette.text)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassSurface(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.horizontal, 16)
            .accessibilityAddTraits(.isStaticText)
    }
}

struct CallBar: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        if let session = calls.session, calls.minimized {
            CallMiniPill(session: session, phase: calls.stagePhase ?? .connecting)
                .frame(maxWidth: 440)
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity)
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}

struct CallMiniPill: View {
    let session: CallSession
    let phase: CallStagePhase
    @Environment(CrewModel.self) private var model

    var body: some View {
        let meeting = model.meetingLayout(session)
        let name = meeting?.active.identity ?? model.callName(session)
        HStack(spacing: 8) {
            Button {
                model.calls.maximize()
            } label: {
                summary(name: name)
            }
            .buttonStyle(DimOnPress())
            .accessibilityLabel(accessibility(name: name))
            .accessibilityHint("Opens the call screen")
            if let meeting {
                if let raised = meeting.others.first, raised.tile.hand {
                    MeetingHand(bird: raised)
                        .accessibilityLabel("\(raised.identity), \(raised.handLabel)")
                }
                MeetingButton(icon: session.muted ? "mic.slash.fill" : "mic.fill",
                              label: session.muted ? "Unmute microphone" : "Mute microphone",
                              selected: session.muted, disabled: session.mic == .error) {
                    model.calls.toggleMute()
                }
            }
            Button {
                model.calls.end()
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.white)
                    .frame(width: 44, height: 44)
                    .background(CallStyle.end, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .accessibilityLabel("End call")
        }
        .padding(.leading, 16)
        .padding(.trailing, 5)
        .padding(.vertical, 4)
        .frame(minHeight: Metrics.glassButton)
        .glassSurface(Capsule(), interactive: true)
        .accessibilityElement(children: .contain)
    }

    private func summary(name: String) -> some View {
        HStack(spacing: 8) {
            CallPhaseDot(phase: phase)
            CallTransferWatch(transfer: session.transfer) { (shown: CallTransfer?) in
                ZStack(alignment: .leading) {
                    if let shown {
                        CallJoinedText(transfer: shown, style: .bar, font: .subheadline)
                            .transition(.opacity)
                    } else {
                        Text(name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Palette.text)
                            .lineLimit(1)
                            .transition(.opacity)
                    }
                }
                .animation(.smooth(duration: 0.26), value: shown)
            }
            CallTimer(since: since)
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 4)
        }
        .contentShape(Rectangle())
    }

    private var since: Date? {
        CallClock.since(session, calls: model.state.calls)
    }

    private func accessibility(name: String) -> String {
        let activity: AgentActivity? = model.speakerActivity(session)
        return "Call with \(name). \(phase.accessibility(agentName: name, activity: activity))"
    }
}

struct CallPhaseDot: View {
    let phase: CallStagePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let color: Color = CallStyle.color(phase.tone)
        let live: Bool = phase.levelSource != .silent || phase == .thinking
        TimelineView(.animation(minimumInterval: 1.0 / 20, paused: reduceMotion || !live)) { context in
            let pulse: Double = live && !reduceMotion ? (sin(context.date.timeIntervalSinceReferenceDate * Double.pi / 0.8) + 1) / 2 : 0
            ZStack {
                Circle()
                    .fill(color.opacity(0.25))
                    .frame(width: 16, height: 16)
                    .scaleEffect(CGFloat(0.6 + 0.4 * pulse))
                    .opacity(live ? 1 : 0)
                Circle()
                    .fill(color)
                    .frame(width: 8, height: 8)
            }
            .frame(width: 16, height: 16)
        }
        .animation(.easeInOut(duration: 0.3), value: phase)
        .accessibilityHidden(true)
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
                .foregroundStyle(Palette.tint)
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
