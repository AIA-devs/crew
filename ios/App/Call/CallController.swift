import Accessibility
import CrewKit
import Foundation
import Observation
import UIKit

struct CallToast: Identifiable, Equatable {
    let id: UUID = UUID()
    let text: String
}

struct ChatRequest: Identifiable, Equatable {
    let id: UUID = UUID()
    let agentId: String
    var questionId: String? = nil
}

@MainActor
protocol CallSystem: AnyObject {
    func rings(_ callId: String) -> Bool
    func requestAnswer(_ callId: String) -> Bool
    func requestEnd(_ callId: String) -> Bool
    func requestMute(_ callId: String, muted: Bool) -> Bool
    func audioReady(for callId: String) -> Bool
    func callsChanged()
}

private enum OutgoingCallFrame: Sendable {
    case frame(ClientFrame, Data?)
    case flush(AsyncStream<Void>.Continuation)
}

@MainActor
@Observable
final class CallController {
    private(set) var session: CallSession?
    private(set) var phase: CallPhase?
    private(set) var ringing: [CallView] = []
    private(set) var connection: ConnectionStatus = .connecting
    private(set) var minimized: Bool = false
    private(set) var speaker: Bool = true
    private(set) var toast: CallToast?
    private(set) var declined: Set<String> = []
    private(set) var pending: String?
    var chatRequest: ChatRequest?

    @ObservationIgnored private(set) var micLevel: Double = 0
    @ObservationIgnored private var machine = CallMachine()
    private let crew: CrewConnection
    let presentations = PresentationDisplay()
    private let engine = CallAudioEngine()
    @ObservationIgnored private var capture: CallCapture?
    @ObservationIgnored private var outgoing: AsyncStream<OutgoingCallFrame>.Continuation
    @ObservationIgnored private var sendTask: Task<Void, Never>?
    @ObservationIgnored private var micTask: Task<Void, Never>?
    @ObservationIgnored private var tickTask: Task<Void, Never>?
    @ObservationIgnored private var toastTask: Task<Void, Never>?
    @ObservationIgnored private var otherRingId: String?
    @ObservationIgnored private var heldMic: Int?
    @ObservationIgnored private var declinedEarly: [String: Date] = [:]
    @ObservationIgnored weak var system: CallSystem?
    @ObservationIgnored var onSwitchServer: ((CallServerSwitch) -> Void)?
    @ObservationIgnored var onReturnHome: (() -> Task<Void, Never>?)?
    @ObservationIgnored var onArrived: ((URL) -> Void)?
    @ObservationIgnored private var announced: Date?
    @ObservationIgnored private var departureTask: Task<Void, Never>?

    init(connection: CrewConnection) {
        crew = connection
        let (stream, sink) = AsyncStream.makeStream(of: OutgoingCallFrame.self, bufferingPolicy: .unbounded)
        outgoing = sink
        machine.client = CallController.clientDescription()
        sendTask = Task {
            for await item in stream {
                switch item {
                case .frame(let frame, let binary):
                    _ = await connection.sendCallFrame(frame, binary: binary)
                case .flush(let done):
                    done.finish()
                }
            }
        }
        engine.onBlock = { [weak self] block in
            self?.process(block)
        }
        engine.onPlaybackIdle = { [weak self] in
            guard let self else { return }
            self.apply(self.machine.playbackIdle())
        }
        engine.onDiag = { [weak self] event, detail in
            guard let self else { return }
            self.apply(self.machine.diag(event, detail))
        }
        engine.onRoute = { [weak self] in
            guard let self, self.session != nil else { return }
            self.speaker = self.engine.outputIsSpeaker
            self.capture?.setRoute(AudioSession.routeDescription)
        }
        engine.onResumed = { [weak self] in
            self?.engineResumed()
        }
        engine.onProblem = { [weak self] problem in
            guard let self else { return }
            self.apply(self.machine.micFailed(token: self.machine.micToken, problem: problem))
        }
        engine.onFailed = { [weak self] problem in
            self?.engineFailed(problem)
        }
    }

    var playbackLevel: Double { engine.playbackLevel }

    var knownCalls: [String: CallView] { machine.calls }

    var hasPendingDeclines: Bool { machine.hasPendingDeclines }

    var incoming: CallView? {
        guard session == nil else { return nil }
        return ringing.first { !declined.contains($0.id) }
    }

    var otherRing: CallView? {
        guard let session else { return nil }
        return ringing.first { $0.agentId != session.agentId && !declined.contains($0.id) }
    }

    var stagePhase: CallStagePhase? {
        guard let session else { return nil }
        return CallStagePhase.of(session, phase: phase, offline: connection != .open)
    }

    func liveCall(agentId: String) -> CallView? {
        machine.liveCall(agentId: agentId)
    }

