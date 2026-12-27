import Foundation

public final class CallCapture {
    public enum Event: Hashable, Sendable {
        case firstFrame
        case level(Double)
        case speechMaybe
        case speechGone
        case speechStart
        case speechFrames([Float], first: Bool)
        case utterance(Data)
        case diag(event: String, detail: String)
        case stall(String)
        case noAudio
    }

    public static let stallSeconds: TimeInterval = 2.5
    public static let noAudioSeconds: TimeInterval = 8
    public static let levelReportSeconds: TimeInterval = 8

    public let pipeline: SpeechPipeline
    public private(set) var frames: Int = 0
    public private(set) var maxLevel: Double = 0
    public private(set) var inputRate: Double = 0
    public private(set) var muted: Bool = false
    private let startedAt: TimeInterval
    private var captureAt: TimeInterval?
    private var firstFrameAt: TimeInterval?
    private var reported: Bool = false
    private var stalled: Bool = false
    private var failed: Bool = false
    private var downsampler: Downsampler?
    private var route: String?

    public init(startedAt: TimeInterval, voice: (([Float]) -> Double)? = nil) {
        self.startedAt = startedAt
        pipeline = SpeechPipeline(voice: voice)
    }

    public func ms(_ now: TimeInterval) -> Int {
        Int(((now - startedAt) * 1000).rounded())
    }

    public func captureStarted(inputRate: Double, now: TimeInterval) {
        if captureAt == nil { captureAt = now }
        setInputRate(inputRate)
    }

    public func rearm(now: TimeInterval) {
        guard frames == 0, !failed, captureAt != nil else { return }
        captureAt = now
        stalled = false
    }

    public func setInputRate(_ rate: Double) {
        guard rate > 0, rate != inputRate else { return }
        inputRate = rate
        downsampler = Downsampler(inputRate: rate)
    }

    public func setRoute(_ route: String) {
        if let known = self.route, known != route { pipeline.near.reset() }
        self.route = route
    }

    public func finish(now: TimeInterval) -> [Event] {
        pipeline.finish().map { event($0, now: now) }
    }

    public func setMuted(_ muted: Bool) {
        self.muted = muted
        if muted { pipeline.reset() }
    }

    public func push(_ samples: [Float], rate: Double, guard echo: EchoGuard, now: TimeInterval) -> [Event] {
        setInputRate(rate)
        guard let downsampler else { return [] }
        var events: [Event] = []
        for frame in downsampler.push(samples) {
            events.append(contentsOf: onFrame(frame, guard: echo, now: now))
        }
        if let firstFrameAt, !reported, now - firstFrameAt >= CallCapture.levelReportSeconds {
            reported = true
            events.append(.diag(event: "levels", detail: levels(now)))
        }
        return events
    }

    public func watch(now: TimeInterval) -> [Event] {
        guard frames == 0, !failed, let captureAt else { return [] }
        let waited = now - captureAt
        if waited >= CallCapture.noAudioSeconds {
            failed = true
            return [.diag(event: "mic-failed", detail: "NoAudio ms=\(ms(now))"), .noAudio]
        }
        if waited >= CallCapture.stallSeconds && !stalled {
            stalled = true
            let left = Int((CallCapture.noAudioSeconds - waited).rounded(.up))
            return [
                .diag(event: "stall", detail: "no-audio ms=\(ms(now)) leftMs=\(left * 1000)"),
                .stall("No sound from the microphone. Check it isn’t muted. Waiting \(max(1, left)) s more."),
            ]
        }
        return []
    }

    public func levels(_ now: TimeInterval) -> String {
        return "frames=\(frames) maxLevel=\(String(format: "%.3f", maxLevel)) maxSpeech=\(String(format: "%.2f", pipeline.maxSpeech)) \(pipeline.levels) starts=\(pipeline.speechStarts) utterances=\(pipeline.utterances) misfires=\(pipeline.misfires) rate=\(Int(inputRate)) muted=\(muted) ms=\(ms(now))"
    }

    private func onFrame(_ frame: [Float], guard echo: EchoGuard, now: TimeInterval) -> [Event] {
        var events: [Event] = []
        frames += 1
        if frames == 1 {
            firstFrameAt = now
            events.append(.diag(event: "first-frame", detail: "ms=\(ms(now)) rate=\(Int(inputRate)) detector=\(pipeline.detector)"))
            events.append(.diag(event: "detector", detail: "\(pipeline.detector) reason=\(pipeline.detector == "energy" ? "no-model" : "ios") ms=\(ms(now))"))
            events.append(.firstFrame)
        }
        let current = muted ? 0 : AudioLevel.micLevel(frame)
        if current > maxLevel { maxLevel = current }
        events.append(.level(current))
        if muted { return events }
        for heard in pipeline.feed(frame, guard: echo) {
            events.append(event(heard, now: now))
        }
        return events
    }

    private func event(_ heard: PipelineEvent, now: TimeInterval) -> Event {
        switch heard {
        case .speechMaybe: return .speechMaybe
        case .speechGone: return .speechGone
        case .speechStart: return .speechStart
        case .speechFrames(let frames, let first): return .speechFrames(frames.flatMap { $0 }, first: first)
        case .utterance(let audio): return .utterance(Wav.encode(audio))
        case .diag(let name, let detail): return .diag(event: name, detail: "\(detail) ms=\(ms(now))")
        }
    }
}
