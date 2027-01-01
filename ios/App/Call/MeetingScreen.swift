import CrewKit
import SwiftUI
import UIKit

struct MeetingScreen: View {
    let session: CallSession
    let call: CallView
    let layout: MeetingLayout
    @Binding var hidden: String?
    @Environment(CrewModel.self) private var model
    @AppStorage("crew.meeting.captions") private var captions = true
    @State private var people = false
    @State private var expanded = false

    private var calls: CallController { model.calls }
    private var phase: CallStagePhase { calls.stagePhase ?? .connecting }
    private var lines: [CallCaption] {
        MeetingLayout.captions(call.transcript, unspoken: session.unspoken, anchorName: model.callAgentName(session.agentId), floor: call.floor)
    }

    var body: some View {
        let share = model.presentation(for: session.callId, agentId: session.agentId)
        let visible = hidden == share?.id ? nil : share
        GeometryReader { proxy in
            let geometry = MeetingGeometry(width: Double(proxy.size.width), height: Double(proxy.size.height), expanded: expanded && visible != nil)
            let stack = geometry.verticalControls ? AnyLayout(HStackLayout(spacing: 6)) : AnyLayout(VStackLayout(spacing: 0))
            stack {
                VStack(spacing: 0) {
                    header(share, showing: visible != nil, compact: geometry.compact || expanded)
                    stage(geometry, share: visible)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .overlay { notices }
                    if captions && !lines.isEmpty {
                        MeetingCaptions(lines: lines, singleLine: geometry.verticalControls)
                            .frame(height: CGFloat(geometry.captionHeight))
                            .clipped()
                            .padding(.top, 4)
                    }
                }
                MeetingControls(geometry: geometry, session: session, layout: layout, captions: $captions, people: $people)
            }
            .padding(.horizontal, expanded ? 0 : CGFloat(geometry.gutter))
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(MeetingStyle.ground.ignoresSafeArea())
        .foregroundStyle(Color.white)
        .environment(\.colorScheme, .dark)
        .ignoresSafeArea(.keyboard)
        .onAppear {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .onChange(of: share?.id) { _, id in
            if id == nil { expanded = false }
        }
        .onChange(of: layout.active.id) { _, _ in people = false }
        .accessibilityElement(children: .contain)
        #if !targetEnvironment(macCatalyst)
        .accessibilityAddTraits(.isModal)
        #endif
        .accessibilityAction(.escape) {
            if people { people = false }
            else if expanded { expanded = false }
            else { calls.minimize() }
        }
    }

    private func header(_ share: LivePresentation?, showing: Bool, compact: Bool) -> some View {
        HStack(spacing: 4) {
            MeetingButton(icon: "chevron.down", label: "Minimise call", fill: .clear) {
                calls.minimize()
            }
            HStack(spacing: 6) {
                Circle()
                    .fill(calls.connection == .open ? RoomStyle.live : Palette.wait)
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                CallTimer(since: CallClock.since(session, calls: model.calls.line.state.calls))
                    .font(.subheadline.monospacedDigit())
                    .fixedSize()
            }
            .padding(.trailing, 6)
            Group {
                if let pending = layout.pending {
                    Text("Calling \(pending)…")
                } else if showing || people {
                    VStack(alignment: .leading, spacing: 1) {
                        Label(layout.active.identity, systemImage: "waveform")
                        if let share, showing && compact {
                            attribution(share).font(.caption)
                        }
                    }
                } else {
                    Text("Crew · \(layout.birds.count)")
                }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(showing ? MeetingStyle.blue : MeetingStyle.secondary)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            if let share {
                if showing && compact { expandButton }
                if !expanded {
                    MeetingButton(icon: showing ? "eye.slash" : "eye", label: showing ? "Hide presentation" : "Show presentation", fill: .clear) {
                        hidden = showing ? share.id : nil
                        people = false
                    }
                }
            }
            #if targetEnvironment(macCatalyst)
            MacCallPageButton()
            #else
            MeetingButton(icon: calls.speaker ? "speaker.wave.2.fill" : "speaker.fill", label: "Speaker",
                          selected: calls.speaker, fill: .clear, ink: calls.speaker ? MeetingStyle.blue : .white) {
                CallHaptics.toggle()
                calls.toggleSpeaker()
            }
            #endif
        }
        .frame(height: 48)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func stage(_ geometry: MeetingGeometry, share: LivePresentation?) -> some View {
        let stack = geometry.sideRail ? AnyLayout(HStackLayout(spacing: 8)) : AnyLayout(VStackLayout(spacing: 8))
        let birds = share == nil ? layout.others : layout.birds
        let alone = people && !geometry.sideRail
        return stack {
            if !alone {
                if let share {
                    presentation(share, compact: geometry.compact || expanded)
                } else {
                    MeetingBirdTile(bird: layout.active, phase: phase, large: true)
                }
            }
            if people {
                MeetingPeople(layout: layout, groups: layout.directory(model.roomInput(session, now: Date())),
                              close: { people = false }, press: choose)
                    .frame(width: geometry.directoryWidth.map { CGFloat($0) })
            } else if !birds.isEmpty && !(expanded && share != nil) {
                MeetingRail(birds: birds, activeID: layout.active.id, phase: phase, geometry: geometry,
                            previous: share?.frozen == true ? share?.presenter : nil, press: choose)
            }
        }
    }

    private func choose(_ tile: RoomTile) {
        guard tile.press && !layout.locked else { return }
        CallHaptics.toggle()
        calls.press(tile)
        people = false
    }

    private var expandButton: some View {
        MeetingButton(icon: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                      label: expanded ? "Exit full screen" : "Full screen", fill: .clear) {
            expanded.toggle()
            people = false
        }
        .fixedSize()
        .layoutPriority(2)
    }

    private func attribution(_ share: LivePresentation) -> some View {
        let name = MeetingLayout.label(share.presenter, fallback: share.presenter.name)
        return Label(name, systemImage: share.kind == .demo ? "display" : "pencil.tip")
            .foregroundStyle(MeetingStyle.secondary)
            .lineLimit(1)
            .layoutPriority(1)
            .accessibilityLabel(share.frozen ? "Presented by \(name)" : "\(name) is presenting")
    }

    private func presentation(_ share: LivePresentation, compact: Bool) -> some View {
        VStack(spacing: 0) {
            if !compact {
                HStack(spacing: 8) {
                    attribution(share).font(.subheadline.weight(.semibold))
                    if !share.title.isEmpty {
                        Text(share.title).font(.footnote).foregroundStyle(MeetingStyle.secondary).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    expandButton
                }
                .padding(.leading, 14)
                .padding(.trailing, 4)
            }
            PresentationPane(presentation: share)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(MeetingStyle.tile)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    @ViewBuilder
    private var notices: some View {
        if calls.otherRing != nil || session.micProblem != nil || calls.connection != .open {
            ViewThatFits(in: .vertical) {
                noticesContent.fixedSize(horizontal: false, vertical: true)
                ScrollView { noticesContent }
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, 6)
        }
    }

    private var noticesContent: some View {
        VStack(spacing: 8) {
            if let other = calls.otherRing {
                CallOtherRingCard(call: other, name: model.callAgentName(other.agentId), origin: calls.line.socket)
            }
            if let problem = session.micProblem {
                CallProblemCard(problem: problem, agentName: layout.active.name, chatName: model.callAgentName(session.agentId))
            }
            if calls.connection != .open {
                CallOfflineNotice(queued: session.queued)
            }
        }
        .background(MeetingStyle.ground.opacity(0.94), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}
