import Foundation

public struct CallMachine: Sendable {
    struct Phrase: Hashable, Sendable {
        var wav: Data
        var stream: String?
        var sound: PhraseSound?
        var floorVersion: Int?
    }

    public static let maxQueued = 6
    public static let streamChunkSamples = 1600
    public static let connectTimeout: TimeInterval = 15
    public static let reconnectGrace: TimeInterval = 15
    public static let abandonWindow: TimeInterval = 30
    public static let answerTimeout: TimeInterval = 30
    public static let moveTimeout: TimeInterval = 10
    public static let departureWait: TimeInterval = 3
    public static let joiningMax: TimeInterval = 10

    public internal(set) var session: CallSession?
    public private(set) var connected: Bool = false
    public internal(set) var calls: [String: CallView] = [:]
    public private(set) var phases: [String: CallPhase] = [:]
    public private(set) var micToken: Int = 0
    public private(set) var pendingDeclines: Set<String> = []
    public var client: String = "ios"
    public var servers: [EnvironmentChoice] = []
    public var socket: URL?
    public internal(set) var press: RoomPress?

    var startClientId: String?
    private var pendingGroupStart: ClientFrame?
    private var answering: String?
    private var answerDeadline: Date?
    private var connectDeadline: Date?
    private var ringbackDeadline: Date?
    private var abandoned: (agentId: String?, at: Date)?
    private(set) var abandonedStarts: [String: Date] = [:]
    private var pendingEnds: Set<String> = []
    private var endsSent: Set<String> = []
    private var greetingOpen: Bool = false
    private var greetingPlayed: Bool = false
    private var bargedIn: Bool = false
    private var reconnectedAt: Date?
    var dropped: Bool = false
    var awaitingSnapshot: Bool = true
    private var seenLines: Int = 0
    private var spokenAudio: Int = 0
    var buffered: [Phrase] = []
    var overflowed = false
    private var stream: String?
    private var speechFloor: Int?
    var meetingVersion: Int?
    var speakers: [Int: RoomSeat] = [:]
    private var streamSamples: [Float] = []
    private var cues = ThinkingCues()
    private var cuePhase: CallPhase?
    var names: [String: String] = [:]
    var move: CallMove?
    var departure: CallDeparture?
    var lostSwitch: (callId: String, text: String)?
    private var resync: Bool = false
    var effects: [CallEffect] = []

    public init() {}

    public var phase: CallPhase? {
        session?.callId.flatMap { phases[$0] }
    }

    public var ringing: [CallView] {
        calls.values.filter { $0.status == .ringing && $0.direction == .outgoing }.sorted { $0.startedAt < $1.startedAt }
    }

    var abandonedUntil: Date? {
        abandonedStarts.isEmpty ? nil : abandoned?.at.addingTimeInterval(Self.abandonWindow)
    }

    var canChangeHost: Bool {
        session == nil && !departing && pendingEnds.isEmpty && pendingDeclines.isEmpty &&
            (abandonedUntil?.timeIntervalSinceNow ?? 0) <= 0
    }

    public var hasPendingDeclines: Bool { !pendingDeclines.isEmpty }

    mutating func takePendingControls() -> [ClientFrame] {
        let frames = pendingEnds.sorted().map { ClientFrame.callEnd(callId: $0) }
            + pendingDeclines.sorted().map { ClientFrame.callDecline(callId: $0) }
        pendingEnds.removeAll()
        pendingDeclines.removeAll()
        return frames
    }

    public func liveCall(agentId: String) -> CallView? {
        calls.values.first { $0.agentId == agentId && ($0.status == .active || $0.status == .ringing) }
    }

