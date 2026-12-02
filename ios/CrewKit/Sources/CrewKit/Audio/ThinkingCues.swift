import Foundation

public struct CueNote: Hashable, Sendable {
    public var hz: Double
    public var at: Double
    public var seconds: Double
    public var level: Double
}

public enum ThinkingCue: String, CaseIterable, Hashable, Sendable {
    case accept
    case tick

    public var notes: [CueNote] {
        switch self {
        case .accept:
            return [
                CueNote(hz: 659.25, at: 0, seconds: 0.09, level: 0.06),
                CueNote(hz: 987.77, at: 0.085, seconds: 0.14, level: 0.05),
            ]
        case .tick:
            return [CueNote(hz: 587.33, at: 0, seconds: 0.07, level: 0.035)]
        }
    }

    public var seconds: Double {
        notes.map { $0.at + $0.seconds }.max() ?? 0
    }
}

public struct ThinkingCues: Hashable, Sendable {
    public static let acceptWindow: TimeInterval = 8
    public static let tickAfter: TimeInterval = 3
    public static let tickEvery: TimeInterval = 2

    private var phase: CallPhase?
    private var sentAt: TimeInterval?
    private var nextTick: TimeInterval?

    public init() {}

    public mutating func utteranceSent(now: TimeInterval) {
        sentAt = now
    }

    public mutating func phaseChanged(_ phase: CallPhase?, now: TimeInterval) -> [ThinkingCue] {
        let was = self.phase
        self.phase = phase
        guard phase == .thinking else {
            nextTick = nil
            return []
        }
        if was == .thinking { return [] }
        nextTick = now + ThinkingCues.tickAfter
        let sent = sentAt
        sentAt = nil
        guard let sent, now - sent <= ThinkingCues.acceptWindow else { return [] }
        return [.accept]
    }

    public mutating func quiet(now: TimeInterval) {
        if nextTick != nil { nextTick = now + ThinkingCues.tickAfter }
    }

    public mutating func poll(now: TimeInterval, busy: Bool) -> [ThinkingCue] {
        guard let next = nextTick else { return [] }
        if busy {
            quiet(now: now)
            return []
        }
        if now < next { return [] }
        nextTick = now + ThinkingCues.tickEvery
        return [.tick]
    }

    public mutating func reset() {
        phase = nil
        sentAt = nil
        nextTick = nil
    }
}
