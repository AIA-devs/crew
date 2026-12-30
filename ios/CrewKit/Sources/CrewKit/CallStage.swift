import Foundation

public enum CallStageTone: String, Hashable, Sendable {
    case live
    case agent
    case quiet
    case warn
    case alert
}

public enum CallStageGlyph: String, Hashable, Sendable {
    case microphone
    case dots
    case speaker
    case muted
    case noMicrophone
    case offline
    case connecting
}

public enum CallLevelSource: String, Hashable, Sendable {
    case microphone
    case playback
    case silent
}

extension CallStagePhase {
    public var title: String {
        switch self {
        case .offline: return "Offline"
        case .connecting: return "Connecting…"
        case .joining: return "Joining…"
        case .listening: return "Listening"
        case .thinking: return "Thinking"
        case .speaking: return "Speaking"
        case .muted: return "Muted"
        case .noMicrophone: return "No microphone"
        }
    }

    public func pillText(activity: AgentActivity?) -> String {
        guard self == .thinking, let label = CallStagePhase.doing(activity) else { return title }
        return "\(title) · \(label)"
    }

    public func accessibility(agentName: String, activity: AgentActivity?) -> String {
        switch self {
        case .offline: return "Connection lost, reconnecting"
        case .connecting: return "Connecting to \(agentName)"
        case .joining: return "\(agentName) is joining"
        case .listening: return "\(agentName) is listening"
        case .thinking:
            guard let label = CallStagePhase.doing(activity) else { return "\(agentName) is thinking" }
            return "\(agentName) is thinking: \(label)"
        case .speaking: return "\(agentName) is speaking"
        case .muted: return "Your microphone is muted"
        case .noMicrophone: return "No microphone, \(agentName) can’t hear you"
        }
    }

    public func pillActivity(_ activity: AgentActivity?) -> ActivityKind? {
        guard self == .thinking else { return nil }
        return CallStagePhase.doingKind(activity)
    }

    static func doingKind(_ activity: AgentActivity?) -> ActivityKind? {
        guard let activity, activity.label != ActivityKind.thinking.label else { return nil }
        return activity.kind
    }

    static func doing(_ activity: AgentActivity?) -> String? {
        doingKind(activity)?.label
    }

    public var tone: CallStageTone {
        switch self {
        case .listening: return .live
        case .thinking, .speaking: return .agent
        case .muted, .connecting, .joining: return .quiet
        case .offline: return .warn
        case .noMicrophone: return .alert
        }
    }

    public var glyph: CallStageGlyph {
        switch self {
        case .listening: return .microphone
        case .thinking: return .dots
        case .speaking: return .speaker
        case .muted: return .muted
        case .noMicrophone: return .noMicrophone
        case .offline: return .offline
        case .connecting, .joining: return .connecting
        }
    }

    public var levelSource: CallLevelSource {
        switch self {
        case .listening: return .microphone
        case .speaking: return .playback
        default: return .silent
        }
    }

    public var figureName: String {
        switch self {
        case .offline: return "offline"
        case .connecting, .joining: return "connecting"
        case .listening: return "listening"
        case .thinking: return "thinking"
        case .speaking: return "speaking"
        case .muted: return "muted"
        case .noMicrophone: return "nomic"
        }
    }
}

public enum CallFigureVariant: String, Hashable, Sendable, Encodable {
    case phone
    case ring
    case picker
}

public struct CallFigureState: Hashable, Sendable, Encodable {
    public var agentId: String
    public var initials: String
    public var phase: String
    public var variant: CallFigureVariant
    public var look: Look?

    public init(agentId: String, name: String, phase: CallStagePhase, variant: CallFigureVariant, look: Look? = nil) {
        self.agentId = agentId
        self.initials = Initials.of(name.isEmpty ? agentId : name)
        self.phase = phase.figureName
        self.variant = variant
        self.look = look
    }

