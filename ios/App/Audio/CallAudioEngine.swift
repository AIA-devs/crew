import AVFoundation
import CrewKit
import Foundation
import UIKit

struct CaptureBlock: Sendable {
    let samples: [Float]
    let rate: Double
}

enum CallAudioError: Error {
    case noInput
    case noEngine
}

final class AudioLevelMeter: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Double = 0

    var value: Double {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func set(_ value: Double) {
        lock.lock()
        stored = value
        lock.unlock()
    }
}

enum AudioTaps {
    static func capture(_ sink: AsyncStream<CaptureBlock>.Continuation) -> AVAudioNodeTapBlock {
        return { buffer, _ in
            guard let channels = buffer.floatChannelData else { return }
            let count = Int(buffer.frameLength)
            guard count > 0 else { return }
            let samples = Array(UnsafeBufferPointer(start: UnsafePointer(channels[0]), count: count))
            sink.yield(CaptureBlock(samples: samples, rate: buffer.format.sampleRate))
        }
    }

    static func meter(_ meter: AudioLevelMeter) -> AVAudioNodeTapBlock {
        return { buffer, _ in
            guard let channels = buffer.floatChannelData else { return }
            let count = Int(buffer.frameLength)
            guard count > 0 else { return }
            let samples = Array(UnsafeBufferPointer(start: UnsafePointer(channels[0]), count: count))
            meter.set(AudioLevel.playbackLevel(rms: AudioLevel.rms(samples)))
        }
    }

    static func finished(_ sink: AsyncStream<Int>.Continuation, token: Int) -> @Sendable (AVAudioPlayerNodeCompletionCallbackType) -> Void {
        return { _ in
            sink.yield(token)
        }
    }
}

@MainActor
final class CallAudioEngine {
    var onBlock: ((CaptureBlock) -> Void)?
    var onPlaybackIdle: (() -> Void)?
    var onDiag: ((String, String) -> Void)?
    var onRoute: (() -> Void)?
    var onResumed: (() -> Void)?
    var onProblem: ((MicProblem) -> Void)?
    var onFailed: ((MicProblem) -> Void)?

    private(set) var running: Bool = false
    private(set) var inputRate: Double = 0
    private(set) var voiceProcessing: Bool = false
    let playbackMeter = AudioLevelMeter()

    private var active: Bool = false
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var stretch: AVAudioUnitTimePitch?
    private var voice: AVAudioMixerNode?
    private var tones: AVAudioPlayerNode?
    private var tapFormat: AVAudioFormat?
    private var queue = PlaybackQueue()
    private var echo = EchoGuardState()
    private var buffers: [Int: AVAudioPCMBuffer] = [:]
    private var deferred: [Int] = []
    private var holdTask: Task<Void, Never>?
    private var speechRate: Double = SpeechRate.min
    private var introRequestedAt: TimeInterval?
    private var introSounding: Bool = false
    private var introTask: Task<Void, Never>?
    private lazy var introBuffer: AVAudioPCMBuffer? = AudioDecoding.make(Tones.callIntro(sampleRate: Int(AudioDecoding.playbackFormat.sampleRate)))
    private var captureTask: Task<Void, Never>?
    private var blockSink: AsyncStream<CaptureBlock>.Continuation?
    private var finishedTask: Task<Void, Never>?
    private var finishedSink: AsyncStream<Int>.Continuation?
    private var engineObserver: NSObjectProtocol?
    private var sessionObservers: [NSObjectProtocol] = []
    private var muted: Bool = false
    private var speakerPreferred: Bool = true
    private var recovery = AudioRecovery()
    private var interruption = AudioInterruption()
    private var checkTask: Task<Void, Never>?
    private var cardTask: Task<Void, Never>?
    private var lastError: Error?
    private var mediaLost: Bool = false

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    var echoGuard: EchoGuard { echo.current(now: now) }

    var isPlaying: Bool { queue.busy }

    var suspended: Bool { interruption.interrupted }