    public mutating func start(agentId: String, participants: [SwitchTarget] = [], clientId: String = ClientID.make(), now: Date) -> [CallEffect] {
        run {
            guard $0.session == nil else { return }
            guard $0.connected else {
                $0.effects.append(.toast("No connection to the server, the call didn’t start"))
                return
            }
            let start = ClientFrame.callStart(agentId: agentId, clientId: clientId, participants: participants)
            if !participants.isEmpty {
                $0.pendingGroupStart = start
                $0.abandoned = nil
            }
            $0.send(start)
            $0.effects.append(.startRingback)
            $0.startClientId = clientId
            $0.begin(agentId: agentId, callId: nil, now: now)
            $0.session?.ringing = true
            $0.ringbackDeadline = now.addingTimeInterval(Ringback.maxSeconds)
            $0.connectDeadline = now.addingTimeInterval(CallMachine.connectTimeout)
        }
    }

    public mutating func accept(_ call: CallView, now: Date) -> [CallEffect] {
        run {
            guard $0.session == nil else { return }
            guard $0.connected else {
                $0.effects.append(.toast("No connection to the server"))
                return
            }
            $0.send(.callAccept(callId: call.id))
            $0.begin(agentId: call.agentId, callId: call.id, now: now)
        }
    }

    public mutating func answer(callId: String, agentId: String, now: Date) -> [CallEffect] {
        run {
            if let session = $0.session {
                if session.callId == callId { return }
                $0.effects.append(contentsOf: $0.hangUp(now: now))
            }
            $0.pendingDeclines.remove(callId)
            if let call = $0.calls[callId], $0.connected, !$0.awaitingSnapshot {
                guard call.status == .ringing else {
                    $0.effects.append(.toast(call.status == .active ? "The call continues on another device" : "The call already ended"))
                    return
                }
                $0.send(.callAccept(callId: callId))
                $0.begin(agentId: call.agentId, callId: callId, now: now)
                return
            }
            $0.begin(agentId: $0.calls[callId]?.agentId ?? agentId, callId: callId, now: now)
            $0.session?.ringing = true
            $0.answering = callId
            $0.answerDeadline = now.addingTimeInterval(CallMachine.answerTimeout)
        }
    }

    public mutating func rejoin(_ call: CallView, now: Date) -> [CallEffect] {
        run {
            guard $0.session == nil else { return }
            $0.send(.callAccept(callId: call.id))
            $0.calls[call.id] = call.keeping($0.calls[call.id])
            $0.begin(agentId: call.agentId, callId: call.id, now: now)
            $0.noteLeg()
        }
    }

    public mutating func decline(_ call: CallView) -> [CallEffect] {
        decline(callId: call.id)
    }

    public mutating func decline(callId: String) -> [CallEffect] {
        run {
            if $0.connected {
                $0.send(.callDecline(callId: callId))
            } else {
                $0.pendingDeclines.insert(callId)
            }
        }
    }

    public mutating func endRemote(_ call: CallView) -> [CallEffect] {
        run { $0.sendEnd(call.id) }
    }

    public mutating func hangUp(now: Date) -> [CallEffect] {
        run {
            guard let session = $0.session else { return }
            let words = $0.pendingGroupStart == nil
                ? $0.offlineWords(agentId: $0.move?.target.origin ?? session.agentId)
                : OfflineWords(unsent: !$0.buffered.isEmpty)
            if let callId = session.callId {
                $0.sendEnd(callId)
            } else {
                $0.abandon(now: now)
            }
            let waits: Bool = $0.awaitAck(voice: words.voices.first?.data, now: now)
            $0.teardown()
            if !waits { $0.pass(words) }
            if words.unsent {
                $0.effects.append(.toast("\(words.voices.isEmpty ? "What" : "Some of what") you said offline was not sent. Please say it again."))
            } else if !words.voices.isEmpty {
                $0.effects.append(.toast("What you said offline will be sent as a message"))
            }
        }
    }

    public mutating func release(callId: String? = nil) -> [CallEffect] {
        run { $0.releaseSession(callId: callId) }
    }

    public mutating func toggleMute() -> [CallEffect] {
        run {
            guard let session = $0.session else { return }
            let muted = !session.muted
            if muted, let callId = session.callId, $0.answering != callId { $0.send(.callMuted(callId: callId)) }
            $0.effects.append(.setMuted(muted))
            if muted {
                if let id = session.callId, $0.speechFloor != nil { $0.send(.callQuiet(callId: id, stream: $0.stream)) }
                $0.speechFloor = nil
                $0.effects.append(.duck(false))
                $0.stream = nil
                $0.streamSamples = []
            }
            $0.session?.muted = muted
        }
    }

