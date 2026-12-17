import Foundation

public struct VoIPPayload: Hashable, Sendable {
    public var callId: String
    public var agentId: String
    public var agentName: String
    public var reason: String

    public init(callId: String, agentId: String, agentName: String, reason: String = "") {
        self.callId = callId
        self.agentId = agentId
        self.agentName = agentName
        self.reason = reason
    }

    public init?(dictionary: [AnyHashable: Any]) {
        guard let callId = (dictionary["callId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !callId.isEmpty else { return nil }
        let agentId: String = (dictionary["agentId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let name: String = (dictionary["agentName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.callId = callId
        self.agentId = agentId
        self.agentName = name.isEmpty ? (agentId.isEmpty ? "Crew" : agentId) : name
        self.reason = (dictionary["reason"] as? String) ?? ""
    }
}

public enum SystemCallEnd: String, Hashable, Sendable {
    case failed
    case remoteEnded
    case unanswered
    case answeredElsewhere
    case declinedElsewhere

    static func of(_ status: CallStatus) -> SystemCallEnd {
        switch status {
        case .active: return .answeredElsewhere
        case .declined: return .declinedElsewhere
        case .missed: return .unanswered
        case .ended: return .remoteEnded
        default: return .failed
        }
    }
}

public struct SystemCall: Hashable, Sendable {
    public let callId: String
    public let agentId: String
    public let uuid: UUID
    public let reportedAt: Date
    public var answered: Bool = false

    public init(callId: String, agentId: String, uuid: UUID, reportedAt: Date) {
        self.callId = callId
        self.agentId = agentId
        self.uuid = uuid
        self.reportedAt = reportedAt
    }
}

public struct SystemCallBook: Hashable, Sendable {
    public static let unconfirmedTimeout: TimeInterval = 30
    public static let ringTimeout: TimeInterval = 75

    public private(set) var calls: [String: SystemCall] = [:]

    public init() {}

    public var isEmpty: Bool { calls.isEmpty }

    public func call(_ callId: String) -> SystemCall? {
        calls[callId]
    }

    public func call(uuid: UUID) -> SystemCall? {
        calls.values.first { $0.uuid == uuid }
    }

    public func call(of session: CallSession) -> SystemCall? {
        if let callId = session.callId, let call = calls[callId] { return call }
        return session.legs.reversed().lazy.compactMap { calls[$0] }.first
    }

    public func rings(_ callId: String) -> Bool {
        guard let call = calls[callId] else { return false }
        return !call.answered
    }

    @discardableResult
    public mutating func report(callId: String, agentId: String, uuid: UUID, now: Date) -> SystemCall {
        if let existing = calls[callId] { return existing }
        let call = SystemCall(callId: callId, agentId: agentId, uuid: uuid, reportedAt: now)
        calls[callId] = call
        return call
    }

    @discardableResult
    public mutating func answer(uuid: UUID) -> SystemCall? {
        guard var call = call(uuid: uuid) else { return nil }
        call.answered = true
        calls[call.callId] = call
        return call
    }

    @discardableResult
    public mutating func remove(uuid: UUID) -> SystemCall? {
        guard let call = call(uuid: uuid) else { return nil }
        calls.removeValue(forKey: call.callId)
        return call
    }

    @discardableResult
    public mutating func follow(_ session: CallSession?) -> SystemCall? {
        guard let session, let callId = session.callId, calls[callId] == nil else { return nil }
        guard let old = calls.values.first(where: { $0.answered && session.legs.contains($0.callId) }) else { return nil }
        var moved = SystemCall(callId: callId, agentId: session.agentId, uuid: old.uuid, reportedAt: old.reportedAt)
        moved.answered = true
        calls.removeValue(forKey: old.callId)
        calls[callId] = moved
        return moved
    }

    public mutating func removeAll() -> [SystemCall] {
        let all = Array(calls.values)
        calls = [:]
        return all
    }

    public mutating func sync(known: [String: CallView], session: CallSession?, now: Date) -> [(call: SystemCall, end: SystemCallEnd)] {
        var ended: [(call: SystemCall, end: SystemCallEnd)] = []
        for call in calls.values.sorted(by: { $0.reportedAt < $1.reportedAt }) {
            let view: CallView? = known[call.callId]
            if call.answered {
                if session?.callId == call.callId || session?.legs.contains(call.callId) == true { continue }
                ended.append((call, view.map { SystemCallEnd.of($0.status) } ?? .failed))
                continue
            }
            guard let view else {
                if now.timeIntervalSince(call.reportedAt) >= SystemCallBook.unconfirmedTimeout { ended.append((call, .failed)) }
                continue
            }
            guard view.status == .ringing else {
                ended.append((call, SystemCallEnd.of(view.status)))
                continue
            }
            if now.timeIntervalSince(call.reportedAt) >= SystemCallBook.ringTimeout { ended.append((call, .unanswered)) }
        }
        for entry in ended {
            calls.removeValue(forKey: entry.call.callId)
        }
        return ended
    }
}