    public static func picker(_ look: Look) -> CallFigureState {
        CallFigureState(agentId: "", name: "", phase: .connecting, variant: .picker, look: look)
    }

    public var script: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let json: String = (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return "window.crewStage && window.crewStage.set(\(json))"
    }
}

public struct CallFigureLevels: Hashable, Sendable {
    public private(set) var mic: Double = 0
    public private(set) var playback: Double = 0

    public init() {}

    public mutating func next(mic: Double, playback: Double) -> String? {
        let micNow: Double = CallFigureLevels.clean(mic)
        let playbackNow: Double = CallFigureLevels.clean(playback)
        if micNow == self.mic && playbackNow == self.playback { return nil }
        self.mic = micNow
        self.playback = playbackNow
        return "window.crewStage && window.crewStage.levels(\(String(format: "%.3f", micNow)), \(String(format: "%.3f", playbackNow)))"
    }

    public mutating func reset() {
        mic = 0
        playback = 0
    }

    static func clean(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return (min(1, max(0, value)) * 1000).rounded() / 1000
    }
}

public struct CallCaption: Hashable, Sendable {
    public var who: String
    public var text: String
    public var mine: Bool
    public var heard: Bool

    public init(who: String, text: String, mine: Bool, heard: Bool) {
        self.who = who
        self.text = text
        self.mine = mine
        self.heard = heard
    }
}

public struct CallCaptions: Hashable, Sendable {
    public var latest: CallCaption?
    public var previous: CallCaption?
    public var hint: String?
    public var count: Int

    public init(transcript: [TranscriptLine], unspoken: [Int], agentName: String, linked: Bool) {
        count = transcript.count
        let lines: [(index: Int, line: TranscriptLine)] = transcript.enumerated()
            .map { (index: $0.offset, line: $0.element) }
            .filter { !$0.line.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard let last = lines.last else {
            latest = nil
            previous = nil
            hint = linked ? "Speak any time. You can interrupt." : "You can start talking, \(agentName) will catch up"
            return
        }
        hint = nil
        latest = CallCaptions.caption(last.line, index: last.index, unspoken: unspoken, agentName: agentName)
        let mine = CallCaptions.isMine(last.line)
        if let other = lines.last(where: { CallCaptions.isMine($0.line) != mine }) {
            previous = CallCaptions.caption(other.line, index: other.index, unspoken: unspoken, agentName: agentName)
        } else {
            previous = nil
        }
    }

    public var accessibility: String {
        guard let latest else { return hint ?? "" }
        let line = "\(latest.who): \(latest.text)"
        guard let previous else { return line }
        return "\(previous.who): \(previous.text). \(line)"
    }

    static func isMine(_ line: TranscriptLine) -> Bool {
        line.who == "andrei"
    }

    static func caption(_ line: TranscriptLine, index: Int, unspoken: [Int], agentName: String) -> CallCaption {
        let mine = isMine(line)
        let heard = !unspoken.contains(index)
        let text = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return CallCaption(who: mine ? "You" : agentName, text: heard ? text : "\(text) (not heard)", mine: mine, heard: heard)
    }
}

public enum CallClock {
    public static func first(_ call: CallView?) -> Date? {
        guard let call, let firstAt = call.firstAt, firstAt != call.startedAt else { return nil }
        return CrewDate.parse(firstAt)
    }

    public static func since(_ session: CallSession, calls: [String: CallView]) -> Date? {
        let legs: [String] = [session.callId].compactMap { $0 } + session.legs.reversed()
        if let first = legs.lazy.compactMap({ first(calls[$0]) }).first { return first }
        if let first = session.firstAt { return first }
        if session.transfer != nil { return session.since }
        guard let callId = session.callId else { return nil }
        if let call = calls[callId], call.direction == .incoming, let started = CrewDate.parse(call.startedAt) { return started }
        return session.since
    }
}

public enum CallReason {
    public static func of(_ call: CallView) -> String {
        let text = (call.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? "Wants to talk" : text
    }
}
