#if targetEnvironment(macCatalyst)
import SwiftUI
import CrewKit

enum MacChrome {
    static let headerHeight: CGFloat = 62
    static let stripHeight: CGFloat = 46
    static let avatar: CGFloat = 40
    static let icon: CGFloat = 36
    static let searchHeight: CGFloat = 36
    static let page: CGFloat = MacWidth.page
}

struct MacIconButtonStyle: ButtonStyle {
    var on: Bool = false
    var size: CGFloat = MacChrome.icon

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(width: size, height: size)
            .background(fill(configuration.isPressed), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            .hoverEffect(.highlight)
    }

    private func fill(_ pressed: Bool) -> Color {
        if pressed { return Palette.pressed }
        return on ? Palette.accentSoft : Color.clear
    }
}

struct MacChatHeader: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router: MacRouter?

    var body: some View {
        let agentName: String = model.agentName(agentId)
        let open: Bool = router?.showInfo ?? false
        HStack(spacing: 12) {
            Button {
                router?.toggleInfo()
            } label: {
                MacHeaderTitle(agentId: agentId)
            }
            .buttonStyle(DimOnPress())
            .hoverEffect(.highlight)
            .onHover { (inside: Bool) in
                if inside {
                    router?.preparePage(agentId)
                }
            }
            .accessibilityLabel(Text("\(agentName): details and sub-agents"))
            Spacer(minLength: 12)
            HStack(spacing: 6) {
                CallButton(agentId: agentId)
                    .hoverEffect(.highlight)
                Button {
                    router?.toggleInfo()
                } label: {
                    Image(systemName: "sidebar.right")
                        .font(.system(size: 19, weight: .regular))
                        .foregroundStyle(open ? Palette.accentText : Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle(on: open))
                .onHover { (inside: Bool) in
                    if inside {
                        router?.preparePage(agentId)
                    }
                }
                .accessibilityLabel(open ? "Hide the agent page" : "Show the agent page")
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, 14)
        .frame(height: MacChrome.headerHeight)
        .frame(maxWidth: .infinity)
        .barBackground()
        .hairline(.bottom)
    }
}

struct MacHeaderTitle: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        let agent: AgentView? = model.state.agent(agentId)
        HStack(spacing: 11) {
            AgentAvatar(agentId: agentId, name: model.agentName(agentId), size: MacChrome.avatar, dot: agent.map { model.state.dot(for: $0) }, ring: Palette.canvas)
            VStack(alignment: .leading, spacing: 1) {
                Text(model.agentName(agentId))
                    .font(.crew(.cardTitle))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                status
            }
        }
        .padding(.vertical, 4)
        .padding(.trailing, 8)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var status: some View {
        if !model.state.isLive {
            ConnIndicator(status: model.state.link)
        } else if let line = model.state.statusLine(agentId: agentId) {
            StatusLabel(line: HeaderTitle.withEllipsis(line), style: .tinted, role: .subheadline)
        }
    }
}

struct MacCallStrip: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        if let session = calls.session, calls.minimized {
            MacCallStripRow(session: session, phase: calls.stagePhase ?? .connecting)
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}