    public mutating func setMuted(_ muted: Bool, ending capture: CallCapture? = nil, uptime: TimeInterval = 0, now: Date = Date()) -> [CallEffect] {
        guard let session, session.muted != muted else { return [] }
        var produced: [CallEffect] = []
        if muted, let capture {
            for event in capture.finish(now: uptime) {
                switch event {
                case .utterance(let wav): produced += utterance(wav, sound: capture.pipeline.phraseSound, now: now)
                case .speechGone: produced += speechGone()
                case .diag(let name, let detail): produced += diag(name, detail)
                default: break
                }
            }
        }
        return produced + toggleMute()
    }

    public mutating func micOpened(token: Int) -> [CallEffect] {
        run {
            guard token == $0.micToken, let session = $0.session else {
                $0.effects.append(.closeMic)
                return
            }
            $0.session?.mic = .on
            $0.session?.micProblem = nil
            $0.session?.micNote = nil
            if session.muted { $0.effects.append(.setMuted(true)) }
        }
    }

    public mutating func micFailed(token: Int, problem: MicProblem) -> [CallEffect] {
        run {
            guard token == $0.micToken, $0.session != nil else { return }
            $0.session?.mic = .error
            $0.session?.micProblem = problem
            $0.session?.micNote = nil
        }
    }

    public mutating func micRecovered(token: Int, flowing: Bool) -> [CallEffect] {
        run {
            guard token == $0.micToken, $0.session?.mic == .error else { return }
            $0.session?.mic = flowing ? .on : .starting
            $0.session?.micProblem = nil
            $0.session?.micNote = nil
        }
    }

    public mutating func micStalled(token: Int, note: String) -> [CallEffect] {
        run {
            guard token == $0.micToken, $0.session?.mic == .starting else { return }
            $0.session?.micNote = note
        }
    }

    public mutating func retryMic() -> [CallEffect] {
        run {
            guard $0.session?.mic == .error else { return }
            $0.session?.mic = .starting
            $0.session?.micProblem = nil
            $0.session?.micNote = nil
            $0.openMic()
        }
    }

    public mutating func diag(_ event: String, _ detail: String) -> [CallEffect] {
        run { $0.sendDiag(event, detail) }
    }

    public mutating func speechFrames(_ samples: [Float], first: Bool, streamId: String? = nil) -> [CallEffect] {
        run {
            if first {
                $0.streamSamples = []
                let open: Bool = $0.session?.callId != nil && $0.answering == nil && $0.session?.muted == false && $0.connected
                $0.stream = open ? (streamId ?? $0.stream ?? ClientID.make()) : nil
            }
            guard $0.stream != nil else { return }
            $0.streamSamples.append(contentsOf: samples)
            if $0.streamSamples.count >= CallMachine.streamChunkSamples { $0.flushStream() }
        }
    }

    public mutating func utterance(_ wav: Data, sound: PhraseSound? = nil, now: Date = Date()) -> [CallEffect] {
        run {
            $0.bargedIn = false
            $0.flushStream()
            let stream = $0.stream
            $0.stream = nil
            guard let session = $0.session, !session.muted else { return }
            $0.greetingOpen = false
            $0.buffered.append(Phrase(wav: wav, stream: stream, sound: sound, floorVersion: $0.speechFloor ?? $0.meetingVersion))
            $0.speechFloor = nil
            if $0.buffered.count > CallMachine.maxQueued {
                $0.buffered.removeFirst()
                $0.overflowed = true
            }
            $0.flushUtterances(now: now)
        }
    }

    public mutating func speechMaybe(playing: Bool, now: Date = Date()) -> [CallEffect] {
        run {
            $0.cues.quiet(now: now.timeIntervalSince1970)
            guard let session = $0.session, session.callId != nil, !session.muted else { return }
            if playing { $0.effects.append(.duck(true)) }
        }
    }

