import Foundation
import Observation

@MainActor
@Observable
public final class MeetingLine {
    private var active: MeetingTransport
    private var retiring: [MeetingTransport] = []
    private let factory: CrewConnection.TransportFactory?
    public var connection: CrewConnection { active.connection }
    public private(set) var socket: URL
    public private(set) var state = CrewState()
    public private(set) var servers: [EnvironmentChoice]
    public private(set) var history: MeetingHistory
    public private(set) var preparing = false
    public var home: String? { Environments.current(servers, socket: socket)?.name }

    @ObservationIgnored public var machine = CallMachine()
    @ObservationIgnored public var onEffects: (([CallEffect]) -> Void)?
    @ObservationIgnored public var onPresentation: ((ServerFrame) -> Void)?
    @ObservationIgnored public var userSpeaking: (() -> Bool)?
    @ObservationIgnored public var onHistory: ((MeetingHistory) -> Void)?
    @ObservationIgnored public var onSnapshot: (() -> Void)?
    @ObservationIgnored private var browseSocket: URL
    @ObservationIgnored private var browseServers: [EnvironmentChoice]
    @ObservationIgnored private var transferHome: URL?
    @ObservationIgnored private var recorded: (room: String, revision: Int)?
    @ObservationIgnored private var resolvedRings = Set<String>()
    @ObservationIgnored private var plan: MeetingPlan?
    @ObservationIgnored private var releaseTask: Task<Void, Never>?
    @ObservationIgnored private var timeout: Task<Void, Never>?

    public init(socket: URL, servers: [EnvironmentChoice], history: MeetingHistory = MeetingHistory(),
                factory: CrewConnection.TransportFactory? = nil) {
        self.factory = factory
        active = MeetingTransport(socket: socket, factory: factory)
        self.socket = socket
        self.servers = servers
        self.history = history
        browseSocket = socket
        browseServers = servers
        machine.socket = socket
        machine.servers = servers
        active.onEvent = { [weak self] in self?.receive($0) }
    }

    deinit {
        timeout?.cancel()
        releaseTask?.cancel()
    }

    public func browse(_ url: URL, servers: [EnvironmentChoice]) {
        browseSocket = url
        browseServers = servers
        followWhenIdle()
    }