    var summary: String {
        let input: String = tapFormat.map { AudioDiag.format($0) } ?? "-"
        let output: String = engine.map { AudioDiag.format($0.outputNode.outputFormat(forBus: 0)) } ?? "-"
        return "rate=\(Int(inputRate)) vp=\(voiceProcessing) in=\(input) out=\(output) \(AudioDiag.session) \(AudioSession.routeDescription)"
    }

    func start() throws {
        reset()
        active = true
        observeSession()
        let notes: [String]
        do {
            notes = try AudioSession.activate(.call, speaker: speakerPreferred)
        } catch {
            onDiag?("audio-session-failed", "\(AudioDiag.error(error)) \(AudioDiag.session) \(AudioSession.routeDescription)")
            stop()
            throw error
        }
        for note in notes {
            onDiag?("audio-session-note", note)
        }
        do {
            try build(voiceProcessing: true, reason: "start")
        } catch {
            guard voiceProcessing, AudioFailure.retriesWithoutVoiceProcessing(code: AudioDiag.nsError(error).code) else {
                stop()
                throw error
            }
            do {
                try build(voiceProcessing: false, reason: "start-novp")
            } catch {
                stop()
                throw error
            }
        }
        running = true
        if let requested = introRequestedAt {
            introRequestedAt = nil
            if now - requested < Tones.ringbackSeconds { startIntro() }
        }
    }

    func stop() {
        reset()
        introRequestedAt = nil
        AudioSession.deactivate(.call)
    }

    func setSpeechRate(_ rate: Double) {
        let clamped: Double = SpeechRate.clamp(rate)
        guard clamped != speechRate else { return }
        speechRate = clamped
        queue.rate = clamped
        stretch?.rate = Float(clamped)
        stretch?.bypass = clamped <= SpeechRate.min
    }

    func duck(_ on: Bool) {
        queue.duck(on)
        applyGain()
    }

    func playIntro() {
        if running {
            introRequestedAt = nil
            startIntro()
        } else {
            introRequestedAt = now
        }
    }

    func resetSpeaker() {
        speakerPreferred = true
    }

    var outputIsSpeaker: Bool {
        AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
    }