    public mutating func speechGone() -> [CallEffect] {
        run {
            if let id = $0.session?.callId, $0.speechFloor != nil { $0.send(.callQuiet(callId: id, stream: $0.stream)) }
            $0.speechFloor = nil
            $0.stream = nil
            $0.bargedIn = false
            $0.effects.append(.duck(false))
        }
    }

    public mutating func speechStarted(playing: Bool, now: Date = Date()) -> [CallEffect] {
        run {
            $0.cues.quiet(now: now.timeIntervalSince1970)
            $0.bargedIn = false
            guard let session = $0.session, let callId = session.callId, $0.answering != callId, !session.muted else { return }
            $0.greetingOpen = false
            $0.speechFloor = $0.calls[callId]?.floor?.pendingVersion ?? $0.meetingVersion
            if $0.speechFloor != nil { $0.stream = ClientID.make() }
            if playing || $0.phases[callId] == .speaking {
                $0.effects.append(.stopPlayback)
                if session.speaking { $0.session?.speaking = false }
                if let stream = $0.stream, $0.speechFloor != nil { $0.send(.meetingSpeech(callId: callId, stream: stream, bargeIn: true)) }
                else { $0.send(.callBargeIn(callId: callId)) }
                $0.bargedIn = true
            } else {
                $0.effects.append(.duck(false))
                if let stream = $0.stream, $0.speechFloor != nil { $0.send(.meetingSpeech(callId: callId, stream: stream, bargeIn: false)) }
                else { $0.send(.callHearing(callId: callId)) }
            }
        }
    }

    public mutating func audio(_ header: CallAudioHeader, _ data: Data, userSpeaking: Bool = false, now: Date = Date()) -> [CallEffect] {
        run {
            guard let session = $0.session, session.callId == header.callId else { return }
            if let floor = $0.calls[header.callId]?.floor, !floor.matches(header.speaker, version: header.floorVersion) { return }
            if session.ringing { $0.pickUp() }
            $0.cues.quiet(now: now.timeIntervalSince1970)
            if userSpeaking && !session.muted {
                guard !$0.bargedIn else { return }
                $0.effects.append(.stopPlayback)
                if session.speaking { $0.session?.speaking = false }
                if let stream = $0.stream, $0.speechFloor != nil {
                    $0.send(.meetingSpeech(callId: header.callId, stream: stream, bargeIn: true))
                } else {
                    $0.send(.callBargeIn(callId: header.callId))
                }
                $0.bargedIn = true
                return
            }
            if let kind = header.kind {
                if kind != "filler" {
                    $0.spokenAudio += 1
                    $0.joined()
                }
            } else if $0.phases[header.callId] == .speaking {
                $0.spokenAudio += 1
            }
            let greeting = header.kind.map { $0 == "greeting" } ?? $0.greetingOpen
            if greeting { $0.greetingPlayed = true }
            $0.effects.append(.play(header, data, greeting: greeting))
            if header.kind != "filler" && !session.speaking { $0.session?.speaking = true }
        }
    }

    public mutating func stopAudio(callId: String) -> [CallEffect] {
        run {
            guard let session = $0.session, session.callId == callId else { return }
            $0.effects.append(.stopPlayback)
            if session.speaking { $0.session?.speaking = false }
        }
    }

    public mutating func playbackIdle() -> [CallEffect] {
        run {
            if $0.greetingPlayed { $0.greetingOpen = false }
            if $0.session?.speaking == true { $0.session?.speaking = false }
        }
    }

    public mutating func moved(callId: String) -> [CallEffect] {
        run {
            guard let session = $0.session, session.callId == callId || session.legs.contains(callId) else { return }
            $0.releaseSession(callId: nil)
            $0.effects.append(.toast("The call continues on another device"))
        }
    }

    public mutating func connection(_ status: ConnectionStatus) -> [CallEffect] {
        run {
            let was: Bool = $0.connected
            $0.connected = status == .open
            if $0.connected && !was { $0.awaitingSnapshot = true }
            if $0.session != nil && !$0.connected { $0.dropped = true }
        }
    }

