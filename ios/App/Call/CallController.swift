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
    var socket: URL? = nil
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

@MainActor
@Observable
final class CallController {
    private(set) var session: CallSession?
    private(set) var phase: CallPhase?
    private(set) var ringing: [CallView] = []
    var connection: ConnectionStatus { line.state.connection }
    private(set) var minimized: Bool = false
    private(set) var speaker: Bool = true
    private(set) var toast: CallToast?
    private(set) var declined: Set<String> = []
    private(set) var pending: String?
    var chatRequest: ChatRequest?

    @ObservationIgnored private(set) var micLevel: Double = 0
    let line: MeetingLine
    let presentations = PresentationDisplay()
    let localDemos = LocalDemoStage()
    private let engine = CallAudioEngine()
    @ObservationIgnored private var capture: CallCapture?
    @ObservationIgnored private var micTask: Task<Void, Never>?
    @ObservationIgnored private var tickTask: Task<Void, Never>?
    @ObservationIgnored private var toastTask: Task<Void, Never>?
    @ObservationIgnored private var otherRingId: String?
    @ObservationIgnored private var heldMic: Int?
    @ObservationIgnored private var declineSocket: URL?
    @ObservationIgnored private var declinedEarly: [String: Date] = [:]
    @ObservationIgnored weak var system: CallSystem?
    @ObservationIgnored private var announced: Date?
    @ObservationIgnored private var departureTask: Task<Void, Never>?

    init(line: MeetingLine) {
        self.line = line
        declineSocket = line.socket
        line.machine.client = CallController.clientDescription()
        line.userSpeaking = { [weak self] in self?.capture?.pipeline.inSpeech ?? false }
        line.onEffects = { [weak self] effects in self?.render(effects) }
        line.onPresentation = { [weak self] frame in
            guard let self else { return }
            switch frame {
            case .callDemo(let packet):
                self.localDemos.receive(packet)
            case .callPresentation(let change):
                if let request = self.presentations.receive(change) { self.line.send(request) }
                self.localDemos.update(self.presentations, line: self.line)
            default:
                break
            }
        }
        line.onSnapshot = { [weak self] in
            guard let self else { return }
            self.engine.setSpeechRate(self.line.state.speechRate)
        }
        engine.onBlock = { [weak self] block in
            self?.process(block)
        }
        engine.onPlaybackIdle = { [weak self] in
            guard let self else { return }
            self.apply(self.line.machine.playbackIdle())
        }
        engine.onDiag = { [weak self] event, detail in
            guard let self else { return }
            self.apply(self.line.machine.diag(event, detail))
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
            self.apply(self.line.machine.micFailed(token: self.line.machine.micToken, problem: problem))
        }
        engine.onFailed = { [weak self] problem in
            self?.engineFailed(problem)
        }
    }

    var playbackLevel: Double { engine.playbackLevel }

    var knownCalls: [String: CallView] { line.machine.calls }

