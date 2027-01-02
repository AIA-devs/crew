import Foundation

public struct CrewSnapshot: Hashable, Sendable {
    public var state: CrewState
    public var outbox: [OutboxItem]

    public init(state: CrewState = CrewState(), outbox: [OutboxItem] = []) {
        self.state = state
        self.outbox = outbox
    }
}

public enum CrewEvent: Sendable {
    case changed(CrewSnapshot)
    case frame(ServerFrame)
    case audio(CallAudioHeader, Data)
    case stopAudio(callId: String)
    case moved(callId: String)
    case server(URL)
}

public enum AckResult: Hashable, Sendable {
    case delivered
    case rejected(String)
    case notDelivered
    case timedOut
}

public enum SecretResult: Hashable, Sendable {
    case ok
    case rejected(String)
    case offline
    case dropped
    case timedOut

    public static let notSaved = "Not saved. Try again."

    public var isOK: Bool { self == .ok }

    public var error: String? {
        switch self {
        case .ok: return nil
        case .rejected(let text): return text
        case .offline: return "No connection to Crew. Try again when it is back."
        case .dropped: return "The connection dropped. Check the card or T3."
        case .timedOut: return "No answer from Crew. Check the card or T3."
        }
    }
}

private struct SubscriptionWaiter {
    let continuation: CheckedContinuation<SubscriptionResult, Never>
    let timer: Task<Void, Never>
}

private struct SecretWaiter {
    let continuation: CheckedContinuation<SecretResult, Never>
    let timer: Task<Void, Never>
}

private enum AgentLanding {
    case present
    case absent
}

private struct AgentWaiter {
    let continuation: CheckedContinuation<AgentResult, Never>
    let timer: Task<Void, Never>
    let agentId: String?
    let landing: AgentLanding
}

private struct AgentLandingWait {
    let agentId: String
    let landing: AgentLanding
    let continuation: CheckedContinuation<AgentResult, Never>
    let timer: Task<Void, Never>
}

private struct AckWaiter {
    let clientId: String
    let continuation: CheckedContinuation<AckResult, Never>
    let timer: Task<Void, Never>
}

private struct WriteWaiter {
    let continuation: CheckedContinuation<Bool, Never>
    let timer: Task<Void, Never>
}

private enum Outgoing: Sendable {
    case message(TransportMessage)
    case marker(Int)
}

public struct ConnectionSettings: Hashable, Sendable {
    public var retryBase: TimeInterval = 0.5
    public var retryCap: TimeInterval = 10
    public var tickInterval: TimeInterval = 1
    public var silenceLimit: TimeInterval = 60
    public var firstDataLimit: TimeInterval = 180
    public var aliveInterval: TimeInterval = 15
    public var stalledAfter: TimeInterval = 35
    public var ackTimeout: TimeInterval = 45
    public var connectTimeout: TimeInterval = 15
    public var subscriptionsTimeout: TimeInterval = 25
    public var secretTimeout: TimeInterval = 20
    public var agentTimeout: TimeInterval = 20
    public var createTimeout: TimeInterval = 90
    public var landingWait: TimeInterval = 5

    public init() {}
}