    func handle(_ event: CrewEvent) {
        switch event {
        case .changed(let snapshot):
            engine.setSpeechRate(snapshot.state.speechRate)
            let status = snapshot.state.connection
            guard status != connection else { return }
            connection = status
            apply(machine.connection(status))
        case .frame(let frame):
            switch frame {
            case .callPresentation(let change):
                if let request = presentations.receive(change) { outgoing.yield(.frame(request, nil)) }
            case .snapshot, .message, .call, .callPhase, .ack, .agent:
                apply(machine.receive(frame, now: Date()))
            default:
                break
            }
        case .audio(let header, let data):
            apply(machine.audio(header, data, userSpeaking: capture?.pipeline.inSpeech ?? false))
        case .stopAudio(let callId):
            apply(machine.stopAudio(callId: callId))
        case .moved(let callId):
            apply(machine.moved(callId: callId))
        case .server(let url):
            serverChanged(url)
        }
    }

    func serverChanged(_ url: URL) {
        apply(machine.serverChanged(url, now: Date()))
    }

    func setServers(_ servers: [EnvironmentChoice]) {
        machine.servers = servers
    }

    func setSocket(_ url: URL?) {
        machine.socket = url
    }

    func press(_ tile: RoomTile) {
        guard tile.press else { return }
        apply(machine.press(key: tile.key, name: tile.name, to: tile.to, now: Date()))
    }

    func refuseMove() {
        apply(machine.refuseMove(now: Date()))
    }

    func start(agentId: String) {
        minimized = false
        apply(machine.start(agentId: agentId, now: Date()))
    }

    func accept(_ call: CallView) {
        if system?.requestAnswer(call.id) == true { return }
        minimized = false
        apply(machine.accept(call, now: Date()))
    }

    func rejoin(_ call: CallView) {
        minimized = false
        apply(machine.rejoin(call, now: Date()))
    }

    func decline(_ call: CallView) {
        declined.insert(call.id)
        if system?.requestEnd(call.id) == true {
            sync()
            return
        }
        apply(machine.decline(call))
    }

    func endRemote(_ call: CallView) {
        apply(machine.endRemote(call))
    }

    func end() {
        if let callId = session?.callId ?? session?.legs.last, system?.requestEnd(callId) == true { return }
        apply(machine.hangUp(now: Date()))
    }

    func endAndAnswer(_ call: CallView) {
        if system?.requestAnswer(call.id) == true { return }
        apply(machine.hangUp(now: Date()))
        accept(call)
    }

    func toggleMute() {
        guard let session else { return }
        if let callId = session.callId ?? session.legs.last, system?.requestMute(callId, muted: !session.muted) == true { return }
        systemMuted(!session.muted)
    }

    func systemAnswered(callId: String, agentId: String) {
        minimized = false
        apply(machine.answer(callId: callId, agentId: agentId, now: Date()))
    }

    func systemDeclined(callId: String) {
        declined.insert(callId)
        declinedEarly[callId] = Date()
        apply(machine.decline(callId: callId))
    }

    func isDeclined(_ callId: String) -> Bool {
        declined.contains(callId) || declinedEarly[callId] != nil
    }

    func systemEnded(callId: String) {
        guard let session, session.callId == callId || session.legs.contains(callId) else { return }
        apply(machine.hangUp(now: Date()))
    }

    func systemMuted(_ muted: Bool) {
        apply(machine.setMuted(muted, ending: capture, uptime: ProcessInfo.processInfo.systemUptime))
    }

    func systemAudioActivated() {
        guard let token = heldMic else { return }
        heldMic = nil
        guard token == machine.micToken, session != nil else { return }
        apply(machine.diag("mic-held", "CallKit audio active"))
        startEngine(token)
    }

    func systemChanged() {
        sync()
    }

    func retryMic() {
        apply(machine.retryMic())
    }

    func toggleSpeaker() {
        speaker = engine.setSpeaker(!speaker)
    }

    func minimize() {
        guard session != nil else { return }
        minimized = true
    }

    func maximize() {
        minimized = false
    }

    func typeInChat() {
        guard let session else { return }
        minimized = true
        chatRequest = ChatRequest(agentId: session.agentId)
    }