    func setSpeaker(_ on: Bool) -> Bool {
        speakerPreferred = on
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: AudioSession.callOptions(speaker: on))
            try session.overrideOutputAudioPort(on ? .speaker : .none)
        } catch {
            onDiag?("speaker-failed", "on=\(on) \(AudioDiag.error(error)) \(AudioSession.routeDescription)")
            return outputIsSpeaker
        }
        return on
    }

    func setMuted(_ muted: Bool) {
        self.muted = muted
        if let engine, voiceProcessing {
            engine.inputNode.isVoiceProcessingInputMuted = muted
        }
    }

    func play(_ data: Data, header: CallAudioHeader, greeting: Bool) {
        guard let token = queue.enqueue(seq: header.seq, greeting: greeting) else { return }
        signal()
        let buffer = AudioDecoding.buffer(data, mime: header.mime)
        if let buffer { buffers[token] = buffer }
        let duration: TimeInterval? = buffer.map { Double($0.frameLength) / $0.format.sampleRate }
        for start in queue.decoded(token: token, duration: duration, now: now) {
            schedule(start.token)
        }
        settle()
    }

    func stopPlayback() {
        let hadSources = !queue.playingTokens.isEmpty
        queue.stopAll()
        buffers.removeAll()
        deferred = []
        holdTask?.cancel()
        holdTask = nil
        applyGain()
        if let player {
            player.stop()
            stretch?.reset()
            if running, engine?.isRunning == true { player.play() }
        }
        playbackMeter.set(0)
        if hadSources { settle() } else { signal() }
    }

    func resetPlayback() {
        stopPlayback()
        queue.reset()
    }

    private func schedule(_ token: Int) {
        if !deferred.isEmpty || queue.isHeld(now: now) {
            deferred.append(token)
            waitForHold()
            return
        }
        guard let player, let buffer = buffers.removeValue(forKey: token), let sink = finishedSink else {
            queue.ended(token: token)
            return
        }
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack, completionHandler: AudioTaps.finished(sink, token: token))
        if !player.isPlaying, engine?.isRunning == true { player.play() }
    }

    private func waitForHold() {
        guard holdTask == nil else { return }
        let wait: TimeInterval = max(0, queue.heldUntil - now)
        holdTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.releaseHold()
        }
    }

    private func releaseHold() {
        holdTask = nil
        let tokens = deferred
        deferred = []
        for token in tokens where queue.playingTokens.contains(token) {
            schedule(token)
        }
        settle()
    }

    private func startIntro() {
        guard let tones, let buffer = introBuffer else { return }
        tones.scheduleBuffer(buffer, completionHandler: nil)
        if !tones.isPlaying, engine?.isRunning == true { tones.play() }
        queue.hold(until: now + Tones.introSeconds)
        introSounding = true
        signal()
        let seconds: TimeInterval = Double(buffer.frameLength) / buffer.format.sampleRate
        introTask?.cancel()
        introTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.introEnded()
        }
    }

    private func introEnded() {
        introTask = nil
        introSounding = false
        signal()
    }

    private func applyGain() {
        voice?.outputVolume = Float(queue.gain)
    }

    private func ended(_ token: Int) {
        guard queue.playingTokens.contains(token) else { return }
        queue.ended(token: token)
        settle()
    }

    private func signal() {
        echo.setPlaying(queue.loud, now: now)
        echo.setSounding(queue.busy || introSounding, now: now)
    }

    private func settle() {
        signal()
        if !queue.busy {
            playbackMeter.set(0)
            onPlaybackIdle?()
        }
    }

    func watch() {
        guard active, running, !mediaLost, !interruption.interrupted, !recovery.waiting, let engine, !engine.isRunning else { return }
        noteChange(.stopped)
    }

    private func reset() {
        active = false
        checkTask?.cancel()
        checkTask = nil
        cardTask?.cancel()
        cardTask = nil
        removeSessionObservers()
        stopPlayback()
        teardownEngine(orphaned: false)
        running = false
        recovery = AudioRecovery()
        interruption = AudioInterruption()
        lastError = nil
        mediaLost = false
    }

    private func build(voiceProcessing wanted: Bool, reason: String) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        voiceProcessing = false
        if wanted {
            do {
                try input.setVoiceProcessingEnabled(true)
                voiceProcessing = true
            } catch {
                onDiag?("vp-failed", "\(reason) \(AudioDiag.error(error)) \(AudioDiag.session) \(AudioSession.routeDescription)")
            }
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            onDiag?("engine-start-failed", "\(reason) no-input in=\(AudioDiag.format(format)) vp=\(voiceProcessing) \(AudioDiag.session) \(AudioSession.routeDescription)")
            if voiceProcessing { try? input.setVoiceProcessingEnabled(false) }
            throw CallAudioError.noInput
        }
        let playback: AVAudioFormat = AudioDecoding.playbackFormat
        let player = AVAudioPlayerNode()
        let stretch = AVAudioUnitTimePitch()
        let voice = AVAudioMixerNode()
        let tones = AVAudioPlayerNode()
        engine.attach(player)
        engine.attach(stretch)
        engine.attach(voice)
        engine.attach(tones)
        engine.connect(player, to: stretch, format: playback)
        engine.connect(stretch, to: voice, format: playback)
        engine.connect(voice, to: engine.mainMixerNode, format: playback)
        engine.connect(tones, to: engine.mainMixerNode, format: playback)
        stretch.rate = Float(speechRate)
        stretch.bypass = speechRate <= SpeechRate.min
        voice.outputVolume = Float(queue.gain)
        let (blocks, blockSink) = AsyncStream.makeStream(of: CaptureBlock.self, bufferingPolicy: .bufferingNewest(400))
        input.installTap(onBus: 0, bufferSize: 1024, format: nil, block: AudioTaps.capture(blockSink))
        voice.installTap(onBus: 0, bufferSize: 1024, format: nil, block: AudioTaps.meter(playbackMeter))
        let (finished, finishedSink) = AsyncStream.makeStream(of: Int.self, bufferingPolicy: .unbounded)
        let observer = observe(engine)
        engine.prepare()
        do {
            try engine.start()
        } catch {
            NotificationCenter.default.removeObserver(observer)
            input.removeTap(onBus: 0)
            voice.removeTap(onBus: 0)
            blockSink.finish()
            finishedSink.finish()
            engine.stop()
            let output: String = AudioDiag.format(engine.outputNode.outputFormat(forBus: 0))
            if voiceProcessing { try? input.setVoiceProcessingEnabled(false) }
            onDiag?("engine-start-failed", "\(reason) \(AudioDiag.error(error)) vp=\(voiceProcessing) in=\(AudioDiag.format(format)) out=\(output) \(AudioDiag.session) \(AudioSession.routeDescription)")
            throw error
        }
        if voiceProcessing && muted { input.isVoiceProcessingInputMuted = true }
        player.play()
        tones.play()
        self.engine = engine
        self.player = player
        self.stretch = stretch
        self.voice = voice
        self.tones = tones
        self.tapFormat = format
        self.inputRate = format.sampleRate
        self.blockSink = blockSink
        self.finishedSink = finishedSink
        self.engineObserver = observer
        captureTask = Task { [weak self] in
            for await block in blocks {
                self?.onBlock?(block)
            }
        }
        finishedTask = Task { [weak self] in
            for await token in finished {
                self?.ended(token)
            }
        }
    }

    private func restartEngine() throws {
        guard let engine, let blockSink else { throw CallAudioError.noEngine }
        stopPlayback()
        if engine.isRunning { engine.stop() }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CallAudioError.noInput }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: nil, block: AudioTaps.capture(blockSink))
        engine.prepare()
        try engine.start()
        if voiceProcessing { input.isVoiceProcessingInputMuted = muted }
        player?.play()
        tones?.play()
        tapFormat = format
        inputRate = format.sampleRate
    }

    private func rebuild(voiceProcessing wanted: Bool, orphaned: Bool) throws {
        if orphaned { teardownEngine(orphaned: true) }
        stopPlayback()
        teardownEngine(orphaned: false)
        let notes: [String] = try AudioSession.activate(.call, speaker: speakerPreferred)
        for note in notes {
            onDiag?("audio-session-note", note)
        }
        try build(voiceProcessing: wanted, reason: wanted ? "rebuild" : "rebuild-novp")
    }

    private func teardownEngine(orphaned: Bool) {
        if let engineObserver {
            NotificationCenter.default.removeObserver(engineObserver)
        }
        engineObserver = nil
        captureTask?.cancel()
        captureTask = nil
        blockSink?.finish()
        blockSink = nil
        finishedTask?.cancel()
        finishedTask = nil
        finishedSink?.finish()
        finishedSink = nil
        introTask?.cancel()
        introTask = nil
        if introSounding {
            introSounding = false
            signal()
        }
        if let engine, !orphaned {
            engine.inputNode.removeTap(onBus: 0)
            voice?.removeTap(onBus: 0)
            player?.stop()
            tones?.stop()
            engine.stop()
            if voiceProcessing {
                try? engine.inputNode.setVoiceProcessingEnabled(false)
            }
        }
        engine = nil
        player = nil
        stretch = nil
        voice = nil
        tones = nil
        tapFormat = nil
        buffers.removeAll()
    }

    private func observe(_ engine: AVAudioEngine) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.noteChange(.configuration)
            }
        }
    }

    private func observeSession() {
        guard sessionObservers.isEmpty else { return }
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        sessionObservers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
            let typeValue = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let optionsValue = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
            let reasonValue = note.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt
            let type: AVAudioSession.InterruptionType? = typeValue.flatMap { AVAudioSession.InterruptionType(rawValue: $0) }
            let resume: Bool = AVAudioSession.InterruptionOptions(rawValue: optionsValue ?? 0).contains(.shouldResume)
            let reason: Int? = reasonValue.map { Int($0) }
            MainActor.assumeIsolated {
                if type == .began {
                    self?.interruptionBegan(reason: reason)
                } else if type == .ended {
                    self?.interruptionEnded(shouldResume: resume)
                }
            }
        })
        sessionObservers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] note in
            let reasonValue = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let code: Int = reasonValue.map { Int($0) } ?? -1
            MainActor.assumeIsolated {
                self?.routeChanged(code)
            }
        })
        sessionObservers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereLostNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.mediaServicesLost()
            }
        })
        sessionObservers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.mediaServicesReset()
            }
        })
        sessionObservers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.becameActive()
            }
        })
    }

    private func removeSessionObservers() {
        for observer in sessionObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        sessionObservers = []
    }

    private func routeChanged(_ code: Int) {
        guard active else { return }
        onRoute?()
        noteChange(.route(code))
    }

    private func mediaServicesLost() {
        guard active else { return }
        mediaLost = true
        checkTask?.cancel()
        checkTask = nil
        onDiag?("media-lost", "running=\(running) \(AudioSession.routeDescription)")
    }

    private func mediaServicesReset() {
        guard active else { return }
        mediaLost = false
        noteChange(.mediaReset)
    }

    private func noteChange(_ trigger: AudioTrigger) {
        guard active else { return }
        recovery.note(trigger, now: now)
        scheduleCheck()
    }

    private func scheduleCheck() {
        checkTask?.cancel()
        checkTask = nil
        guard let due = recovery.dueAt else { return }
        let wait: TimeInterval = max(0, due - now)
        checkTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.runCheck()
        }
    }

    private func runCheck() {
        checkTask = nil
        guard active, running, !mediaLost, !interruption.interrupted else { return }
        let reasons: String = recovery.reasons
        let orphaned: Bool = recovery.pending.contains(.mediaReset)
        let wasRunning: Bool = !orphaned && engine?.isRunning == true
        let current: AVAudioFormat? = orphaned ? nil : engine?.inputNode.outputFormat(forBus: 0)
        let changed: Bool = current.map { !AudioDiag.same($0, tapFormat) } ?? false
        let action = recovery.check(running: wasRunning, formatChanged: changed, now: now)
        let input: String = current.map { AudioDiag.format($0) } ?? "-"
        let was: String = tapFormat.map { AudioDiag.format($0) } ?? "-"
        let detail = "reasons=\(reasons) running=\(wasRunning) in=\(input) was=\(was) action=\(action.label) n=\(recovery.total) step=\(recovery.step) \(AudioSession.routeDescription)"
        onDiag?(action == .keep ? "audio-change" : "audio-recover", detail)
        perform(action, reasons: reasons, orphaned: orphaned)
    }

    private func perform(_ action: AudioRecoveryAction, reasons: String, orphaned: Bool) {
        let started: TimeInterval = now
        switch action {
        case .keep:
            return
        case .giveUp:
            giveUp(detail: "reasons=\(reasons) n=\(recovery.total) step=\(recovery.step) \(summary)")
        case .restart:
            do {
                try restartEngine()
            } catch {
                recoveryFailed(action, error: error, reasons: reasons)
                return
            }
            recovered(action, started: started)
        case .rebuild(let wanted):
            do {
                try rebuild(voiceProcessing: wanted, orphaned: orphaned)
            } catch {
                recoveryFailed(action, error: error, reasons: reasons)
                return
            }
            recovered(action, started: started)
        }
    }

    private func recoveryFailed(_ action: AudioRecoveryAction, error: Error, reasons: String) {
        lastError = error
        let held: Bool = AudioDiag.problem(error) == .interrupted
        onDiag?("audio-restart-failed", "\(action.label) \(AudioDiag.error(error)) held=\(held) n=\(recovery.total) step=\(recovery.step) \(summary)")
        if held {
            waitForAudio()
            return
        }
        perform(recovery.failed(now: now), reasons: reasons, orphaned: false)
    }

    private func waitForAudio() {
        guard let deadline = interruption.began(reason: nil, now: now) else { return }
        stopPlayback()
        scheduleCard(deadline)
    }

    private func scheduleCard(_ deadline: TimeInterval) {
        let wait: TimeInterval = max(0, deadline - now)
        cardTask?.cancel()
        cardTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.cardDue()
        }
    }

    private func recovered(_ action: AudioRecoveryAction, started: TimeInterval) {
        lastError = nil
        let ms: Int = Int(((now - started) * 1000).rounded())
        onDiag?("audio-restarted", "\(action.label) ms=\(ms) n=\(recovery.total) step=\(recovery.step) \(summary)")
        onRoute?()
        onResumed?()
    }

    private func giveUp(detail: String) {
        let problem: MicProblem = lastError.map { AudioDiag.problem($0) } ?? .unavailable
        let error: String = lastError.map { AudioDiag.error($0) } ?? "err=-"
        onDiag?("audio-gave-up", "problem=\(problem.rawValue) \(error) \(detail)")
        stop()
        onFailed?(problem)
    }

    private func interruptionBegan(reason: Int?) {
        guard active, running else { return }
        let code: String = reason.map { String($0) } ?? "-"
        let engineRunning: Bool = engine?.isRunning == true
        let deadline: TimeInterval? = interruption.began(reason: reason, now: now)
        onDiag?("interruption-began", "reason=\(code) again=\(deadline == nil) engine=\(engineRunning) app=\(AudioDiag.appState) \(AudioDiag.session) \(AudioSession.routeDescription)")
        guard let deadline else { return }
        stopPlayback()
        scheduleCard(deadline)
    }

    private func cardDue() {
        cardTask = nil
        guard active, interruption.cardDue(now: now) else { return }
        interruption.showCard()
        let code: String = interruption.reason.map { String($0) } ?? "-"
        onDiag?("interruption-card", "ms=\(interruption.ms(now: now)) reason=\(code) app=\(AudioDiag.appState) \(AudioDiag.session) \(AudioSession.routeDescription)")
        onProblem?(.interrupted)
    }

    private func interruptionEnded(shouldResume: Bool) {
        guard active, running else { return }
        let next = interruption.ended(shouldResume: shouldResume, appActive: AudioDiag.appActive, now: now)
        onDiag?("interruption-ended", "resume=\(shouldResume) ms=\(interruption.ms(now: now)) app=\(AudioDiag.appState) next=\(next.rawValue)")
        if next == .now { resume(via: "ended") }
    }

    private func becameActive() {
        guard active, running else { return }
        if interruption.becameActive() == .now {
            resume(via: "active")
            return
        }
        if let engine, !engine.isRunning {
            noteChange(.foreground)
        }
    }

    private func resume(via: String) {
        let started: TimeInterval = now
        let ms: Int = interruption.ms(now: started)
        do {
            try AudioSession.reactivate()
        } catch {
            resumeFailed(via: via, ms: ms, error: error)
            return
        }
        let orphaned: Bool = recovery.pending.contains(.mediaReset)
        checkTask?.cancel()
        checkTask = nil
        recovery.clear()
        do {
            if orphaned || engine == nil {
                try rebuild(voiceProcessing: recovery.voiceProcessing, orphaned: orphaned)
            } else if engine?.isRunning != true {
                try restartEngine()
            }
        } catch {
            if AudioDiag.problem(error) == .interrupted {
                resumeFailed(via: via, ms: ms, error: error)
                return
            }
            let wasShown: Bool = interruption.resumed()
            cardTask?.cancel()
            cardTask = nil
            onDiag?("interruption-resume-failed", "via=\(via) ms=\(ms) restart \(AudioDiag.error(error)) card=\(wasShown) \(summary)")
            let action: AudioRecoveryAction = orphaned ? AudioRecoveryAction.rebuild(voiceProcessing: recovery.voiceProcessing) : AudioRecoveryAction.restart
            recoveryFailed(action, error: error, reasons: "resume")
            return
        }
        cardTask?.cancel()
        cardTask = nil
        lastError = nil
        let wasShown: Bool = interruption.resumed()
        let took: Int = Int(((now - started) * 1000).rounded())
        onDiag?("interruption-resumed", "via=\(via) ms=\(ms) card=\(wasShown) took=\(took) \(summary)")
        onRoute?()
        onResumed?()
    }

    private func resumeFailed(via: String, ms: Int, error: Error) {
        lastError = error
        let showCard: Bool = interruption.resumeFailed(now: now)
        onDiag?("interruption-resume-failed", "via=\(via) ms=\(ms) \(AudioDiag.error(error)) card=\(showCard) \(AudioDiag.session) \(AudioSession.routeDescription)")
        guard showCard else { return }
        cardTask?.cancel()
        cardTask = nil
        onProblem?(.interrupted)
    }
}
