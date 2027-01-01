import CrewKit
import SwiftUI
import UIKit

struct CallScreen: View {
    let session: CallSession
    @Environment(CrewModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var captionHeight: CGFloat = 124
    @ScaledMetric(relativeTo: .body) private var compactCaptionHeight: CGFloat = 76
    @State private var size: CGSize = .zero

    private var calls: CallController { model.calls }

    private var call: CallView? {
        session.callId.flatMap { model.calls.line.state.calls[$0] }
    }

    private var phase: CallStagePhase {
        calls.stagePhase ?? .connecting
    }

    private var activity: AgentActivity? {
        model.calls.line.state.agent(session.agentId)?.activity
    }

    private var arrangement: RoomArrangement {
        RoomArrangement.of(width: Double(size.width))
    }

    private var inRoom: Bool { session.room != nil || session.transfer != nil }
    private var name: String { model.callName(session) }
    private var since: Date? { CallClock.since(session, calls: model.calls.line.state.calls) }
    private var compact: Bool { inRoom && size.height < 900 }

    var body: some View {
        ZStack {
            CallStageBackground()
            VStack(spacing: 0) {
                if inRoom {
                    let layout = model.roomLayout(session, now: Date())
                    CallStageTop(layout: layout, since: since, online: calls.connection == .open)
                    ZStack {
                        large(layout.large)
                    }
                    .frame(maxHeight: arrangement == .columns ? 300 : 280)
                    .animation(reduceMotion ? .easeInOut(duration: 0.2) : .easeInOut(duration: RoomStyle.motion), value: layout.large.agentId)
                    CallPhasePill(phase: phase, agentName: layout.large.name, activity: activity, level: level)
                        .padding(.horizontal, 24)
                        .padding(.top, 9)
                    CallJoinedLine(transfer: session.transfer)
                        .padding(.horizontal, 20)
                        .padding(.top, 7)
                    groups
                        .padding(.top, 12)
                    Spacer(minLength: 6)
                } else {
                    topBar
                    header
                    CallFigureView(agentId: session.agentId, name: name, phase: phase, look: model.calls.line.state.agent(session.agentId)?.look, levels: levels)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .padding(.vertical, 6)
                        .accessibilityHidden(true)
                    CallPhasePill(phase: phase, agentName: name, activity: activity, level: level)
                        .padding(.horizontal, 24)
                }
                notices
                middle
                    .padding(.horizontal, 28)
                    .padding(.top, inRoom ? 10 : 18)
                controls
                    .padding(.top, compact ? 12 : 20)
                    .padding(.bottom, 16)
            }
        }
        .onGeometryChange(for: CGSize.self) { (proxy: GeometryProxy) in
            proxy.size
        } action: { (next: CGSize) in
            size = next
        }
        .environment(\.colorScheme, .dark)
        .ignoresSafeArea(.keyboard)
        .onAppear {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .accessibilityElement(children: .contain)
        #if !targetEnvironment(macCatalyst)
        .accessibilityAddTraits(.isModal)
        #endif
        .accessibilityAction(.escape) {
            calls.minimize()
        }
    }

    private var topBar: some View {
        HStack {
            CallGlassIconButton(systemImage: "chevron.down", label: "Minimise call") {
                calls.minimize()
            }
            Spacer()
            #if targetEnvironment(macCatalyst)
            MacCallPageButton()
            #endif
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
    }

    private var header: some View {
        VStack(spacing: 2) {
            Text(name)
                .textRole(.largeTitle)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            CallTimer(since: since)
                .font(.body)
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
        }
        .padding(.horizontal, 24)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func large(_ large: RoomLarge) -> some View {
        VStack(spacing: 0) {
            CallFigureView(agentId: large.agentId, name: large.name, phase: phase, look: large.look, levels: levels)
                .frame(maxWidth: .infinity, minHeight: 96, maxHeight: .infinity)
                .accessibilityHidden(true)
            CallLargeInfo(large: large)
                .padding(.horizontal, 24)
        }
        .id(large.agentId)
        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.asymmetric(insertion: .scale(scale: 0.88).combined(with: .opacity), removal: .scale(scale: 0.5, anchor: .bottomLeading).combined(with: .opacity)))
    }

    private var groups: some View {
        TimelineView(.periodic(from: .now, by: 1)) { (context: TimelineViewDefaultContext) in
            RoomGroupsView(layout: model.roomLayout(session, now: context.date), arrangement: arrangement, width: size.width) { (tile: RoomTile) in
                CallHaptics.toggle()
                calls.press(tile)
            }
        }
        .frame(maxHeight: arrangement == .columns ? max(132, min(260, size.height * 0.3)) : nil)
    }

    @ViewBuilder
    private var notices: some View {
        let other: CallView? = calls.otherRing
        let offline: Bool = calls.connection != .open && !session.moving
        if other != nil || offline {
            VStack(spacing: 10) {
                if let other {
                    CallOtherRingCard(call: other, name: model.callAgentName(other.agentId), origin: calls.line.socket)
                }
                if offline {
                    CallOfflineNotice(queued: session.queued)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, inRoom ? 8 : 14)
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    @ViewBuilder
    private var middle: some View {
        if let problem = session.micProblem {
            CallProblemCard(problem: problem, agentName: name)
                .transition(.scale(scale: 0.96).combined(with: .opacity))
        } else {
            CallCaptionsView(captions: captions, status: status)
                .frame(maxWidth: 720)
                .frame(maxWidth: .infinity)
                .frame(height: compact ? compactCaptionHeight : captionHeight, alignment: inRoom ? .bottom : .top)
        }
    }

    private var captions: CallCaptions {
        CallCaptions(transcript: call?.transcript ?? [], unspoken: session.unspoken, agentName: name, linked: session.callId != nil)
    }

    private var status: String? {
        guard phase != .muted else { return nil }
        let text: String = CallStagePhase.subtitle(session)
        return text.isEmpty ? nil : text
    }

    private var controls: some View {
        HStack(alignment: .top, spacing: 0) {
            #if !targetEnvironment(macCatalyst)
            CallRoundButton(systemImage: calls.speaker ? "speaker.wave.2.fill" : "speaker.wave.2", label: "Speaker", on: calls.speaker) {
                CallHaptics.toggle()
                calls.toggleSpeaker()
            }
            Spacer(minLength: 4)
            #endif
            CallRoundButton(systemImage: "mic.slash", label: "Mute", on: session.muted, disabled: session.mic == .error) {
                CallHaptics.toggle()
                calls.toggleMute()
            }
            Spacer(minLength: 4)
            CallRoundButton(systemImage: "text.bubble", label: "Message", hint: "Opens the chat, the call goes on") {
                calls.typeInChat()
            }
            Spacer(minLength: 4)
            CallSolidButton(systemImage: "phone.down.fill", label: session.callId == nil && !session.moving ? "Cancel" : "End", fill: CallStyle.end, spoken: "End call") {
                calls.end()
            }
        }
        .frame(maxWidth: 400)
        .padding(.horizontal, 12)
        .animation(.easeOut(duration: 0.16), value: session.muted)
        .animation(.easeOut(duration: 0.16), value: calls.speaker)
    }

    private var level: () -> Double {
        let calls = self.calls
        let source: CallLevelSource = phase.levelSource
        return {
            switch source {
            case .playback: return calls.playbackLevel
            case .microphone: return calls.micLevel
            case .silent: return 0
            }
        }
    }

    private var levels: () -> (mic: Double, playback: Double) {
        let calls = self.calls
        let source: CallLevelSource = phase.levelSource
        return {
            switch source {
            case .playback: return (mic: 0, playback: calls.playbackLevel)
            case .microphone: return (mic: calls.micLevel, playback: 0)
            case .silent: return (mic: 0, playback: 0)
            }
        }
    }
}

struct CallCaptionsView: View {
    let captions: CallCaptions
    var status: String? = nil

    var body: some View {
        VStack(spacing: 0) {
            if let latest = captions.latest {
                ViewThatFits(in: .vertical) {
                    full(latest)
                    line(latest, prominent: true)
                }
            } else if let hint = status ?? captions.hint {
                Text(hint)
                    .font(.subheadline)
                    .foregroundStyle(Palette.text2)
                    .multilineTextAlignment(.center)
            }
        }
        .animation(.smooth(duration: 0.26), value: captions)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(captions.latest == nil ? (status ?? captions.hint ?? "") : captions.accessibility)
        .accessibilityAddTraits(.updatesFrequently)
    }

    private func full(_ latest: CallCaption) -> some View {
        VStack(spacing: 10) {
            if let previous = captions.previous {
                line(previous, prominent: false)
            }
            line(latest, prominent: true)
        }
    }

    private func line(_ caption: CallCaption, prominent: Bool) -> some View {
        VStack(spacing: 3) {
            Text(caption.who)
                .font(prominent ? Font.caption.weight(.bold) : Font.caption2.weight(.bold))
                .tracking(0.7)
                .textCase(.uppercase)
                .foregroundStyle(Palette.text2)
            Text(caption.text)
                .font(prominent ? Font.body : Font.footnote)
                .foregroundStyle(prominent ? Palette.text : Palette.text2)
                .opacity(caption.heard ? 1 : 0.7)
                .multilineTextAlignment(.center)
                .lineLimit(prominent ? 3 : 2)
                .truncationMode(caption.mine ? .head : .tail)
        }
        .frame(maxWidth: .infinity)
        .id("\(caption.who)|\(caption.text)")
        .transition(.opacity.combined(with: .offset(y: 6)))
    }
}

struct CallProblemCard: View {
    let problem: MicProblem
    let agentName: String
    var chatName: String? = nil
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: problem == .interrupted ? "speaker.slash.fill" : "mic.slash.fill")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Palette.urgentText)
                .frame(width: 44, height: 44)
                .background(Palette.urgentSoft, in: Circle())
                .padding(.bottom, 4)
                .accessibilityHidden(true)
            Text(problem.title)
                .font(.headline)
                .foregroundStyle(Palette.text)
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(problem.body(agentName: agentName))
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            actions
                .padding(.top, 10)
        }
        .padding(.horizontal, 18)
        .padding(.top, 18)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity)
        .background(CallStyle.card, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Palette.separator, lineWidth: 0.5))
        .shadow(color: Palette.glassShadow, radius: 14, x: 0, y: 8)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var actions: some View {
        let calls = model.calls
        if problem.opensSettings {
            HStack(spacing: 10) {
                Button("Try again") {
                    calls.retryMic()
                }
                .buttonStyle(CallCardButtonStyle(prominent: false))
                Button("Open Settings") {
                    MicPermission.openSettings()
                }
                .buttonStyle(CallCardButtonStyle(prominent: true))
            }
        } else {
            HStack(spacing: 10) {
                Button(chatName.map { "Chat with \($0)" } ?? "Type in chat") {
                    calls.typeInChat()
                }
                .buttonStyle(CallCardButtonStyle(prominent: false))
                Button {
                    calls.retryMic()
                } label: {
                    Label("Try again", systemImage: "arrow.clockwise")
                }
                .buttonStyle(CallCardButtonStyle(prominent: true))
            }
        }
    }
}

struct CallOfflineNotice: View {
    let queued: Int

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "wifi.slash")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.waitText)
                .accessibilityHidden(true)
            Text(queued > 0 ? "Connection lost, reconnecting. What you say will be sent when it’s back (phrases: \(queued))." : "Connection lost, reconnecting.")
                .font(.footnote)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.waitSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct CallOtherRingCard: View {
    let call: CallView
    let name: String
    let origin: URL
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                CallAvatar(agentId: call.agentId, name: name, look: model.calls.line.state.agent(call.agentId)?.look, size: AvatarSize.header)
                VStack(alignment: .leading, spacing: 1) {
                    Text("\(name) is calling")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.text)
                    Text(CallReason.of(call))
                        .font(.footnote)
                        .foregroundStyle(Palette.text2)
                        .lineLimit(2)
                }
            }
            .accessibilityElement(children: .combine)
            HStack(spacing: 10) {
                Button("Decline") {
                    CallHaptics.end()
                    model.calls.decline(call, on: origin)
                }
                .buttonStyle(CallCardButtonStyle(prominent: false))
                Button("End and answer") {
                    CallHaptics.accept()
                    model.calls.endAndAnswer(call, on: origin)
                }
                .buttonStyle(CallCardButtonStyle(prominent: true))
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CallStyle.card, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.tile, style: .continuous).strokeBorder(Palette.separator, lineWidth: 0.5))
        .shadow(color: Palette.glassShadow, radius: 12, x: 0, y: 6)
        .accessibilityElement(children: .contain)
    }
}
