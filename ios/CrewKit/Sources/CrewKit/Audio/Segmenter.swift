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

public enum VoiceSign: Hashable, Sendable {
    case assumed
    case heard
    case fading
    case absent
}

public struct HeldFrame: Hashable, Sendable {
    public var frame: [Float]
    public var probability: Double
}

public final class Segmenter {
    static let unprovenFrames: Int = 12
    static let waitingFrames: Int = 40
    public private(set) var options: SegmenterOptions
    public private(set) var speaking: Bool = false
    private var buffer: [(frame: [Float], probability: Double, speech: Bool)] = []
    private var speechFrames: Int = 0
    private var redemption: Int = 0
    private var realStarted: Bool = false
    private var announced: Bool = false
    private var proven: Bool = false
    private var spokenFrames: Int = 0

    public init(_ options: SegmenterOptions) {
        self.options = options
    }

    public func setOptions(_ options: SegmenterOptions) {
        self.options = options
    }

    public func push(_ frame: [Float], probability: Double, sign: VoiceSign = .assumed, allowed: Bool = true) -> [SegmentEvent] {
        let options = self.options
        var events: [SegmentEvent] = []
        let speech = probability >= options.positiveSpeechThreshold && (sign != .absent || !proven)
        buffer.append((frame, probability, speech))
        if speech {
            speechFrames += 1
            redemption = 0
        }
        if speech && !speaking {
            speaking = true
            spokenFrames = 0
        }
        if speaking {
            spokenFrames += 1
            if sign == .assumed || sign == .heard { proven = true }
        }
        if speaking && proven && !announced && allowed {
            announced = true
            events.append(.start)
        }
        if speaking && proven && !realStarted && allowed && speechFrames >= SpeechAudio.frames(ms: options.minSpeechMs) {
            realStarted = true
            events.append(.realStart)
        }
        if speaking && !proven && spokenFrames > Segmenter.unprovenFrames { speaking = false }
        if speaking && !announced && !allowed && spokenFrames > Segmenter.waitingFrames { letGo() }
        if speaking && (probability < options.negativeSpeechThreshold || (proven && sign == .absent)) {
            redemption += 1
            if redemption >= SpeechAudio.frames(ms: options.redemptionMs) {
                if let event = finish() { events.append(event) }
            }
        }
        if speaking && buffer.count >= SpeechAudio.frames(ms: options.maxSpeechMs) {
            if let event = finish() { events.append(event) }
        }
        if !speaking {
            let pad = SpeechAudio.frames(ms: options.preSpeechPadMs)
            if buffer.count > pad {
                buffer.removeFirst(buffer.count - pad)
            }
            speechFrames = 0
            redemption = 0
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

    public func end() -> SegmentEvent? {
        speaking ? finish() : nil
    }

    public func reset() {
        buffer = []
        speaking = false
        realStarted = false
        announced = false
        proven = false
        redemption = 0
        speechFrames = 0
        spokenFrames = 0
    }

    private func letGo() {
        speaking = false
        announced = false
        proven = false
        spokenFrames = 0
    }

    private func finish() -> SegmentEvent? {
        let held = buffer
        let started = realStarted
        let told = announced
        reset()
        if !started { return told ? .misfire : nil }
        var audio: [Float] = []
        audio.reserveCapacity(held.count * SpeechAudio.frameSamples)
        for entry in held {
            audio.append(contentsOf: entry.frame)
        }
        return .end(audio)
    }
}
