import AVFoundation
import CrewKit
import Foundation

struct CaptureBlock: Sendable {
    let samples: [Float]
    let rate: Double
}

enum CallAudioError: Error {
    case noInput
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
    var onRestart: ((String) -> Void)?
    var onInterruption: ((Bool, Bool) -> Void)?

    private(set) var running: Bool = false
    private(set) var inputRate: Double = 0
    private(set) var voiceProcessing: Bool = false
    let playbackMeter = AudioLevelMeter()

    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var stretch: AVAudioUnitTimePitch?
    private var voice: AVAudioMixerNode?
    private var tones: AVAudioPlayerNode?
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
    private var finishedTask: Task<Void, Never>?
    private var finishedSink: AsyncStream<Int>.Continuation?
    private var observers: [NSObjectProtocol] = []
    private var muted: Bool = false
    private var speakerPreferred: Bool = true
    private var restarts: [TimeInterval] = []

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    var echoGuard: EchoGuard { echo.current(now: now) }

    var isPlaying: Bool { queue.busy }

    func start() throws {
        stopPlayback()
        teardownEngine()
        running = false
        try AudioSession.activate(.call, speaker: speakerPreferred)
        let engine = AVAudioEngine()
        let input = engine.inputNode
        do {
            try input.setVoiceProcessingEnabled(true)
            voiceProcessing = true
        } catch {
            voiceProcessing = false
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CallAudioError.noInput }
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
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: AudioTaps.capture(blockSink))
        voice.installTap(onBus: 0, bufferSize: 1024, format: nil, block: AudioTaps.meter(playbackMeter))
        let (finished, finishedSink) = AsyncStream.makeStream(of: Int.self, bufferingPolicy: .unbounded)
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            voice.removeTap(onBus: 0)
            blockSink.finish()
            finishedSink.finish()
            throw error
        }
        if muted && voiceProcessing { input.isVoiceProcessingInputMuted = true }
        player.play()
        tones.play()
        self.engine = engine
        self.player = player
        self.stretch = stretch
        self.voice = voice
        self.tones = tones
        self.inputRate = format.sampleRate
        self.finishedSink = finishedSink
        running = true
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
        observe(engine)
        if let requested = introRequestedAt {
            introRequestedAt = nil
            if now - requested < Tones.ringbackSeconds { startIntro() }
        }
    }

    func stop() {
        stopPlayback()
        teardownEngine()
        running = false
        restarts = []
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

    private func teardownEngine() {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers = []
        captureTask?.cancel()
        captureTask = nil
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
        if let engine {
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
        buffers.removeAll()
    }

    private func observe(_ engine: AVAudioEngine) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.restart(reason: "config-change")
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap { AVAudioSession.InterruptionType(rawValue: $0) }
            let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map { AVAudioSession.InterruptionOptions(rawValue: $0) } ?? []
            let began = type == .began
            let resume = options.contains(.shouldResume)
            MainActor.assumeIsolated {
                self?.interrupted(began: began, shouldResume: resume)
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.restart(reason: "media-reset")
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
            let code = reason.map { Int($0.rawValue) } ?? -1
            MainActor.assumeIsolated {
                self?.routeChanged(code)
            }
        })
    }

    private func restart(reason: String) {
        guard running else { return }
        let time = now
        restarts = restarts.filter { time - $0 < 10 } + [time]
        guard restarts.count <= 5 else {
            restarts = []
            stopPlayback()
            teardownEngine()
            running = false
            onInterruption?(true, false)
            return
        }
        stopPlayback()
        do {
            try start()
            onRestart?("\(reason) rate=\(Int(inputRate)) vp=\(voiceProcessing) \(AudioSession.routeDescription)")
        } catch {
            running = false
            onInterruption?(true, false)
        }
    }

    private func routeChanged(_ code: Int) {
        guard running else { return }
        onRestart?("route reason=\(code) \(AudioSession.routeDescription)")
        if let engine, !engine.isRunning {
            restart(reason: "route-stopped")
        }
    }

    private func interrupted(began: Bool, shouldResume: Bool) {
        if began {
            stopPlayback()
            onInterruption?(true, false)
        } else {
            onInterruption?(false, shouldResume)
        }
    }
}