    public mutating func tick(now: Date, playing: Bool = false, userSpeaking: Bool = false) -> [CallEffect] {
        run {
            $0.watchRoom(now: now)
            if $0.answering != nil, let deadline = $0.answerDeadline, now >= deadline {
                $0.effects.append(.toast("Couldn’t reach the call"))
                $0.teardown()
                return
            }
            if let deadline = $0.ringbackDeadline, now >= deadline { $0.pickUp() }
            if let move = $0.move, now >= move.deadline {
                $0.failMove(now: now)
                return
            }
            if let session = $0.session, session.callId != nil {
                let busy: Bool = session.ringing || playing || userSpeaking
                for cue in $0.cues.poll(now: now.timeIntervalSince1970, busy: busy) { $0.cue(cue) }
            }
            guard let deadline = $0.connectDeadline, now >= deadline else { return }
            $0.connectDeadline = nil
            guard let session = $0.session, session.callId == nil else { return }
            $0.effects.append(.toast("Couldn’t start the call"))
            $0.abandon(now: now)
            $0.teardown()
        }
    }

    public mutating func receive(_ frame: ServerFrame, now: Date) -> [CallEffect] {
        run {
            switch frame {
            case .snapshot(let agents, let lists, _, _, _, _, _, _, _):
                let refresh: Bool = !$0.awaitingSnapshot
                $0.awaitingSnapshot = false
                $0.names = Dictionary(agents.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
                let previous = $0.calls
                var calls: [String: CallView] = [:]
                for list in lists.values {
                    for message in list.sorted(by: { $0.id < $1.id }) {
                        if let call = message.call {
                            calls[call.id] = call.keeping(calls[call.id] ?? previous[call.id], fromHistory: true)
                        }
                    }
                }
                $0.calls = calls
                $0.phases = refresh ? $0.phases.filter { (entry: (key: String, value: CallPhase)) -> Bool in calls[entry.key]?.isLive ?? false } : [:]
                $0.resync = !refresh
                for call in calls.values.sorted(by: { $0.startedAt < $1.startedAt }) where previous[call.id]?.status != call.status {
                    $0.onCall(call, now: now)
                }
                $0.resync = false
                if refresh {
                    $0.onRefresh()
                } else {
                    $0.onSnapshot(now: now)
                }
            case .message(let message):
                if let call = message.call { $0.update(call, now: now, fromHistory: true) }
            case .call(let call):
                $0.update(call, now: now)
            case .callPhase(let callId, let phase):
                $0.phases[callId] = phase
                if phase == .speaking, callId == $0.session?.callId { $0.joined() }
            case .ack(let clientId, let callId, let error):
                $0.onAck(clientId: clientId, callId: callId, error: error, now: now)
            case .callStopAudio(let callId):
                $0.effects.append(contentsOf: $0.stopAudio(callId: callId))
            case .callMoved(let callId):
                $0.effects.append(contentsOf: $0.moved(callId: callId))
            case .agent(let agent):
                $0.names[agent.id] = agent.name
            default:
                break
            }
            if let callId = $0.answering, $0.connected, !$0.awaitingSnapshot, let call = $0.calls[callId] {
                $0.confirmAnswer(call, now: now)
            }
            $0.noteLeg()
            if let callId = $0.session?.callId, let call = $0.calls[callId], call.transcript.count != $0.seenLines {
                $0.trackTranscript(call)
            }
            if $0.session?.ringing == true, let callId = $0.session?.callId, $0.phases[callId] == .speaking || $0.calls[callId]?.direction == .outgoing {
                $0.pickUp()
            }
            $0.trackPhase(now: now)
        }
    }

    mutating func run(_ body: (inout CallMachine) -> Void) -> [CallEffect] {
        let outer = effects
        effects = []
        body(&self)
        let produced = effects
        effects = outer
        return produced
    }

    mutating func send(_ frame: ClientFrame, _ binary: Data? = nil) {
        guard connected else { return }
        effects.append(.send(frame, binary))
    }

    private mutating func sendDiag(_ event: String, _ detail: String) {
        guard let session else { return }
        send(.callDiag(agentId: session.agentId, callId: session.callId ?? "", event: event, detail: detail))
    }

    private mutating func begin(agentId: String, callId: String?, now: Date) {
        dropped = false
        greetingOpen = callId == nil
        greetingPlayed = false
        seenLines = callId.flatMap { calls[$0]?.transcript.count } ?? 0
        spokenAudio = 0
        cues.reset()
        cuePhase = nil
        session = CallSession(agentId: agentId, callId: callId, since: now)
        openMic()
    }

    private mutating func pickUp() {
        ringbackDeadline = nil
        guard session?.ringing == true else { return }
        session?.ringing = false
        effects.append(.pickUp)
    }

    private mutating func openMic() {
        micToken += 1
        sendDiag("browser", client)
        effects.append(.openMic(token: micToken))
    }

    private mutating func releaseSession(callId: String?) {
        guard let session, callId == nil || session.callId == callId else { return }
        if let id = session.callId { pendingEnds.remove(id) }
        teardown()
    }

    mutating func sendEnd(_ callId: String) {
        guard !endsSent.contains(callId) else { return }
        endsSent.insert(callId)
        if connected {
            send(.callEnd(callId: callId))
        } else {
            pendingEnds.insert(callId)
        }
    }

    mutating func abandon(now: Date) {
        guard let session else { return }
        if let startClientId { abandonedStarts[startClientId] = now.addingTimeInterval(Self.abandonWindow) }
        if move == nil { abandoned = (pendingGroupStart == nil ? session.agentId : nil, now) }
    }

    private mutating func link(_ callId: String, now: Date) {
        connectDeadline = nil
        startClientId = nil
        pendingGroupStart = nil
        if let session, session.callId != callId { self.session?.callId = callId }
        if let move {
            self.move = nil
            dropped = false
            session?.moving = false
            arrive(move, now: now)
        }
        if let call = calls[callId] { trackTranscript(call) }
        flushUtterances(now: now)
    }

    private mutating func onAck(clientId: String, callId: String?, error: String?, now: Date) {
        let callId = callId.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        if let deadline = abandonedStarts.removeValue(forKey: clientId) {
            if deadline > now, let callId, error == nil { sendEnd(callId) }
            if departure?.clientId == clientId { finishDeparture() }
            return
        }
        if switchAcked(clientId: clientId, error: error, now: now) { return }
        guard clientId == startClientId, let session else { return }
        guard error == nil, let callId else {
            startClientId = nil
            if session.callId != nil { return }
            if move != nil {
                failMove(now: now)
                return
            }
            effects.append(.toast(error.map { "Couldn’t start the call: \($0)" } ?? "Couldn’t start the call"))
            teardown()
            return
        }
        if pendingGroupStart != nil {
            if let known = calls[callId], known.agentId != session.agentId || known.status != .active {
                effects.append(.toast("Couldn’t start the call"))
                teardown()
                return
            }
            dropped = false
        }
        link(callId, now: now)
    }

    mutating func flushUtterances(now: Date) {
        if let callId = session?.callId, answering != callId, connected, !(dropped && awaitingSnapshot) {
            if overflowed {
                overflowed = false
                effects.append(.toast("Some of what you said offline was not sent. Please say it again."))
            }
            while let first = buffered.first {
                if let version = first.floorVersion {
                    send(.meetingUtterance(callId: callId, stream: first.stream ?? ClientID.make(), floorVersion: version, sound: first.sound), first.wav)
                } else {
                    send(.callUtterance(callId: callId, mime: Wav.mime, stream: first.stream, sound: first.sound), first.wav)
                }
                buffered.removeFirst()
                cues.utteranceSent(now: now.timeIntervalSince1970)
            }
        }
        if let session, session.queued != buffered.count { self.session?.queued = buffered.count }
    }

    private mutating func flushStream() {
        let samples = streamSamples
        streamSamples = []
        guard let stream, let callId = session?.callId, !samples.isEmpty else { return }
        guard connected else {
            if speechFloor == nil { self.stream = nil }
            return
        }
        effects.append(.send(.callStream(callId: callId, stream: stream, floorVersion: speechFloor ?? meetingVersion), Wav.pcm16(samples)))
    }

    private mutating func update(_ call: CallView, now: Date, fromHistory: Bool = false) {
        let previous = calls[call.id]
        calls[call.id] = call.keeping(previous, fromHistory: fromHistory)
        if previous?.status != call.status { onCall(call, now: now) }
    }

    mutating func switchSpeaker(in id: String) {
        settleSwitch(leaving: id)
        phases[id] = .listening
        session?.joining = nil
        session?.speaking = false
        session?.unspoken = []
        spokenAudio = 0
        greetingOpen = false
        greetingPlayed = false
        effects.append(.stopPlayback)
    }

    private mutating func onCall(_ call: CallView, now: Date) {
        guard pendingGroupStart == nil else { return }
        if let session, session.callId == nil, call.agentId == session.agentId, call.direction == .incoming, call.status == .active, move == nil || startClientId != nil {
            link(call.id, now: now)
            return
        }
        if let session, answering == nil {
            let step = CallStep.of(call, callId: session.callId, legs: session.legs, servers: servers)
            if step != .nothing {
                take(step, now: now)
                return
            }
        }
        if session?.callId == call.id { return }
        if let session, let to = call.to, session.legs.last == call.id, to.callId == session.callId, session.transfer?.to == to.agentId, !to.name.isEmpty {
            self.session?.transfer?.to = to.name
            return
        }
        if let abandoned, abandoned.agentId == call.agentId, call.direction == .incoming, call.status == .active, call.from == nil, now.timeIntervalSince(abandoned.at) < CallMachine.abandonWindow {
            self.abandoned = nil
            sendEnd(call.id)
        }
    }

    private mutating func take(_ first: CallStep, now: Date) {
        var step: CallStep = first
        while true {
            switch step {
            case .nothing:
                return
            case .follow(let callId, let agentId, let from, let to):
                follow(callId, agentId: agentId, from: from, to: to, now: now)
                guard let session, session.callId == callId, let known = calls[callId], !known.isLive else { return }
                step = CallStep.of(known, callId: callId, legs: session.legs, servers: servers)
            case .move(let agentId, let name, let ticket, let server):
                depart(agentId: agentId, name: name, ticket: ticket, server: server, now: now)
                return
            case .ended:
                let recent = reconnectedAt.map { now.timeIntervalSince($0) < CallMachine.reconnectGrace } ?? false
                finishRemote(lost: dropped || recent)
                return
            }
        }
    }

    mutating func leave(for callId: String?, agentId: String, transfer: CallTransfer) {
        guard let session, let old = session.callId else { return }
        if session.legs.isEmpty, let first = calls[old], first.direction == .incoming, let started = CrewDate.parse(first.startedAt) {
            self.session?.since = started
        }
        self.session?.legs.append(old)
        self.session?.callId = callId
        self.session?.agentId = agentId
        self.session?.transfer = transfer
        self.session?.unspoken = []
        self.session?.joining = transfer.at
        settleSwitch(leaving: old)
        phases[old] = nil
        pendingEnds.remove(old)
        seenLines = callId.flatMap { calls[$0]?.transcript.count } ?? 0
        spokenAudio = 0
        greetingOpen = false
        greetingPlayed = false
        bargedIn = false
        stream = nil
        streamSamples = []
        cues.reset()
        cuePhase = nil
        effects.append(.nextLeg)
    }

    func name(_ agentId: String, _ given: String) -> String {
        names[agentId] ?? (given.isEmpty ? agentId : given)
    }

    private mutating func follow(_ callId: String, agentId: String, from: String, to: String, now: Date) {
        guard let session else { return }
        let look: Look? = session.callId.flatMap { calls[$0]?.to?.look }
        leave(for: callId, agentId: agentId, transfer: CallTransfer(from: name(session.agentId, from), to: name(agentId, to), agentId: agentId, look: look, at: now))
        guard !resync else { return }
        send(.callAccept(callId: callId))
        flushUtterances(now: now)
    }

    private mutating func onSnapshot(now: Date) {
        if connected {
            for callId in pendingEnds.sorted() {
                send(.callEnd(callId: callId))
                pendingEnds.remove(callId)
            }
            for callId in pendingDeclines.sorted() {
                send(.callDecline(callId: callId))
            }
            pendingDeclines = []
        }
        if move != nil {
            startMoved(now: now)
            return
        }
        if let pendingGroupStart, dropped, let connectDeadline, now < connectDeadline {
            send(pendingGroupStart)
            return
        }
        guard let callId = session?.callId, answering != callId else { return }
        guard let call = calls[callId], call.status == .active || call.status == .ringing else {
            finishRemote(lost: true)
            return
        }
        reconnectedAt = now
        dropped = false
        send(.callAccept(callId: callId))
        flushUtterances(now: now)
    }

    private mutating func confirmAnswer(_ call: CallView, now: Date) {
        answering = nil
        answerDeadline = nil
        if call.status == .ringing {
            send(.callAccept(callId: call.id))
            flushUtterances(now: now)
            return
        }
        teardown()
        effects.append(.toast(call.status == .active ? "The call continues on another device" : "The call already ended"))
    }

    private mutating func onRefresh() {
        guard let callId = session?.callId else { return }
        guard calls[callId]?.isLive ?? false else {
            finishRemote(lost: true)
            return
        }
    }

    mutating func finishRemote(lost: Bool) {
        guard let session else { return }
        let words = offlineWords(agentId: session.agentId)
        if let callId = session.callId { pendingEnds.remove(callId) }
        teardown()
        effects.append(.endTone)
        pass(words)
        let end: String = lost ? "The call dropped" : "Call ended"
        if words.unsent {
            effects.append(.toast("\(end). \(words.voices.isEmpty ? "What" : "Some of what") you said was not sent. Please say it again."))
        } else {
            effects.append(.toast(words.voices.isEmpty ? end : "\(end). What you said was sent as a message."))
        }
    }

    private mutating func trackPhase(now: Date) {
        let current = phase
        guard current != cuePhase else { return }
        cuePhase = current
        for cue in cues.phaseChanged(current, now: now.timeIntervalSince1970) { self.cue(cue) }
    }

    private mutating func cue(_ cue: ThinkingCue) {
        guard let session, session.callId != nil, !session.ringing else { return }
        effects.append(.playCue(cue))
    }

    private mutating func trackTranscript(_ call: CallView) {
        guard session != nil else { return }
        let lines = call.transcript
        if seenLines > lines.count { seenLines = lines.count }
        var silent: [Int] = []
        for index in seenLines..<lines.count where lines[index].who == "agent" {
            if let floor = call.floor, !floor.matches(lines[index]) { continue }
            if call.id == session?.callId { joined() }
            if spokenAudio == 0 { silent.append(index) }
            spokenAudio = 0
        }
        seenLines = lines.count
        if !silent.isEmpty { session?.unspoken.append(contentsOf: silent) }
    }

    mutating func teardown() {
        if session?.ringing == true { effects.append(.stopRingback) }
        micToken += 1
        connectDeadline = nil
        ringbackDeadline = nil
        startClientId = nil
        pendingGroupStart = nil
        answering = nil
        answerDeadline = nil
        effects.append(.closeMic)
        effects.append(.stopPlayback)
        buffered = []
        overflowed = false
        speechFloor = nil
        meetingVersion = nil
        speakers = [:]
        stream = nil
        streamSamples = []
        greetingOpen = false
        greetingPlayed = false
        bargedIn = false
        cues.reset()
        cuePhase = nil
        press = nil
        lostSwitch = nil
        if move != nil { effects.append(.returnHome) }
        move = nil
        session = nil
    }
}