    func replyWithMessage(_ call: CallView, text: String) {
        decline(call)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            let crew = self.crew
            let agentId = call.agentId
            Task { _ = await crew.sendText(agentId: agentId, text: trimmed) }
        }
        chatRequest = ChatRequest(agentId: call.agentId)
    }

    func sendVoiceMessage(agentId: String, mime: String, data: Data, questionId: String?, replyTo: Int?) {
        let crew = self.crew
        Task { _ = await crew.sendVoice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyTo) }
    }

    func dismissToast() {
        toast = nil
    }

    func controlPresentation(_ action: PresentationAction, for presentation: LivePresentation) {
        guard let request = presentations.control(action, for: presentation) else { return }
        outgoing.yield(.frame(request, nil))
    }

    private func apply(_ effects: [CallEffect]) {
        var target: CallServerSwitch?
        var home: Task<Void, Never>?
        var arrived: URL?
        for effect in effects {
            switch effect {
            case .send(let frame, let binary):
                outgoing.yield(.frame(frame, binary))
            case .sendVoice(let agentId, let mime, let data):
                let crew = self.crew
                let returned: Task<Void, Never>? = home
                Task {
                    await returned?.value
                    _ = await crew.sendVoice(agentId: agentId, mime: mime, data: data)
                }
            case .openMic(let token):
                openMic(token)
            case .closeMic:
                closeMic()
            case .setMuted(let muted):
                capture?.setMuted(muted)
                engine.setMuted(muted)
                if muted { micLevel = 0 }
            case .stopPlayback:
                engine.stopPlayback()
            case .duck(let on):
                engine.duck(on)
            case .startRingback:
                engine.startRingback()
            case .pickUp:
                engine.pickUp()
            case .stopRingback:
                engine.stopRingback()
            case .play(let header, let data, let greeting):
                engine.play(data, header: header, greeting: greeting)
            case .toast(let text):
                show(text)
            case .endTone:
                TonePlayer.shared.playEndTone()
            case .playCue(let cue):
                engine.playCue(cue)
            case .nextLeg:
                engine.nextLeg()
            case .switchServer(let next):
                target = next
            case .returnHome:
                home = returnHome()
            case .awaitDeparture(let deadline):
                awaitDeparture(deadline)
            case .arrived(let url):
                arrived = url
            case .clearToast(let text):
                if toast?.text == text { toast = nil }
            }
        }
        sync()
        if let arrived { onArrived?(arrived) }
        if let target { onSwitchServer?(target) }
    }

    private func returnHome() -> Task<Void, Never> {
        departureTask?.cancel()
        departureTask = nil
        let (sent, done) = AsyncStream.makeStream(of: Void.self)
        outgoing.yield(.flush(done))
        return Task { [weak self] in
            for await _ in sent {}
            await self?.onReturnHome?()?.value
        }
    }

    private func awaitDeparture(_ deadline: Date) {
        departureTask?.cancel()
        departureTask = Task { [weak self] in
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow) + 0.05
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard let self, !Task.isCancelled else { return }
            self.apply(self.machine.departureDue(now: Date()))
        }
    }

    private func sync() {
        let wasActive = session != nil
        if session != machine.session { session = machine.session }
        if let request = presentations.bind(machine.presentationRoute) { outgoing.yield(.frame(request, nil)) }
        if let transfer = machine.session?.transfer, let shown = transfer.shownAt, shown != announced {
            announced = shown
            AccessibilityNotification.Announcement(transfer.spoken).post()
        }
        let pressed: String? = machine.press?.key
        if pressed != pending { pending = pressed }
        if phase != machine.phase { phase = machine.phase }
        let ring = machine.ringing
        if ring != ringing { ringing = ring }
        let live = Set(ring.map(\.id))
        let now = Date()
        for (callId, at) in declinedEarly {
            if live.contains(callId) {
                if !declined.contains(callId) { declined.insert(callId) }
            } else if machine.calls[callId] != nil || now.timeIntervalSince(at) > 120 {
                declinedEarly[callId] = nil
            }
        }
        if !declined.isSubset(of: live) { declined.formIntersection(live) }
        let active = session != nil
        if active != wasActive {
            UIApplication.shared.isIdleTimerDisabled = active
            if active {
                dismissKeyboard()
                startTicking()
            } else {
                minimized = false
                speaker = true
                engine.resetSpeaker()
                tickTask?.cancel()
                tickTask = nil
            }
        }
        if let incoming, system?.rings(incoming.id) != true {
            TonePlayer.shared.startRingtone()
        } else {
            TonePlayer.shared.stopRingtone()
        }
        let other = otherRing?.id
        if other != otherRingId {
            otherRingId = other
            if other != nil {
                minimized = false
                TonePlayer.shared.vibrate()
            }
        }
        system?.callsChanged()
    }

    private func openMic(_ token: Int) {
        micTask?.cancel()
        micTask = Task { [weak self] in
            let granted = await MicPermission.request()
            guard let self, !Task.isCancelled, token == self.machine.micToken else { return }
            guard granted else {
                self.apply(self.machine.diag("mic-failed", "permission=denied"))
                self.apply(self.machine.micFailed(token: token, problem: .denied))
                return
            }
            if let callId = self.machine.session?.callId, self.system?.audioReady(for: callId) == false {
                self.holdMic(token)
                return
            }
            self.startEngine(token)
        }
    }

    private func holdMic(_ token: Int) {
        heldMic = token
        apply(machine.diag("mic-held", "waiting for CallKit audio"))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard let self, self.heldMic == token else { return }
            self.heldMic = nil
            guard token == self.machine.micToken, self.session != nil else { return }
            self.apply(self.machine.diag("mic-held", "no CallKit audio after 3 s, starting anyway"))
            self.startEngine(token)
        }
    }

    private func startEngine(_ token: Int) {
        let startedAt = ProcessInfo.processInfo.systemUptime
        let capture = CallCapture(startedAt: startedAt, voice: CallVoiceModel.load())
        capture.setMuted(machine.session?.muted ?? false)
        self.capture = capture
        engine.setMuted(machine.session?.muted ?? false)
        do {
            try engine.start()
        } catch {
            self.capture = nil
            let problem: MicProblem = AudioDiag.problem(error)
            apply(machine.diag("mic-failed", "start \(AudioDiag.error(error)) problem=\(problem.rawValue) ms=\(capture.ms(ProcessInfo.processInfo.systemUptime))"))
            apply(machine.micFailed(token: token, problem: problem))
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        capture.captureStarted(inputRate: engine.inputRate, now: now)
        capture.setRoute(AudioSession.routeDescription)
        speaker = engine.outputIsSpeaker
        apply(machine.diag("mic-open", "ms=\(capture.ms(now)) \(engine.summary)"))
        apply(machine.diag("capture", "processor=AVAudioEngine ms=\(capture.ms(now))"))
    }

    private func closeMic() {
        micTask?.cancel()
        micTask = nil
        heldMic = nil
        capture = nil
        micLevel = 0
        engine.resetPlayback()
        engine.stop()
    }

    private func process(_ block: CaptureBlock) {
        guard let capture else { return }
        let token = machine.micToken
        let events = capture.push(block.samples, rate: block.rate, guard: engine.echoGuard, now: ProcessInfo.processInfo.systemUptime)
        for event in events {
            guard self.capture === capture else { return }
            switch event {
            case .firstFrame:
                apply(machine.micOpened(token: token))
            case .level(let level):
                micLevel = level
            case .speechMaybe:
                apply(machine.speechMaybe(playing: engine.isPlaying))
            case .speechGone:
                apply(machine.speechGone())
            case .speechStart:
                apply(machine.speechStarted(playing: engine.isPlaying))
            case .speechFrames(let samples, let first):
                apply(machine.speechFrames(samples, first: first))
            case .utterance(let wav):
                apply(machine.utterance(wav, sound: capture.pipeline.phraseSound))
            case .diag(let name, let detail):
                apply(machine.diag(name, detail))
            case .stall(let note):
                apply(machine.micStalled(token: token, note: note))
            case .noAudio:
                apply(machine.micFailed(token: token, problem: .noAudio))
                stopCapture()
            }
        }
    }

    private func stopCapture() {
        capture = nil
        micLevel = 0
        engine.stop()
    }

    private func engineResumed() {
        guard session != nil else { return }
        capture?.rearm(now: ProcessInfo.processInfo.systemUptime)
        let flowing: Bool = (capture?.frames ?? 0) > 0
        apply(machine.micRecovered(token: machine.micToken, flowing: flowing))
    }

    private func engineFailed(_ problem: MicProblem) {
        guard session != nil else { return }
        apply(machine.micFailed(token: machine.micToken, problem: problem))
        stopCapture()
    }

    private func startTicking() {
        tickTask?.cancel()
        tickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, self.session != nil else { return }
                self.tick()
            }
        }
    }

    private func tick() {
        apply(machine.tick(now: Date(), playing: engine.isPlaying, userSpeaking: capture?.pipeline.inSpeech ?? false))
        engine.watch()
        engine.flushPlaybackReport()
        guard let capture, !engine.suspended else { return }
        let token = machine.micToken
        for event in capture.watch(now: ProcessInfo.processInfo.systemUptime) {
            switch event {
            case .diag(let name, let detail):
                apply(machine.diag(name, detail))
            case .stall(let note):
                apply(machine.micStalled(token: token, note: note))
            case .noAudio:
                apply(machine.micFailed(token: token, problem: .noAudio))
                stopCapture()
            default:
                break
            }
        }
    }

    private func show(_ text: String) {
        let toast = CallToast(text: text)
        self.toast = toast
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard let self, self.toast?.id == toast.id else { return }
            self.toast = nil
        }
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    static func clientDescription() -> String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "ios \(UIDevice.current.systemVersion) \(machine) app \(version) (\(build))"
    }
}