    private func followWhenIdle() {
        guard !preparing, machine.session == nil, transferHome == nil,
              !machine.ringing.contains(where: { !resolvedRings.contains($0.id) }) else { return }
        if socket != browseSocket, let wait = machine.abandonedUntil?.timeIntervalSinceNow, wait > 0 {
            if releaseTask == nil {
                releaseTask = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(wait))
                    guard let self, !Task.isCancelled else { return }
                    self.releaseTask = nil
                    self.submit([])
                }
            }
            return
        }
        guard machine.canChangeHost else { return }
        releaseTask?.cancel()
        releaseTask = nil
        if servers != browseServers {
            servers = browseServers
            machine.servers = servers
        }
        if socket != browseSocket { move(to: browseSocket) }
    }

    private func move(to url: URL) {
        guard url != socket else { return }
        _ = machine.connection(.connecting)
        if machine.session == nil {
            active.awaitAbandonedStarts(machine.abandonedStarts)
            let client = machine.client
            machine = CallMachine()
            machine.client = client
            machine.servers = servers
        }
        socket = url
        recorded = nil
        state = CrewState()
        resolvedRings.removeAll()
        retire(active)
        active = MeetingTransport(socket: url, factory: factory)
        active.onEvent = { [weak self] in self?.receive($0) }
        _ = machine.serverChanged(url, now: Date())
        active.start()
    }

    private func retire(_ host: MeetingTransport) {
        retiring.append(host)
        host.onDrained = { [weak self, weak host] in
            self?.retiring.removeAll { $0 === host }
        }
        host.retire()
    }

    private var transports: [MeetingTransport] { [active] + retiring }

    public var hasPendingDeclines: Bool {
        machine.hasPendingDeclines || transports.contains { host in
            host.controls.contains { if case .callDecline = $0 { return true }; return false }
        }
    }

    public func suspend() async {
        for host in transports { _ = await host.connection.suspend(timeout: 3) }
    }

    public func resume() async {
        for host in transports { await host.connection.resume() }
    }

    public func outbox(on url: URL?) -> [OutboxItem] {
        transports.filter { $0.socket == url }.flatMap(\.outbox)
    }

    private func owner(_ clientId: String, on url: URL?) -> MeetingTransport? {
        transports.first { $0.socket == url && $0.outbox.contains(where: { $0.clientId == clientId }) }
    }

    public func retry(clientId: String, on url: URL?) -> Bool {
        guard let host = owner(clientId, on: url) else { return false }
        host.retry(clientId)
        return true
    }

    public func discard(clientId: String, on url: URL?) -> Bool {
        guard let host = owner(clientId, on: url) else { return false }
        host.discard(clientId)
        return true
    }

    public func sendText(agentId: String, text: String) {
        active.text(agentId: agentId, text: text)
    }

    public func sendVoice(agentId: String, mime: String, data: Data, questionId: String? = nil, replyTo: Int? = nil) {
        active.voice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyTo)
    }

    public func send(_ frame: ClientFrame, binary: Data? = nil) {
        switch frame {
        case .callEnd(let id), .callDecline(let id), .callAccept(let id):
            resolvedRings.insert(id)
        default: break
        }
        active.send(frame, binary: binary)
    }

    public func diag(event: String, detail: String, agentId: String?, on origin: URL) {
        guard socket == origin else { return }
        send(.diag(agentId: agentId, event: event, detail: detail))
    }

    public func isRinging(_ call: CallView, on origin: URL) -> Bool {
        guard socket == origin, !resolvedRings.contains(call.id), let current = machine.calls[call.id] else { return false }
        return current.status == .ringing && current.direction == .outgoing && current.agentId == call.agentId
    }

    private func known(_ origin: URL) -> Bool {
        origin == socket || origin == browseSocket || (servers + browseServers).contains { $0.socket == origin }
    }

    @discardableResult
    public func answer(callId: String, agentId: String, on origin: URL) -> Bool {
        guard known(origin), !callId.isEmpty, !machine.departing, machine.session?.moving != true else { return false }
        if origin == socket, let call = machine.calls[callId] {
            guard call.status == .ringing, call.direction == .outgoing,
                  agentId.isEmpty || call.agentId == agentId else { return false }
        }
        timeout?.cancel()
        preparing = false
        plan = nil
        var local: [CallEffect] = []
        let now = Date()
        if origin != socket {
            local = route(machine.hangUp(now: now))
            if origin == browseSocket { servers = browseServers }
            move(to: origin)
        }
        submit(local + machine.answer(callId: callId, agentId: agentId, now: now))
        return machine.session?.callId == callId
    }

    public func decline(callId: String, on origin: URL) {
        guard known(origin), !callId.isEmpty else { return }
        if origin == socket {
            submit(machine.decline(callId: callId))
        } else {
            let host = MeetingTransport(socket: origin, factory: factory)
            host.send(.callDecline(callId: callId))
            host.start()
            retire(host)
        }
    }

    @discardableResult
    public func startMeeting(_ selection: MeetingPlan) -> Bool {
        guard !preparing, machine.canChangeHost, machine.ringing.isEmpty else { return false }
        preparing = true
        plan = selection
        servers = selection.servers
        machine.servers = selection.servers
        move(to: selection.socket)
        timeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.cancelMeeting()
            self.submit([.toast("Couldn’t reach the meeting server.")])
        }
        dialWhenReady()
        return true
    }

    public func endAndAnswer(_ call: CallView) {
        let now = Date()
        let end = machine.hangUp(now: now)
        submit(end + machine.accept(call, now: now))
    }

    public func cancelMeeting() {
        timeout?.cancel()
        plan = nil
        preparing = false
        followWhenIdle()
    }

    private func dialWhenReady() {
        guard let plan, socket == plan.socket, state.isLive else { return }
        timeout?.cancel()
        self.plan = nil
        preparing = false
        guard machine.session == nil, machine.liveCall(agentId: plan.agentId) == nil,
              state.agent(plan.agentId) != nil else {
            submit([.toast("This bird is unavailable. Edit the meeting and try again.")])
            return
        }
        submit(machine.start(agentId: plan.agentId, participants: plan.participants, now: Date()))
    }

    private func remember(_ session: CallSession?) {
        guard let session, let id = session.callId, let floor = machine.calls[id]?.floor,
              recorded?.room != id || recorded?.revision != floor.revision else { return }
        recorded = (id, floor.revision)
        if history.record(floor, anchor: session.agentId, socket: socket, server: home ?? "This server", date: session.since) {
            onHistory?(history)
        }
    }

    public func submit(_ effects: [CallEffect]) {
        let local = route(effects)
        followWhenIdle()
        onEffects?(local)
    }

    private func route(_ effects: [CallEffect]) -> [CallEffect] {
        for frame in machine.takePendingControls() { send(frame) }
        var local: [CallEffect] = []
        for effect in effects {
            switch effect {
            case .send(let frame, let binary):
                if case .callAccept = frame { remember(machine.session) }
                send(frame, binary: binary)
            case .sendVoice(let id, let mime, let data):
                sendVoice(agentId: id, mime: mime, data: data)
            case .switchServer(let target):
                transferHome = socket
                move(to: target.socket)
            case .returnHome:
                if let transferHome { move(to: transferHome) }
                transferHome = nil
            case .arrived:
                transferHome = nil
            default:
                local.append(effect)
            }
        }
        return local
    }

    private func receive(_ event: CrewEvent) {
        switch event {
        case .changed(let snapshot):
            let changed = state.connection != snapshot.state.connection
            state = snapshot.state
            if changed { submit(machine.connection(state.connection)) }
            dialWhenReady()
            onSnapshot?()
        case .frame(let frame):
            switch frame {
            case .callPresentation, .callDemo:
                onPresentation?(frame)
            case .banner(.error, let text) where machine.session != nil:
                submit([.toast(text)])
            case .snapshot, .call, .message, .agent, .callPhase, .ack:
                let session = machine.session
                let effects = machine.receive(frame, now: Date())
                remember(machine.session ?? session)
                submit(effects)
            default: break
            }
        case .audio(let header, let data):
            submit(machine.audio(header, data, userSpeaking: userSpeaking?() ?? false))
        case .stopAudio(let callId):
            submit(machine.stopAudio(callId: callId))
        case .moved(let callId):
            submit(machine.moved(callId: callId))
        case .server: break
        }
    }
}
