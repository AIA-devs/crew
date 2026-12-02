import Foundation

public struct SegmenterOptions: Hashable, Sendable {
    public var positiveSpeechThreshold: Double
    public var negativeSpeechThreshold: Double
    public var minSpeechMs: Double
    public var redemptionMs: Double
    public var preSpeechPadMs: Double
    public var maxSpeechMs: Double

    public init(positiveSpeechThreshold: Double, negativeSpeechThreshold: Double, minSpeechMs: Double, redemptionMs: Double = 1100, preSpeechPadMs: Double = 400, maxSpeechMs: Double = 60_000) {
        self.positiveSpeechThreshold = positiveSpeechThreshold
        self.negativeSpeechThreshold = negativeSpeechThreshold
        self.minSpeechMs = minSpeechMs
        self.redemptionMs = redemptionMs
        self.preSpeechPadMs = preSpeechPadMs
        self.maxSpeechMs = maxSpeechMs
    }

    public static let normal = SegmenterOptions(positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, redemptionMs: 600)
    public static let whilePlaying = SegmenterOptions(positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.35, minSpeechMs: 250, redemptionMs: 600)
}

public enum SegmentEvent: Hashable, Sendable {
    case start
    case realStart
    case end([Float])
    case misfire

    public var name: String {
        switch self {
        case .start: return "start"
        case .realStart: return "real-start"
        case .end: return "end"
        case .misfire: return "misfire"
        }
    }
}

public struct HeldFrame: Hashable, Sendable {
    public var frame: [Float]
    public var probability: Double
}

public final class Segmenter {
    public private(set) var options: SegmenterOptions
    public private(set) var speaking: Bool = false
    private var buffer: [(frame: [Float], probability: Double, speech: Bool)] = []
    private var speechFrames: Int = 0
    private var redemption: Int = 0
    private var realStarted: Bool = false

    public init(_ options: SegmenterOptions) {
        self.options = options
    }

    public func setOptions(_ options: SegmenterOptions) {
        self.options = options
    }

    public func push(_ frame: [Float], probability: Double) -> [SegmentEvent] {
        let options = self.options
        var events: [SegmentEvent] = []
        let speech = probability >= options.positiveSpeechThreshold
        buffer.append((frame, probability, speech))
        if speech {
            speechFrames += 1
            redemption = 0
        }
        if speech && !speaking {
            speaking = true
            events.append(.start)
        }
        if speaking && !realStarted && speechFrames >= SpeechAudio.frames(ms: options.minSpeechMs) {
            realStarted = true
            events.append(.realStart)
        }
        if speaking && probability < options.negativeSpeechThreshold {
            redemption += 1
            if redemption >= SpeechAudio.frames(ms: options.redemptionMs) {
                events.append(finish())
            }
        }
        if speaking && buffer.count >= SpeechAudio.frames(ms: options.maxSpeechMs) {
            events.append(finish())
        }
        if !speaking {
            let pad = SpeechAudio.frames(ms: options.preSpeechPadMs)
            if buffer.count > pad {
                buffer.removeFirst(buffer.count - pad)
            }
            speechFrames = 0
        }
        return events
    }

    public var heldCount: Int { buffer.count }

    public func heldFrames(from index: Int) -> [[Float]] {
        guard index < buffer.count else { return [] }
        return buffer[max(0, index)...].map { $0.frame }
    }

    public func drain() -> [HeldFrame] {
        let held = buffer.map { HeldFrame(frame: $0.frame, probability: $0.probability) }
        reset()
        return held
    }

    public func reset() {
        buffer = []
        speaking = false
        realStarted = false
        redemption = 0
        speechFrames = 0
    }

    private func finish() -> SegmentEvent {
        let held = buffer
        let speech = held.reduce(0) { $0 + ($1.speech ? 1 : 0) }
        reset()
        if speech < SpeechAudio.frames(ms: options.minSpeechMs) {
            return .misfire
        }
        var audio: [Float] = []
        audio.reserveCapacity(held.count * SpeechAudio.frameSamples)
        for entry in held {
            audio.append(contentsOf: entry.frame)
        }
        return .end(audio)
    }
}
