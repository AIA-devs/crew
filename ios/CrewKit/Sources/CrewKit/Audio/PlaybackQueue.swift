import Foundation

public struct PlaybackQueue: Hashable, Sendable {
    public struct Start: Hashable, Sendable {
        public var token: Int
        public var seq: Int
        public var at: TimeInterval
        public var duration: TimeInterval
        public var greeting: Bool
    }

    private struct Entry: Hashable, Sendable {
        var token: Int
        var seq: Int
        var greeting: Bool
        var decoded: Bool
        var duration: TimeInterval?
    }

    public static let duckedGain: Double = 0.15

    public var lead: TimeInterval = 0.02
    public var rate: Double = 1
    public private(set) var ducked: Bool = false
    public private(set) var heldUntil: TimeInterval = -.infinity
    private var entries: [Entry] = []
    private var playing: [Int: Bool] = [:]
    private var nextToken: Int = 0
    private var nextStart: TimeInterval = 0
    private var lastSeq: Int?

    public init() {}

    public var busy: Bool { !entries.isEmpty || !playing.isEmpty }

    public var loud: Bool { entries.contains { !$0.greeting } || playing.values.contains(false) }

    public var waiting: Int { entries.count }

    public var playingTokens: [Int] { playing.keys.sorted() }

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
        let index = (entries.lastIndex { $0.seq <= seq }).map { $0 + 1 } ?? 0
        entries.insert(Entry(token: nextToken, seq: seq, greeting: greeting, decoded: false, duration: nil), at: index)
        return nextToken
    }

    public mutating func decoded(token: Int, duration: TimeInterval?, now: TimeInterval) -> [Start] {
        guard let index = entries.firstIndex(where: { $0.token == token }) else { return [] }
        entries[index].decoded = true
        entries[index].duration = duration
        var starts: [Start] = []
        while let first = entries.first, first.decoded {
            entries.removeFirst()
            lastSeq = max(lastSeq ?? first.seq, first.seq)
            guard let duration = first.duration, duration > 0 else { continue }
            let played: TimeInterval = duration / SpeechRate.clamp(rate)
            let at = max(now + lead, nextStart)
            nextStart = at + played
            playing[first.token] = first.greeting
            starts.append(Start(token: first.token, seq: first.seq, at: at, duration: played, greeting: first.greeting))
        }
        return starts
    }

    public mutating func ended(token: Int) {
        playing.removeValue(forKey: token)
    }

    @discardableResult
    public mutating func stopAll() -> [Int] {
        let tokens = playingTokens
        entries = []
        playing = [:]
        nextStart = 0
        heldUntil = -.infinity
        ducked = false
        return tokens
    }

    public mutating func reset() {
        stopAll()
        lastSeq = nil
    }
}