struct MacCallStripRow: View {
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
            if let raised = meeting?.others.first, raised.tile.hand {
                MeetingHand(bird: raised)
                    .accessibilityLabel("\(raised.identity), \(raised.handLabel)")
            }
            Button {
                model.calls.toggleMute()
            } label: {
                Image(systemName: session.muted ? "mic.slash.fill" : "mic.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(session.muted ? CallStyle.onIcon : Palette.text)
                    .frame(width: 32, height: 32)
                    .background(session.muted ? CallStyle.onFill : Palette.surface, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .hoverEffect(.highlight)
            .disabled(session.mic == .error)
            .accessibilityLabel(session.muted ? "Unmute" : "Mute")
            Button {
                model.calls.end()
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.white)
                    .frame(width: 32, height: 32)
                    .background(CallStyle.end, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .hoverEffect(.highlight)
            .accessibilityLabel("End call")
            Button {
                model.calls.maximize()
            } label: {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Palette.text2)
            }
            .buttonStyle(MacIconButtonStyle())
            .accessibilityLabel("Open the call screen")
        }
        .padding(.leading, 20)
        .padding(.trailing, 12)
        .frame(height: MacChrome.stripHeight)
        .frame(maxWidth: .infinity)
        .background(Palette.workSoft, ignoresSafeAreaEdges: [])
        .hairline(.bottom)
        .accessibilityElement(children: .contain)
    }

    private func summary(name: String) -> some View {
        HStack(spacing: 8) {
            CallPhaseDot(phase: phase)
            CallTransferWatch(transfer: session.transfer) { (shown: CallTransfer?) in
                ZStack(alignment: .leading) {
                    if let shown {
                        CallJoinedText(transfer: shown, style: .bar, font: .crew(.subheadline))
                            .transition(.opacity)
                    } else {
                        Text("Call with \(name)")
                            .font(.crew(.subheadline).weight(.semibold))
                            .foregroundStyle(Palette.workText)
                            .lineLimit(1)
                            .transition(.opacity)
                    }
                }
                .animation(.smooth(duration: 0.26), value: shown)
            }
            CallTimer(since: since)
                .font(.crew(.subheadline))
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
                .layoutPriority(1)
            Text(phase.label)
                .font(.crew(.subheadline))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
            Spacer(minLength: 8)
        }
        .contentShape(Rectangle())
    }

    private var since: Date? {
        CallClock.since(session, calls: model.calls.line.state.calls)
    }

    private func accessibility(name: String) -> String {
        let activity: AgentActivity? = model.speakerActivity(session)
        return "Call with \(name). \(phase.accessibility(agentName: name, activity: activity))"
    }
}

struct MacSidebarHeader: View {
    let summary: String
    let sleep: String?
    @Binding var query: String
    let wake: () -> Void
    let openSettings: () -> Void
    let newAgent: () -> Void
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router: MacRouter?
    @FocusState private var searching: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 8) {
                ChatListHeader(summary: summary, sleep: sleep, usage: model.state.isLive, wake: wake)
                if model.serverURL != nil && !model.state.isLive {
                    ConnIndicator(status: model.state.link, hint: true)
                        .padding(.top, 10)
                }
            }
            MeetingsEntry()
            EnvironmentSwitch()
            HStack(spacing: 4) {
                MacSearchField(query: $query, focused: $searching)
                    .padding(.trailing, 4)
                Button {
                    router?.openWorkspace()
                } label: {
                    Image(systemName: "folder")
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle())
                .disabled(model.serverURL == nil)
                .accessibilityLabel("Workspace files")
                Button {
                    router?.perform(.select(.flock))
                } label: {
                    Image(systemName: "bird")
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(router?.selection == .flock ? Palette.accentText : Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle(on: router?.selection == .flock))
                .disabled(model.serverURL == nil)
                .accessibilityLabel("Flock")
                .accessibilityIdentifier("flock.open")
                sleepButton
                Button {
                    openSettings()
                } label: {
                    Image(systemName: "gearshape")
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle())
                .accessibilityLabel("Settings")
                if model.state.newAgent != nil {
                    Button {
                        newAgent()
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 19, weight: .regular))
                            .foregroundStyle(Palette.text2)
                    }
                    .buttonStyle(MacIconButtonStyle())
                    .disabled(model.serverURL == nil)
                    .accessibilityLabel("New agent")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 12)
        .background(Palette.canvas.ignoresSafeArea(edges: .top))
        .onChange(of: router?.request) { _, request in
            if request?.action == .searchChats {
                searching = true
            }
        }
    }

    private var sleepButton: some View {
        let asleep: Bool = model.state.isAsleep
        return Button {
            model.setSleep(!asleep)
        } label: {
            Image(systemName: asleep ? "moon.fill" : "moon")
                .font(.system(size: 18, weight: .regular))
                .foregroundStyle(asleep ? Palette.accentText : Palette.text2)
        }
        .buttonStyle(MacIconButtonStyle(on: asleep))
        .disabled(model.serverURL == nil || model.state.connection != .open)
        .accessibilityLabel("Sleep mode")
        .accessibilityValue(asleep ? "On" : "Off")
        .accessibilityHint(asleep ? "Turns sleep mode off" : "Turns sleep mode on")
    }
}

struct MacSearchField: View {
    @Binding var query: String
    let focused: FocusState<Bool>.Binding

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            TextField("Search", text: $query)
                .textFieldStyle(.plain)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .focused(focused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .onKeyPress(.escape) {
                    query = ""
                    focused.wrappedValue = false
                    return .handled
                }
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundStyle(Palette.text3)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: MacChrome.searchHeight)
        .frame(maxWidth: .infinity)
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .onTapGesture {
            focused.wrappedValue = true
        }
    }
}
#endif