    var hasPendingDeclines: Bool { line.hasPendingDeclines }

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
        line.machine.liveCall(agentId: agentId)
    }

    func browse(_ url: URL, servers: [EnvironmentChoice]) {
        line.browse(url, servers: servers)
        sync()
    }

    func press(_ tile: RoomTile) {
        guard tile.press else { return }
        apply(line.machine.press(key: tile.key, name: tile.name, to: tile.to, now: Date()))
    }

    func start(agentId: String) {
        minimized = false
        apply(line.machine.start(agentId: agentId, now: Date()))
    }

    func accept(_ call: CallView, on origin: URL) {
        guard line.isRinging(call, on: origin), !isDeclined(call.id) else { return }
        if system?.requestAnswer(call.id) == true { return }
        minimized = false
        apply(line.machine.accept(call, now: Date()))
    }

    func rejoin(_ call: CallView) {
        minimized = false
        apply(line.machine.rejoin(call, now: Date()))
    }

    func decline(_ call: CallView, on origin: URL) {
        guard line.isRinging(call, on: origin) else { return }
        declined.insert(call.id)
        if system?.requestEnd(call.id) == true {
            sync()
            return
        }
        apply(line.machine.decline(call))
    }

    func endRemote(_ call: CallView) {
        apply(line.machine.endRemote(call))
    }

    func end() {
        if let callId = session?.callId ?? session?.legs.last, system?.requestEnd(callId) == true { return }
        apply(line.machine.hangUp(now: Date()))
    }

    func endAndAnswer(_ call: CallView, on origin: URL) {
        guard line.isRinging(call, on: origin), !isDeclined(call.id) else { return }
        if system?.requestAnswer(call.id) == true { return }
        minimized = false
        line.endAndAnswer(call)
    }

    func toggleMute() {
        guard let session else { return }
        if let callId = session.callId ?? session.legs.last, system?.requestMute(callId, muted: !session.muted) == true { return }
        systemMuted(!session.muted)
    }

    @discardableResult
    func systemAnswered(callId: String, agentId: String, on socket: URL) -> Bool {
        guard line.answer(callId: callId, agentId: agentId, on: socket) else { return false }
        minimized = false
        return true
    }

    func systemDeclined(callId: String, on socket: URL) {
        if line.socket == socket {
            declined.insert(callId)
            declinedEarly[callId] = Date()
        }
        line.decline(callId: callId, on: socket)
    }

    func isDeclined(_ callId: String) -> Bool {
        declined.contains(callId) || declinedEarly[callId] != nil
    }

    func systemEnded(_ call: SystemCall) {
        guard call.owns(session, on: line.socket) else { return }
        apply(line.machine.hangUp(now: Date()))
    }

    func systemMuted(_ muted: Bool) {
        apply(line.machine.setMuted(muted, ending: capture, uptime: ProcessInfo.processInfo.systemUptime))
    }

    func systemAudioActivated() {
        guard let token = heldMic else { return }
        heldMic = nil
        guard token == line.machine.micToken, session != nil else { return }
        apply(line.machine.diag("mic-held", "CallKit audio active"))
        startEngine(token)
    }

    func systemChanged() {
        sync()
    }

    func retryMic() {
        apply(line.machine.retryMic())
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
        chatRequest = ChatRequest(agentId: session.agentId, socket: line.socket)
    }

    func replyWithMessage(_ call: CallView, text: String, on origin: URL) {
        guard incoming?.id == call.id, line.isRinging(call, on: origin) else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            line.sendText(agentId: call.agentId, text: trimmed)
        }
        decline(call, on: origin)
        chatRequest = ChatRequest(agentId: call.agentId, socket: origin)
    }

    func sendVoiceMessage(agentId: String, mime: String, data: Data, questionId: String?, replyTo: Int?) {
        line.sendVoice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyTo)
    }

    func dismissToast() {
        toast = nil
    }

    func selectDrawing(_ message: JSONValue, for presentation: LivePresentation) {
        guard let request = presentations.selectDrawing(message, for: presentation) else { return }
        line.send(request)
    }

    func controlPresentation(_ action: PresentationAction, for presentation: LivePresentation) {
        guard let request = presentations.control(action, for: presentation) else { return }
        line.send(request)
    }

    @discardableResult
    func sendDemoInput(_ input: DemoInput, epoch: Int, for presentation: LivePresentation) -> Bool {
        guard !line.machine.presentationSwitchPending,
              let request = presentations.input(input, epoch: epoch, for: presentation) else { return false }
        line.send(request)
        return true
    }

    private func apply(_ effects: [CallEffect]) {
        line.submit(effects)
    }

    private func render(_ effects: [CallEffect]) {
        for effect in effects {
            switch effect {
            case .send, .sendVoice, .switchServer, .returnHome, .arrived:
                break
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
            case .awaitDeparture(let deadline):
                awaitDeparture(deadline)
            case .clearToast(let text):
                if toast?.text == text { toast = nil }
            }
        }
        sync()
    }

    private func awaitDeparture(_ deadline: Date) {
        departureTask?.cancel()
        departureTask = Task { [weak self] in
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow) + 0.05
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard let self, !Task.isCancelled else { return }
            self.apply(self.line.machine.departureDue(now: Date()))
        }
    }

    private func sync() {
        if declineSocket != line.socket {
            declineSocket = line.socket
            declined.removeAll()
            declinedEarly.removeAll()
        }
        let wasActive = session != nil
        if session != line.machine.session { session = line.machine.session }
        if let request = presentations.bind(line.machine.presentationRoute, switching: line.machine.presentationSwitchPending) { line.send(request) }
        localDemos.update(presentations, line: line)
        if let transfer = line.machine.session?.transfer, let shown = transfer.shownAt, shown != announced {
            announced = shown
            AccessibilityNotification.Announcement(transfer.spoken).post()
        }
        let pressed: String? = line.machine.press?.key
        if pressed != pending { pending = pressed }
        if phase != line.machine.phase { phase = line.machine.phase }
        let ring = line.machine.ringing
        if ring != ringing { ringing = ring }
        let live = Set(ring.map(\.id))
        let now = Date()
        for (callId, at) in declinedEarly {
            if live.contains(callId) {
                if !declined.contains(callId) { declined.insert(callId) }
            } else if line.machine.calls[callId] != nil || now.timeIntervalSince(at) > 120 {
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
            guard let self, !Task.isCancelled, token == self.line.machine.micToken else { return }
            guard granted else {
                self.apply(self.line.machine.diag("mic-failed", "permission=denied"))
                self.apply(self.line.machine.micFailed(token: token, problem: .denied))
                return
            }
            if let callId = self.line.machine.session?.callId, self.system?.audioReady(for: callId) == false {
                self.holdMic(token)
                return
            }
            self.startEngine(token)
        }
    }

    private func holdMic(_ token: Int) {
        heldMic = token
        apply(line.machine.diag("mic-held", "waiting for CallKit audio"))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard let self, self.heldMic == token else { return }
            self.heldMic = nil
            guard token == self.line.machine.micToken, self.session != nil else { return }
            self.apply(self.line.machine.diag("mic-held", "no CallKit audio after 3 s, starting anyway"))
            self.startEngine(token)
        }
    }

    private func startEngine(_ token: Int) {
        let startedAt = ProcessInfo.processInfo.systemUptime
        let capture = CallCapture(startedAt: startedAt, voice: CallVoiceModel.load())
        capture.setMuted(line.machine.session?.muted ?? false)
        self.capture = capture
        engine.setMuted(line.machine.session?.muted ?? false)
        do {
            try engine.start()
        } catch {
            self.capture = nil
            let problem: MicProblem = AudioDiag.problem(error)
            apply(line.machine.diag("mic-failed", "start \(AudioDiag.error(error)) problem=\(problem.rawValue) ms=\(capture.ms(ProcessInfo.processInfo.systemUptime))"))
            apply(line.machine.micFailed(token: token, problem: problem))
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        capture.captureStarted(inputRate: engine.inputRate, now: now)
        capture.setRoute(AudioSession.routeDescription)
        speaker = engine.outputIsSpeaker
        apply(line.machine.diag("mic-open", "ms=\(capture.ms(now)) \(engine.summary)"))
        apply(line.machine.diag("capture", "processor=AVAudioEngine ms=\(capture.ms(now))"))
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
        let token = line.machine.micToken
        let events = capture.push(block.samples, rate: block.rate, guard: engine.echoGuard, now: ProcessInfo.processInfo.systemUptime)
        for event in events {
            guard self.capture === capture else { return }
            switch event {
            case .firstFrame:
                apply(line.machine.micOpened(token: token))
            case .level(let level):
                micLevel = level
            case .speechMaybe:
                apply(line.machine.speechMaybe(playing: engine.isPlaying))
            case .speechGone:
                apply(line.machine.speechGone())
            case .speechStart:
                apply(line.machine.speechStarted(playing: engine.isPlaying))
            case .speechFrames(let samples, let first):
                apply(line.machine.speechFrames(samples, first: first))
            case .utterance(let wav):
                apply(line.machine.utterance(wav, sound: capture.pipeline.phraseSound))
            case .diag(let name, let detail):
                apply(line.machine.diag(name, detail))
            case .stall(let note):
                apply(line.machine.micStalled(token: token, note: note))
            case .noAudio:
                apply(line.machine.micFailed(token: token, problem: .noAudio))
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
        apply(line.machine.micRecovered(token: line.machine.micToken, flowing: flowing))
    }

    private func engineFailed(_ problem: MicProblem) {
        guard session != nil else { return }
        apply(line.machine.micFailed(token: line.machine.micToken, problem: problem))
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
        apply(line.machine.tick(now: Date(), playing: engine.isPlaying, userSpeaking: capture?.pipeline.inSpeech ?? false))
        engine.watch()
        engine.flushPlaybackReport()
        guard let capture, !engine.suspended else { return }
        let token = line.machine.micToken
        for event in capture.watch(now: ProcessInfo.processInfo.systemUptime) {
            switch event {
            case .diag(let name, let detail):
                apply(line.machine.diag(name, detail))
            case .stall(let note):
                apply(line.machine.micStalled(token: token, note: note))
            case .noAudio:
                apply(line.machine.micFailed(token: token, problem: .noAudio))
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
