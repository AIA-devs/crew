import Foundation

public struct PlaybackQueue: Hashable, Sendable {
    public struct Start: Hashable, Sendable {
        public var token: Int
        public var seq: Int
        public var at: TimeInterval
        public var duration: TimeInterval
        public var greeting: Bool
    }

    public struct Resume: Hashable, Sendable {
        public var token: Int
        public var from: Int
        public var skip: Double

        public func remainder(of samples: [Float], sampleRate: Double) -> [Float] {
            let offset: Int = min(samples.count, Int((Double(samples.count) * skip).rounded()))
            var rest: [Float] = Array(samples[offset...])
            guard offset > 0 else { return rest }
            let fade: Int = min(rest.count, Int((sampleRate * PlaybackQueue.resumeFadeSeconds).rounded()))
            for index in 0..<fade {
                rest[index] *= Float(Double(index) / Double(fade))
            }
            return rest
        }
    }

    private struct Entry: Hashable, Sendable {
        var token: Int
        var seq: Int
        var leg: Int
        var greeting: Bool
        var decoded: Bool
        var duration: TimeInterval?
    }

    private struct Release: Hashable, Sendable {
        var token: Int
        var greeting: Bool
        var duration: TimeInterval
        var start: TimeInterval?
    }

    public static let duckedGain: Double = 0.15
    public static let rewindSeconds: TimeInterval = 0.25
    public static let resumeFadeSeconds: TimeInterval = 0.01

    public var lead: TimeInterval = 0.02
    public var rate: Double = 1
    public private(set) var ducked: Bool = false
    public private(set) var heldUntil: TimeInterval = -.infinity
    private var entries: [Entry] = []
    private var released: [Release] = []
    private var nextToken: Int = 0
    private var nextStart: TimeInterval = 0
    private var lastEnd: TimeInterval = -.infinity
    private var lastSeq: Int?
    private var leg: Int = 0

    public init() {}

    public var busy: Bool { !entries.isEmpty || !released.isEmpty }

    public var loud: Bool { entries.contains { !$0.greeting } || released.contains { !$0.greeting } }

    public var waiting: Int { entries.count }

    public var playingTokens: [Int] { released.map(\.token).sorted() }

    public var gain: Double { ducked ? PlaybackQueue.duckedGain : 1 }

    public func isHeld(now: TimeInterval) -> Bool {
        now < heldUntil
    }

    public mutating func hold(until time: TimeInterval) {
        nextStart = max(nextStart, time)
        heldUntil = max(heldUntil, time)
    }

    public mutating func duck(_ on: Bool) {
        ducked = on
    }

    public mutating func enqueue(seq: Int, greeting: Bool) -> Int? {
        if let lastSeq, seq < lastSeq { return nil }
        nextToken += 1
        let index = (entries.lastIndex { $0.leg < leg || $0.seq <= seq }).map { $0 + 1 } ?? 0
        entries.insert(Entry(token: nextToken, seq: seq, leg: leg, greeting: greeting, decoded: false, duration: nil), at: index)
        return nextToken
    }

    public mutating func decoded(token: Int, duration: TimeInterval?, now: TimeInterval) -> [Start] {
        guard let index = entries.firstIndex(where: { $0.token == token }) else { return [] }
        entries[index].decoded = true
        entries[index].duration = duration
        var starts: [Start] = []
        while let first = entries.first, first.decoded {
            entries.removeFirst()
            if first.leg == leg { lastSeq = max(lastSeq ?? first.seq, first.seq) }
            guard let duration = first.duration, duration > 0 else { continue }
            let played: TimeInterval = duration / SpeechRate.clamp(rate)
            let at = max(now + lead, nextStart)
            nextStart = at + played
            released.append(Release(token: first.token, greeting: first.greeting, duration: played, start: nil))
            starts.append(Start(token: first.token, seq: first.seq, at: at, duration: played, greeting: first.greeting))
        }
        return starts
    }

    public mutating func ended(token: Int) {
        released.removeAll { $0.token == token }
    }

    public mutating func scheduled(token: Int, now: TimeInterval) {
        guard let index = released.firstIndex(where: { $0.token == token }) else { return }
        let start: TimeInterval = max(now, lastEnd)
        released[index].start = start
        lastEnd = start + released[index].duration
    }

    public mutating func rearm(now: TimeInterval) -> [Resume] {
        let heard: TimeInterval = now - PlaybackQueue.rewindSeconds
        var kept: [Release] = []
        var resumes: [Resume] = []
        for item in released {
            var skip: Double = 0
            if let start = item.start, item.duration > 0 {
                if start + item.duration <= heard { continue }
                skip = min(1, max(0, (heard - start) / item.duration))
            }
            nextToken += 1
            kept.append(Release(token: nextToken, greeting: item.greeting, duration: item.duration * (1 - skip), start: nil))
            resumes.append(Resume(token: nextToken, from: item.token, skip: skip))
        }
        released = kept
        lastEnd = -.infinity
        return resumes
    }

    @discardableResult
    public mutating func stopAll() -> [Int] {
        let tokens = playingTokens
        entries = []
        released = []
        lastEnd = -.infinity
        nextStart = 0
        heldUntil = -.infinity
        ducked = false
        return tokens
    }

    public mutating func nextLeg() {
        leg += 1
        lastSeq = nil
    }

    public mutating func reset() {
        stopAll()
        lastSeq = nil
    }
}
