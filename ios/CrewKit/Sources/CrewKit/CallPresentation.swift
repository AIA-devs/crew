import Foundation

public struct CallRowModel: Hashable, Sendable {
    public enum Icon: String, Hashable, Sendable {
        case live
        case outgoing
        case incoming
    }

    public var call: CallView
    public var title: String
    public var status: String
    public var extra: String
    public var mine: Bool
    public var bad: Bool
    public var live: Bool
    public var expandable: Bool
    public var icon: Icon

    public init(call: CallView, agentName: String, phase: CallPhase?, now: Date, calendar: Calendar) {
        self.call = call
        let live = call.status == .active || call.status == .ringing
        let bad = call.status == .missed || call.status == .declined
        let mine = call.direction == .incoming
        self.live = live
        self.bad = bad
        self.mine = mine && !bad
        self.expandable = !call.transcript.isEmpty || !(call.reason ?? "").isEmpty
        self.icon = live ? .live : (mine ? .outgoing : .incoming)
        self.title = CallRowModel.title(call)
        self.status = CallRowModel.status(call, now: now, calendar: calendar)
        if live {
            let who = MeetingLayout.label(call.floor?.activeSpeaker, fallback: agentName)
            self.extra = phase.map { "\(who) \(CallRowModel.phaseWord($0))" } ?? ""
        } else if bad {
            self.extra = call.reason ?? ""
        } else {
            self.extra = call.transcript.isEmpty ? "" : "transcript"
        }
    }

    public var subtitle: String {
        extra.isEmpty ? status : "\(status) · \(extra)"
    }

    public static func phaseWord(_ phase: CallPhase) -> String {
        switch phase {
        case .listening: return "is listening"
        case .thinking: return "is thinking"
        case .speaking: return "is speaking"
        default: return phase.rawValue
        }
    }

    public static func title(_ call: CallView) -> String {
        if call.status == .ringing { return call.direction == .incoming ? "Calling…" : "Ringing" }
        if call.status == .active { return "Call in progress" }
        if call.status == .missed { return "Missed call" }
        if call.status == .declined { return "Declined call" }
        return call.direction == .incoming ? "Outgoing call" : "Incoming call"
    }

    public static func status(_ call: CallView, now: Date, calendar: Calendar) -> String {
        let start = CrewDate.parse(call.startedAt)
        switch call.status {
        case .ringing:
            return "ringing…"
        case .active:
            guard let start else { return "now" }
            return ChatDay.duration(now.timeIntervalSince(start))
        case .missed, .declined:
            return ChatDay.clock(start, calendar: calendar)
        default:
            guard let start else { return "ended" }
            let end = call.endedAt.flatMap { CrewDate.parse($0) } ?? now
            return ChatDay.duration(end.timeIntervalSince(start))
        }
    }

    public func speaker(_ line: TranscriptLine, agentName: String) -> String {
        line.who == "andrei" ? "You" : MeetingLayout.label(line.speaker, fallback: agentName)
    }
}

extension CrewState {
    public func callRow(for message: Message, agentName: String, now: Date, calendar: Calendar) -> CallRowModel? {
        guard let fromBody = message.call else { return nil }
        let call = calls[fromBody.id] ?? fromBody
        return CallRowModel(call: call, agentName: agentName, phase: phases[call.id], now: now, calendar: calendar)
    }
}

public enum VoiceWave {
    static let pattern: [Int] = [6, 10, 14, 8, 18, 22, 12, 16, 24, 20, 10, 14, 26, 18, 12, 8, 16, 22, 14, 10, 18, 12, 8, 14, 20, 16, 10, 6, 12, 8, 14, 10]

    public static func heights(seed: String, count: Int) -> [Int] {
        var hash: UInt32 = 0
        for unit in seed.utf16 {
            hash = hash &* 31 &+ UInt32(unit)
        }
        let shift = Int(hash % UInt32(pattern.count))
        return (0..<max(0, count)).map { pattern[($0 + shift) % pattern.count] }
    }
}
