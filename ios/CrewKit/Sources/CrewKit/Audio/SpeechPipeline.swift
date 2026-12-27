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
    case speechFrames([[Float]], first: Bool)
    case utterance([Float])
    case diag(event: String, detail: String)
}

public final class SpeechPipeline {
    public let energy = EnergyDetector()
    public let near = NearVoice()
    private let voice: (([Float]) -> Double)?
    public private(set) var speechStarts: Int = 0
    public private(set) var utterances: Int = 0
    public private(set) var misfires: Int = 0
    public private(set) var maxSpeech: Double = 0
    public private(set) var guarded: Bool = false
    public private(set) var inSpeech: Bool = false
    public private(set) var phraseSound: PhraseSound? = nil
    private let segmenter = Segmenter(.normal)
    private var streamed: Int = 0
    private var report = HearingReport()

    public init(voice: (([Float]) -> Double)? = nil) {
        self.voice = voice
    }

    public var detector: String { voice == nil ? "energy" : "silero" }

    public var speaking: Bool { segmenter.speaking }

    public func reset() {
        segmenter.reset()
        inSpeech = false
        streamed = 0
    }

    public func finish() -> [PipelineEvent] {
        segmenter.end().map { handle([$0]) } ?? []
    }

    public func feed(_ frame: [Float], guard echo: EchoGuard) -> [PipelineEvent] {
        let db = AudioLevel.frameDb(frame)
        let voiced = voice?(frame)
        var probability = energy.process(db: db, playing: echo.any, barDb: voiced == nil ? -.infinity : near.barDb)
        if let voiced, segmenter.speaking, !inSpeech, near.continues(db: db, probability: voiced) { probability = 1 }
        if echo.any != guarded {
            guarded = echo.any
            segmenter.setOptions(guarded ? .whilePlaying : .normal)
        }
        if probability > maxSpeech { maxSpeech = probability }
        let allowed = guarded ? voiced.map { near.interrupts(db: db, probability: $0) } ?? true : true
        var out = handle(segmenter.push(frame, probability: probability, sign: voiced.map { near.sign($0) } ?? .assumed, allowed: allowed))
        if let voiced { learn(db: db, probability: voiced, loud: probability >= SegmenterOptions.normal.positiveSpeechThreshold) }
        if let detail = report.take(starts: speechStarts, utterances: utterances, misfires: misfires) {
            out.append(.diag(event: "hearing", detail: "\(detail) \(levels)"))
        }
        if inSpeech {
            let held = segmenter.heldCount
            if held > streamed {
                out.append(.speechFrames(segmenter.heldFrames(from: streamed), first: streamed == 0))
                streamed = held
            }
        }
        return out
    }

    public var levels: String {
        let floor = String(format: "%.1f", energy.floorDb)
        if voice == nil { return "floor=\(floor)dB detector=\(detector)" }
        let known = near.voiceDb.map { String(format: "%.0fdB", $0) } ?? "unknown"
        let background = String(format: "%.0f", near.backgroundDb)
        let bar = String(format: "%.0f", max(near.barDb, energy.speechDb(playing: guarded)))
        return "floor=\(floor)dB background=\(background)dB voice=\(known) bar=\(bar)dB voices=\(String(format: "%.2f", near.chatter)) detector=\(detector)"
    }

    private func learn(db: Double, probability: Double, loud: Bool) {
        near.learn(db: db, probability: probability, loud: loud, speaking: segmenter.speaking, inPhrase: inSpeech, playing: guarded)
        report.note(db: db, probability: probability, heldBack: !segmenter.speaking && db >= energy.speechDb(playing: guarded), noisy: near.noisy)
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
                streamed = 0
                utterances += 1
                phraseSound = voice == nil ? nil : near.phraseSound
                if utterances <= 3 {
                    let seconds = String(format: "%.1f", Double(audio.count) / Double(SpeechAudio.sampleRate))
                    out.append(.diag(event: "utterance", detail: "n=\(utterances) seconds=\(seconds) detector=\(detector) guarded=\(guarded)"))
                }
                out.append(.utterance(audio))
            case .misfire:
                inSpeech = false
                streamed = 0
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