public actor CrewConnection {
    public typealias TransportFactory = @Sendable (URL) -> any WebSocketTransport

    public nonisolated let events: AsyncStream<CrewEvent>
    private let continuation: AsyncStream<CrewEvent>.Continuation
    private let factory: TransportFactory
    private let settings: ConnectionSettings
    private let now: @Sendable () -> Date

    public private(set) var url: URL
    public private(set) var state = CrewState()
    public private(set) var outbox = Outbox()
    private var parkedOutboxes: [URL: Outbox] = [:]
    private var liveness: Liveness
    private var backoff: Backoff
    private var transport: (any WebSocketTransport)?
    private var writer: AsyncStream<Outgoing>.Continuation?
    private var isOpen = false
    private var running = false
    public private(set) var isSuspended = false
    private var suspendEpoch = 0
    private var generation = 0
    private var loopTask: Task<Void, Never>?
    private var tickTask: Task<Void, Never>?
    private var waitTask: Task<Void, Never>?
    private var expectBinary: CallAudioHeader?
    private var registration: DeviceRegistration?
    private var presence: (visible: Bool, agentId: String?, why: String?)?
    private var apnsToken: String?
    private var voipToken: String?
    private var liveActivityToken: String?
    private var liveActivities: Bool?
    public private(set) var memoryWatch: String?
    public private(set) var treeWatch: Bool = false
    private var ackWaiters: [Int: AckWaiter] = [:]
    private var nextWaiter = 0
    private var writeWaiters: [Int: WriteWaiter] = [:]
    private var nextWriteWaiter = 0
    private var subscriptionWaiters: [String: SubscriptionWaiter] = [:]
    private var secretWaiters: [String: SecretWaiter] = [:]
    private var agentWaiters: [String: AgentWaiter] = [:]
    private var landings: [String: AgentLandingWait] = [:]
    private var snapshotOnSocket = false
    private var openedAt: Date?
    private var aliveAt: Date?
    private var heldTodos: [String] = []
    private var edits = OwnEdits()
    private var heldDiags: [ClientFrame] = []
    public static let heldDiagLimit = 20
    private var appDiags: AppDiagOutbox?

    public init(url: URL, settings: ConnectionSettings = ConnectionSettings(), pending: [PendingSend] = [], now: @escaping @Sendable () -> Date = { Date() }, factory: TransportFactory? = nil) {
        self.url = url
        self.settings = settings
        self.now = now
        let timeout = settings.connectTimeout
        self.factory = factory ?? { URLSessionWebSocketTransport(url: $0, openTimeout: timeout) }
        self.liveness = Liveness(silenceLimit: settings.silenceLimit)
        self.backoff = Backoff(base: settings.retryBase, cap: settings.retryCap)
        var outbox = Outbox()
        outbox.ackTimeout = settings.ackTimeout
        outbox.restore(pending)
        self.outbox = outbox
        let (stream, continuation) = AsyncStream.makeStream(of: CrewEvent.self, bufferingPolicy: .bufferingNewest(256))
        self.events = stream
        self.continuation = continuation
    }

    deinit {
        continuation.finish()
    }

    public var snapshot: CrewSnapshot {
        CrewSnapshot(state: edits.applied(to: state), outbox: outbox.items)
    }

    public func start() {
        guard !running else { return }
        running = true
        generation += 1
        let gen = generation
        if !isSuspended {
            loopTask = Task { await self.runLoop(gen) }
        }
        let interval = settings.tickInterval
        tickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
                guard let self else { return }
                await self.tick()
            }
        }
    }

    public func stop() {
        running = false
        generation += 1
        loopTask?.cancel()
        tickTask?.cancel()
        waitTask?.cancel()
        loopTask = nil
        tickTask = nil
        dropTransport()
        state.connection = .offline
        publish()
    }

    @discardableResult
    public func suspend(timeout: TimeInterval) async -> Bool {
        guard !Task.isCancelled else { return false }
        suspendEpoch += 1
        let epoch = suspendEpoch
        presence = (false, nil, nil)
        var written = false
        if rawSend(.presence(visible: false, agentId: nil)) {
            written = await flushWrites(timeout: timeout)
        }
        guard epoch == suspendEpoch, !Task.isCancelled else { return written }
        pause()
        return written
    }

    public func resume() {
        suspendEpoch += 1
        guard isSuspended else { return }
        isSuspended = false
        guard running else { return }
        backoff.reset()
        generation += 1
        let gen = generation
        loopTask = Task { await self.runLoop(gen) }
    }

    private func pause() {
        isSuspended = true
        generation += 1
        loopTask?.cancel()
        loopTask = nil
        waitTask?.cancel()
        dropTransport()
        if running { setConnection(.connecting) }
    }

    private func flushWrites(timeout: TimeInterval) async -> Bool {
        guard isOpen, let writer else { return false }
        nextWriteWaiter += 1
        let id = nextWriteWaiter
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            let timer = Task.detached { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await self?.finishWrite(id, written: false)
            }
            writeWaiters[id] = WriteWaiter(continuation: continuation, timer: timer)
            writer.yield(.marker(id))
        }
    }

    private func finishWrite(_ id: Int, written: Bool) {
        guard let waiter = writeWaiters.removeValue(forKey: id) else { return }
        waiter.timer.cancel()
        waiter.continuation.resume(returning: written)
    }

    func drainCallWrites() async {
        _ = await flushWrites(timeout: 3)
    }

    func sendFinalCallFrame(_ frame: ClientFrame) async -> Bool {
        guard rawSend(frame) else { return false }
        let current = transport
        if await flushWrites(timeout: 3) { return true }
        if transport === current { forceReconnect() }
        return false
    }

    public func setURL(_ url: URL, pending: [PendingSend]? = nil, forCall: Bool = false) {
        guard url != self.url else { return }
        if forCall || parkedOutboxes[url] != nil {
            for id in Array(ackWaiters.keys) { finishWaiter(id, with: .notDelivered) }
            if pending != nil { outbox.dropPendingTexts() } // CrewModel saves these per server.
            parkedOutboxes[self.url] = outbox.items.isEmpty ? nil : outbox
            outbox = parkedOutboxes.removeValue(forKey: url) ?? Outbox()
            outbox.ackTimeout = settings.ackTimeout
        }
        heldDiags.removeAll()
        presence?.agentId = nil
        memoryWatch = nil
        treeWatch = false
        self.url = url
        if let pending {
            outbox.dropPendingTexts()
            outbox.restore(pending)
        }
        let wasRunning = running
        stop()
        state = CrewState()
        edits = OwnEdits()
        continuation.yield(.server(url))
        if wasRunning { start() }
    }

    public func reconnectNow() {
        guard running, !isOpen else { return }
        backoff.reset()
        waitTask?.cancel()
    }

    public func forceReconnect() {
        guard running else { return }
        backoff.reset()
        dropTransport()
        waitTask?.cancel()
    }

    @discardableResult
    public func sendText(agentId: String, text: String, replyTo: Int? = nil, attachments: [Attachment] = [], clientId: String = ClientID.make()) -> String {
        let item = outbox.addText(agentId: agentId, text: text, replyTo: replyRef(agentId: agentId, id: replyTo), replyToId: replyTo, attachments: attachments, clientId: clientId, now: now())
        transmit([item.clientId])
        publish()
        return item.clientId
    }

    @discardableResult
    public func answer(agentId: String, questionId: String, value: String) -> String {
        let item = outbox.addAnswer(agentId: agentId, questionId: questionId, value: value, now: now())
        transmit([item.clientId])
        publish()
        return item.clientId
    }

    @discardableResult
    public func sendVoice(agentId: String, mime: String, data: Data, questionId: String? = nil, replyTo: Int? = nil, attachments: [Attachment] = []) -> String {
        let item = outbox.addVoice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyRef(agentId: agentId, id: replyTo), replyToId: replyTo, attachments: attachments, now: now())
        transmit([item.clientId])
        publish()
        return item.clientId
    }

    @discardableResult
    public func fixMemory(agentId: String, itemId: String, action: MemoryFixAction, text: String? = nil) -> String {
        let item = outbox.addMemoryFix(agentId: agentId, itemId: itemId, action: action, text: text, now: now())
        transmit([item.clientId])
        publish()
        return item.clientId
    }

    @discardableResult
    public func watchMemory(agentId: String?) -> Bool {
        if let previous = memoryWatch, previous != agentId {
            outbox.dropRejectedMemoryFixes(agentId: previous)
            publish()
        }
        memoryWatch = agentId
        return rawSend(.memoryGet(agentId: agentId))
    }

    @discardableResult
    public func watchTree(_ on: Bool) -> Bool {
        treeWatch = on
        return rawSend(.treeWatch(on: on))
    }

    @discardableResult
    public func refreshInbox() -> Bool {
        rawSend(.inboxRefresh)
    }

    @discardableResult
    public func refreshUsage() -> Bool {
        rawSend(.usageRefresh)
    }

    @discardableResult
    public func refreshMemory() -> Bool {
        guard let agentId = memoryWatch else { return false }
        return rawSend(.memoryGet(agentId: agentId))
    }

    private func replyRef(agentId: String, id: Int?) -> ReplyRef? {
        guard let id, let message = state.messages(for: agentId).first(where: { $0.id == id }) else { return nil }
        return ReplyRef.of(message)
    }

    public func restore(_ cached: CrewState) {
        guard !state.ready, cached.ready else { return }
        let connection = state.connection
        state = cached
        state.connection = connection
        publish()
    }

    public func retry(clientId: String) {
        guard let item = outbox.retry(clientId: clientId, now: now()) else { return }
        transmit([item.clientId])
        publish()
    }

    public func discard(clientId: String) {
        outbox.remove(clientId: clientId)
        publish()
    }

    public func markRead(agentId: String) {
        _ = rawSend(.read(agentId: agentId))
    }

    public func setVoice(agentId: String, voiceId: String) -> Bool {
        rawSend(.agentVoice(agentId: agentId, voiceId: voiceId))
    }

    public func setSpeechRate(_ rate: Double) -> Bool {
        rawSend(.settingsSpeechRate(rate: SpeechRate.clamp(rate)))
    }

    @discardableResult
    public func setProfile(agentId: String, alias: String?, persona: String?) -> Bool {
        rawSend(.agentProfile(agentId: agentId, alias: AgentProfileText.cleanAlias(alias), persona: AgentProfileText.clean(persona)))
    }

    @discardableResult
    public func removeAgendaItem(agentId: String, itemId: String) -> Bool {
        rawSend(.agendaDone(agentId: agentId, itemId: itemId))
    }

    @discardableResult
    public func cancelSchedule(agentId: String, itemId: String) -> Bool {
        rawSend(.scheduleCancel(agentId: agentId, itemId: itemId))
    }

    @discardableResult
    public func setPinned(agentId: String, pinned: Bool) -> Bool {
        guard rawSend(.agentPin(agentId: agentId, pinned: pinned)) else { return false }
        edits.pin(agentId, pinned, at: now())
        edits.confirm(state)
        publish()
        return true
    }

    @discardableResult
    public func setSleep(_ on: Bool) -> Bool {
        guard rawSend(.sleepSet(on: on)) else { return false }
        edits.sleep(on, at: now())
        edits.confirm(state)
        publish()
        return true
    }

    @discardableResult
    public func addTodo(title: String) -> Bool {
        let clean = TodoText.clean(title)
        guard TodoText.fits(clean) else { return false }
        let item = outbox.addTodo(title: clean, now: now())
        transmit([item.clientId])
        publish()
        return true
    }

    @discardableResult
    public func setTodo(id: String, done: Bool? = nil, title: String? = nil) -> Bool {
        let clean = title.map(TodoText.clean)
        if let clean, !TodoText.fits(clean) { return false }
        guard done != nil || clean != nil else { return false }
        return rawSend(.todoSet(id: id, done: done, title: clean))
    }

    @discardableResult
    public func removeTodo(id: String) -> Bool {
        rawSend(.todoRemove(id: id))
    }

    public func sendCallFrame(_ frame: ClientFrame, binary: Data? = nil) -> Bool {
        rawSend(frame, binary: binary)
    }

    public func register(_ device: DeviceRegistration) {
        var device = device
        if device.apnsToken == nil { device.apnsToken = apnsToken }
        if device.voipToken == nil { device.voipToken = voipToken }
        if device.liveActivityToken == nil { device.liveActivityToken = liveActivityToken }
        if device.liveActivities == nil { device.liveActivities = liveActivities }
        registration = device
        _ = rawSend(.deviceRegister(device))
    }

    public func setAPNsToken(_ token: String) {
        let token = token.lowercased()
        guard !token.isEmpty, token != apnsToken else { return }
        apnsToken = token
        guard var device = registration else { return }
        device.apnsToken = token
        registration = device
        _ = rawSend(.deviceRegister(device))
    }

    public func setVoIPToken(_ token: String) {
        let token = token.lowercased()
        guard !token.isEmpty, token != voipToken else { return }
        voipToken = token
        guard var device = registration else { return }
        device.voipToken = token
        registration = device
        _ = rawSend(.deviceRegister(device))
    }

    public func setLiveActivityToken(_ token: String) {
        let token = token.lowercased()
        guard !token.isEmpty, token != liveActivityToken else { return }
        liveActivityToken = token
        guard var device = registration else { return }
        device.liveActivityToken = token
        registration = device
        _ = rawSend(.deviceRegister(device))
    }

    public func setLiveActivities(_ enabled: Bool) {
        guard enabled != liveActivities else { return }
        liveActivities = enabled
        guard var device = registration else { return }
        device.liveActivities = enabled
        registration = device
        _ = rawSend(.deviceRegister(device))
    }

    public func diag(event: String, detail: String, agentId: String? = nil) {
        let frame: ClientFrame = .diag(agentId: agentId, event: event, detail: detail)
        guard !rawSend(frame) else { return }
        heldDiags.append(frame)
        if heldDiags.count > CrewConnection.heldDiagLimit { heldDiags.removeFirst(heldDiags.count - CrewConnection.heldDiagLimit) }
    }

    public func attachAppDiags(_ outbox: AppDiagOutbox) {
        appDiags = outbox
        flushAppDiags()
    }

    public func flushAppDiags() {
        guard let appDiags else { return }
        while let event = appDiags.first {
            guard rawSend(.appDiag(event)) else { return }
            appDiags.sent(event)
        }
    }

    public func waitForAck(clientId: String, timeout: TimeInterval) async -> AckResult {
        if let result = ackResult(clientId) { return result }
        nextWaiter += 1
        let id = nextWaiter
        return await withCheckedContinuation { (continuation: CheckedContinuation<AckResult, Never>) in
            let timer = Task.detached { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await self?.finishWaiter(id, with: .timedOut)
            }
            ackWaiters[id] = AckWaiter(clientId: clientId, continuation: continuation, timer: timer)
        }
    }

    private func ackResult(_ clientId: String) -> AckResult? {
        guard let item = outbox.item(clientId) else { return .delivered }
        if item.ackedAt != nil { return .delivered }
        if item.failed { return item.error.map { .rejected($0) } ?? .notDelivered }
        return nil
    }

    private func finishWaiter(_ id: Int, with result: AckResult) {
        guard let waiter = ackWaiters.removeValue(forKey: id) else { return }
        waiter.timer.cancel()
        waiter.continuation.resume(returning: result)
    }

    private func resolveAckWaiters() {
        guard !ackWaiters.isEmpty else { return }
        for (id, waiter) in ackWaiters {
            if let result = ackResult(waiter.clientId) { finishWaiter(id, with: result) }
        }
    }

    public func answerSecret(agentId: String, messageId: Int, save: Bool, secret: String = "") async -> SecretResult {
        guard isOpen, writer != nil else { return .offline }
        let nonce = ClientID.make()
        let timeout = settings.secretTimeout
        return await withCheckedContinuation { (continuation: CheckedContinuation<SecretResult, Never>) in
            let timer = Task.detached { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await self?.finishSecret(nonce, with: .timedOut)
            }
            secretWaiters[nonce] = SecretWaiter(continuation: continuation, timer: timer)
            let answer: SecretAnswer = save ? .save(SecretValue(secret)) : .decline
            if !rawSend(.secretAnswer(agentId: agentId, messageId: messageId, answer: answer, nonce: nonce)) {
                finishSecret(nonce, with: .offline)
            }
        }
    }

    private func finishSecret(_ nonce: String, with result: SecretResult) {
        guard let waiter = secretWaiters.removeValue(forKey: nonce) else { return }
        waiter.timer.cancel()
        waiter.continuation.resume(returning: result)
    }

    public func subscriptions(_ request: SubscriptionRequest, server: URL) async -> SubscriptionResult {
        guard url == server, state.isLive, isOpen, writer != nil else { return .offline }
        let nonce = ClientID.make()
        let timeout = settings.subscriptionsTimeout
        return await withCheckedContinuation { continuation in
            let timer = Task.detached { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await self?.finishSubscriptions(nonce, with: .timedOut)
            }
            subscriptionWaiters[nonce] = SubscriptionWaiter(continuation: continuation, timer: timer)
            if !rawSend(.subscriptions(nonce: nonce, request: request)) {
                finishSubscriptions(nonce, with: .offline)
            }
        }
    }

    private func finishSubscriptions(_ nonce: String, with result: SubscriptionResult) {
        guard let waiter = subscriptionWaiters.removeValue(forKey: nonce) else { return }
        waiter.timer.cancel()
        waiter.continuation.resume(returning: result)
    }

    public func createAgent(_ request: NewAgentRequest) async -> AgentResult {
        await agentRequest(timeout: settings.createTimeout, agentId: nil, landing: .present) { nonce in
            .agentCreate(nonce: nonce, name: request.name, look: request.look, area: request.area, persona: request.persona, threadUrl: request.threadUrl)
        }
    }

    public func setLook(agentId: String, look: Look) async -> AgentResult {
        await agentRequest(timeout: settings.agentTimeout, agentId: agentId, landing: .present) { nonce in
            .agentLook(nonce: nonce, agentId: agentId, look: look)
        }
    }

    public func archiveAgent(agentId: String) async -> AgentResult {
        await agentRequest(timeout: settings.agentTimeout, agentId: agentId, landing: .absent) { nonce in
            .agentArchive(nonce: nonce, agentId: agentId)
        }
    }

    public func restoreAgent(agentId: String) async -> AgentResult {
        await agentRequest(timeout: settings.agentTimeout, agentId: agentId, landing: .present) { nonce in
            .agentRestore(nonce: nonce, agentId: agentId)
        }
    }

    private func agentRequest(timeout: TimeInterval, agentId: String?, landing: AgentLanding, _ make: (String) -> ClientFrame) async -> AgentResult {
        guard isOpen, writer != nil else { return .offline }
        let nonce = ClientID.make()
        let frame = make(nonce)
        return await withCheckedContinuation { (continuation: CheckedContinuation<AgentResult, Never>) in
            let timer = Task.detached { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await self?.finishAgent(nonce, with: .timedOut)
            }
            agentWaiters[nonce] = AgentWaiter(continuation: continuation, timer: timer, agentId: agentId, landing: landing)
            if !rawSend(frame) {
                finishAgent(nonce, with: .offline)
            }
        }
    }

    private func finishAgent(_ nonce: String, with result: AgentResult) {
        guard let waiter = agentWaiters.removeValue(forKey: nonce) else { return }
        waiter.timer.cancel()
        waiter.continuation.resume(returning: result)
    }

    private func settleAgent(_ nonce: String, agentId: String?) {
        guard let waiter = agentWaiters.removeValue(forKey: nonce) else { return }
        waiter.timer.cancel()
        guard let id = agentId ?? waiter.agentId, !id.isEmpty else {
            waiter.continuation.resume(returning: .ok(agentId: ""))
            return
        }
        if landed(id, waiter.landing) {
            waiter.continuation.resume(returning: .ok(agentId: id))
            return
        }
        let wait = settings.landingWait
        let timer = Task.detached { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, wait) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await self?.finishLanding(nonce)
        }
        landings[nonce] = AgentLandingWait(agentId: id, landing: waiter.landing, continuation: waiter.continuation, timer: timer)
    }

    private func landed(_ agentId: String, _ landing: AgentLanding) -> Bool {
        (state.agent(agentId) != nil) == (landing == .present)
    }

    private func finishLanding(_ nonce: String) {
        guard let wait = landings.removeValue(forKey: nonce) else { return }
        wait.timer.cancel()
        wait.continuation.resume(returning: .ok(agentId: wait.agentId))
    }

    private func checkLandings() {
        for (nonce, wait) in landings where landed(wait.agentId, wait.landing) {
            finishLanding(nonce)
        }
    }

    public func setPresence(visible: Bool, agentId: String?, why: String? = nil) {
        presence = (visible, agentId, why)
        _ = rawSend(.presence(visible: visible, agentId: agentId, why: why))
    }

    public func receive(_ message: TransportMessage) {
        liveness.received(now: now())
        switch message {
        case .text(let text):
            guard let (frame, at) = ServerFrame.timed(Data(text.utf8)) else { return }
            handle(frame, at: at)
        case .data(let data):
            let header = expectBinary
            expectBinary = nil
            if let header { continuation.yield(.audio(header, data)) }
        }
    }

    private func runLoop(_ gen: Int) async {
        while running && gen == generation && !Task.isCancelled {
            if !isOpen {
                setConnection(backoff.attempt >= 2 ? .offline : .connecting)
            }
            let transport = factory(address)
            self.transport = transport
            do {
                try await transport.connect()
            } catch {
                transport.close()
                if self.transport === transport { self.transport = nil }
                guard gen == generation else { return }
                await waitBeforeRetry()
                continue
            }
            guard gen == generation, running, self.transport === transport else {
                transport.close()
                return
            }
            opened(transport)
            while gen == generation, self.transport === transport {
                do {
                    let message = try await transport.receive()
                    guard gen == generation, self.transport === transport else { break }
                    receive(message)
                } catch {
                    break
                }
            }
            if self.transport === transport {
                dropTransport()
            }
            guard gen == generation, running else { return }
            await waitBeforeRetry()
        }
    }

    private var address: URL {
        guard state.ready, let at = state.syncedAt, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "since", value: at)]
        return parts.url ?? url
    }

    private func waitBeforeRetry() async {
        let delay = backoff.next()
        if backoff.attempt > 2 { setConnection(.offline) } else { setConnection(.connecting) }
        let task = Task<Void, Never> {
            try? await Task.sleep(nanoseconds: UInt64(max(0, delay) * 1_000_000_000))
        }
        waitTask = task
        await task.value
        waitTask = nil
    }

    private func opened(_ transport: any WebSocketTransport) {
        let (stream, writer) = AsyncStream.makeStream(of: Outgoing.self, bufferingPolicy: .unbounded)
        self.writer = writer
        Task { [weak self] in
            var failed = false
            for await item in stream {
                switch item {
                case .message(let message):
                    guard !failed else { continue }
                    do {
                        try await transport.send(message)
                    } catch {
                        failed = true
                        transport.close()
                    }
                case .marker(let id):
                    await self?.finishWrite(id, written: !failed)
                }
            }
        }
        isOpen = true
        expectBinary = nil
        snapshotOnSocket = false
        backoff.reset()
        openedAt = now()
        aliveAt = nil
        liveness.silenceLimit = settings.firstDataLimit
        liveness.opened(now: now())
        state.connection = .open
        if let registration { _ = rawSend(.deviceRegister(registration)) }
        if let presence { _ = rawSend(.presence(visible: presence.visible, agentId: presence.agentId, why: presence.why)) }
        if let memoryWatch { _ = rawSend(.memoryGet(agentId: memoryWatch)) }
        if treeWatch { _ = rawSend(.treeWatch(on: true)) }
        let diags = heldDiags
        heldDiags = []
        for frame in diags { _ = rawSend(frame) }
        flushAppDiags()
        let resend = outbox.prepareResend(now: now())
        heldTodos = resend.filter { $0.kind == .todo && $0.sentAt != nil }.map(\.clientId)
        transmit(resend.map(\.clientId).filter { !heldTodos.contains($0) })
        publish()
    }

    private func dropTransport() {
        writer?.finish()
        writer = nil
        transport?.close()
        transport = nil
        isOpen = false
        expectBinary = nil
        liveness.closed()
        for id in Array(writeWaiters.keys) {
            finishWrite(id, written: false)
        }
        for nonce in Array(subscriptionWaiters.keys) {
            finishSubscriptions(nonce, with: .dropped)
        }
        for nonce in Array(secretWaiters.keys) {
            finishSecret(nonce, with: .dropped)
        }
        for nonce in Array(agentWaiters.keys) {
            finishAgent(nonce, with: .dropped)
        }
        for nonce in Array(landings.keys) {
            finishLanding(nonce)
        }
    }

    private func rawSend(_ frame: ClientFrame, binary: Data? = nil) -> Bool {
        guard isOpen, let writer else { return false }
        writer.yield(.message(.text(frame.encoded())))
        if let binary { writer.yield(.message(.data(binary))) }
        return true
    }

    private func transmit(_ clientIds: [String]) {
        guard isOpen else { return }
        var sent: [String] = []
        for clientId in clientIds {
            guard let item = outbox.item(clientId) else { continue }
            if !rawSend(item.frame, binary: item.binary) { break }
            sent.append(clientId)
        }
        if !sent.isEmpty { outbox.markSent(sent, now: now()) }
    }

    func tick() {
        let current = now()
        if isOpen && liveness.isDead(now: current) {
            forceReconnect()
        }
        sayAlive(current)
        let before = (outbox, edits, state.stalled)
        noteStall(current)
        outbox.tick(now: current, live: state.isLive)
        if state.isLive { edits.expire(now: current) }
        if (outbox, edits, state.stalled) != before { publish() }
    }

    private func sayAlive(_ current: Date) {
        guard isOpen, !state.isLive, let openedAt else { return }
        let last = [openedAt, aliveAt, liveness.lastReceived].compactMap { $0 }.max() ?? openedAt
        guard current.timeIntervalSince(last) >= settings.aliveInterval else { return }
        aliveAt = current
        _ = rawSend(.alive)
    }

    private func noteStall(_ current: Date) {
        let stalled: Bool = isOpen && state.fresh && liveness.isSilent(for: settings.stalledAfter, now: current)
        guard stalled != state.stalled else { return }
        state.stalled = stalled
        if !stalled { restartTimers(current) }
    }

    private func restartTimers(_ current: Date) {
        outbox.restartTimers(now: current)
        edits.restart(at: current)
    }

    private func dataArrived(_ frame: ServerFrame, at: String?) {
        guard case .snapshot(_, let lists, _, _, _, _, _, _, let todos) = frame else { return }
        let refresh: Bool = snapshotOnSocket
        let wasLive: Bool = state.isLive
        snapshotOnSocket = true
        liveness.silenceLimit = settings.silenceLimit
        state.apply(frame, refresh: refresh)
        state.syncedAt = at
        outbox.settle(with: lists.values.flatMap { $0 }.filter { $0.clientId != nil || $0.kind == .question })
        outbox.settleTodos(todos ?? [])
        let held = heldTodos
        heldTodos = []
        transmit(held)
        if !wasLive { restartTimers(now()) }
    }

    private func handle(_ received: ServerFrame, at: String?) {
        var frame = received
        var wrong: [String] = []
        if case .resume(let changes, let sums) = received {
            (frame, wrong) = state.caughtUp(changes, sums: sums)
        }
        switch frame {
        case .ping:
            if state.fresh, let at { state.syncedAt = at }
            _ = rawSend(.pong)
            return
        case .callAudio(let header):
            expectBinary = header
            return
        case .callPresentation, .callDemo:
            continuation.yield(.frame(frame))
            return
        case .callStopAudio(let callId):
            continuation.yield(.stopAudio(callId: callId))
            return
        case .callMoved(let callId):
            continuation.yield(.moved(callId: callId))
            return
        case .ack(let clientId, _, let error):
            let item = outbox.item(clientId)
            let answered = item.flatMap { item in item.questionId.map { state.isAnswered(agentId: item.agentId, questionId: $0) } } ?? false
            outbox.ack(clientId: clientId, error: error, answered: answered, now: now())
            continuation.yield(.frame(frame))
            publish()
            return
        case .subscriptionsResult(let nonce, let result):
            finishSubscriptions(nonce, with: result)
            return
        case .secretResult(let nonce, _, let ok, let error):
            finishSecret(nonce, with: ok ? .ok : .rejected(error ?? SecretResult.notSaved))
            return
        case .agentResult(let nonce, let ok, let agentId, let error):
            if ok {
                settleAgent(nonce, agentId: agentId)
            } else {
                finishAgent(nonce, with: .rejected(error ?? AgentResult.refused))
            }
            return
        case .unknown:
            return
        default:
            break
        }
        switch frame {
        case .snapshot:
            dataArrived(frame, at: at)
            if !wrong.isEmpty {
                state.awaitFullHistory()
                liveness.silenceLimit = settings.firstDataLimit
                _ = rawSend(.snapshotGet(why: "history differs: " + wrong.joined(separator: ", ")))
            }
        case .memory(_, let view):
            state.apply(frame)
            if let view { outbox.settleMemory(view) }
        case .message(let message):
            state.apply(frame)
            outbox.settle(with: [message])
        case .todos(let todos):
            state.apply(frame)
            outbox.settleTodos(todos)
        default:
            state.apply(frame)
        }
        edits.confirm(state)
        continuation.yield(.frame(frame))
        publish()
        checkLandings()
    }

    private func setConnection(_ status: ConnectionStatus) {
        guard state.connection != status else { return }
        state.connection = status
        publish()
    }

    private func publish() {
        continuation.yield(.changed(snapshot))
        resolveAckWaiters()
    }
}
