import Foundation

public struct EchoGuard: Hashable, Sendable {
    public var loud: Bool
    public var any: Bool

    public init(loud: Bool, any: Bool) {
        self.loud = loud
        self.any = any
    }

    public static let none = EchoGuard(loud: false, any: false)
}

public struct EchoGuardState: Hashable, Sendable {
    public static let holdSeconds: TimeInterval = 0.3

    private var playing: Bool = false
    private var sounding: Bool = false
    private var loudEndedAt: TimeInterval = -.infinity
    private var soundEndedAt: TimeInterval = -.infinity

    public init() {}

    public mutating func setPlaying(_ active: Bool, now: TimeInterval) {
        if playing && !active { loudEndedAt = now }
        playing = active
    }

    public mutating func setSounding(_ active: Bool, now: TimeInterval) {
        if sounding && !active { soundEndedAt = now }
        sounding = active
    }

    public func current(hold: TimeInterval = EchoGuardState.holdSeconds, now: TimeInterval) -> EchoGuard {
        let loud = playing || now - loudEndedAt < hold
        return EchoGuard(loud: loud, any: loud || sounding || now - soundEndedAt < hold)
    }
}

public enum PipelineEvent: Hashable, Sendable {
    case speechMaybe
    case speechGone
    case speechStart
    case utterance([Float])
    case diag(event: String, detail: String)
}

public final class SpeechPipeline {
    public let detector: String = "energy"
    public let energy = EnergyDetector()
    public private(set) var speechStarts: Int = 0
    public private(set) var utterances: Int = 0
    public private(set) var misfires: Int = 0
    public private(set) var maxSpeech: Double = 0
    public private(set) var guarded: Bool = false
    private let segmenter = Segmenter(.normal)
    private var inSpeech: Bool = false

    public init() {}

    public var speaking: Bool { segmenter.speaking }

    public func reset() {
        segmenter.reset()
        inSpeech = false
    }

    public func feed(_ frame: [Float], guard echo: EchoGuard) -> [PipelineEvent] {
        let probability = energy.process(frame, playing: echo.any)
        if echo.any != guarded {
            guarded = echo.any
            segmenter.setOptions(guarded ? .whilePlaying : .normal)
        }
        if probability > maxSpeech { maxSpeech = probability }
        return handle(segmenter.push(frame, probability: probability))
    }

    private func handle(_ events: [SegmentEvent]) -> [PipelineEvent] {
        var out: [PipelineEvent] = []
        for event in events {
            switch event {
            case .realStart:
                if inSpeech { continue }
                inSpeech = true
                speechStarts += 1
                if speechStarts <= 3 {
                    out.append(.diag(event: "speech-start", detail: "n=\(speechStarts) detector=\(detector) guarded=\(guarded)"))
                }
                out.append(.speechStart)
            case .end(let audio):
                inSpeech = false
                utterances += 1
                if utterances <= 3 {
                    let seconds = String(format: "%.1f", Double(audio.count) / Double(SpeechAudio.sampleRate))
                    out.append(.diag(event: "utterance", detail: "n=\(utterances) seconds=\(seconds) detector=\(detector) guarded=\(guarded)"))
                }
                out.append(.utterance(audio))
            case .misfire:
                inSpeech = false
                misfires += 1
                out.append(.speechGone)
                if misfires <= 3 {
                    out.append(.diag(event: "misfire", detail: "n=\(misfires) detector=\(detector)"))
                }
            case .start:
                out.append(.speechMaybe)
            }
        }
        return out
    }
}
