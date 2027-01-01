import Foundation

public struct VoIPPayload: Hashable, Sendable {
    public var callId: String
    public var agentId: String
    public var agentName: String
    public var reason: String
    public var serverOrigin: String?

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
        if let value = dictionary["serverOrigin"] {
            guard let raw = value as? String, let parts = URLComponents(string: raw),
                  ["http", "https"].contains(parts.scheme?.lowercased() ?? ""),
                  parts.host?.isEmpty == false, parts.user == nil, parts.password == nil,
                  parts.path.isEmpty, parts.query == nil, parts.fragment == nil else { return nil }
            serverOrigin = raw
        }
    }

    public func configuredSocket(_ sockets: [URL]) -> URL? {
        guard let serverOrigin, let address = Environments.socket(web: serverOrigin) else { return nil }
        return sockets.first { $0 != ServerAddress.unset && FileEndpoint.httpBase(socket: $0) == FileEndpoint.httpBase(socket: address) }
    }

    public static func confirmedSocket(callId: String, agentId: String, rings: [URL: [String: CallView]]) -> URL? {
        let matches = rings.compactMap { socket, calls -> URL? in
            guard let view = calls[callId], view.status == .ringing, view.direction == .outgoing,
                  agentId.isEmpty || view.agentId == agentId else { return nil }
            return socket
        }
        return matches.count == 1 ? matches.first : nil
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
    public fileprivate(set) var socket: URL?

    public init(callId: String, agentId: String, uuid: UUID, reportedAt: Date, socket: URL? = nil) {
        self.callId = callId
        self.agentId = agentId
        self.uuid = uuid
        self.reportedAt = reportedAt
        self.socket = socket
    }

    public func owns(_ session: CallSession?, on socket: URL?) -> Bool {
        guard let session else { return false }
        if self.socket == socket && session.callId == callId { return true }
        return (self.socket == socket || session.moving) && session.legs.contains(callId)
    }

    public func canAnswer(known: [URL: [String: CallView]]) -> Bool {
        guard let socket, !answered else { return false }
        guard let call = known[socket]?[callId] else { return true }
        return call.status == .ringing && call.direction == .outgoing && (agentId.isEmpty || call.agentId == agentId)
    }
}

public struct SystemCallBook: Hashable, Sendable {
    public static let unconfirmedTimeout: TimeInterval = 30
    public static let ringTimeout: TimeInterval = 75

    public private(set) var calls: [UUID: SystemCall] = [:]

    public init() {}

    public var isEmpty: Bool { calls.isEmpty }

    public func call(_ callId: String, on socket: URL? = nil) -> SystemCall? {
        calls.values.first { $0.callId == callId && $0.socket == socket }
    }

    public func call(uuid: UUID) -> SystemCall? {
        calls[uuid]
    }

    public func call(of session: CallSession, on socket: URL? = nil) -> SystemCall? {
        if let callId = session.callId, let call = call(callId, on: socket) { return call }
        return session.legs.reversed().lazy.compactMap { call($0, on: socket) }.first
    }

    public func rings(_ callId: String, on socket: URL? = nil) -> Bool {
        call(callId, on: socket)?.answered == false
    }

    @discardableResult
    public mutating func report(callId: String, agentId: String, uuid: UUID, now: Date, socket: URL? = nil) -> SystemCall {
        if let existing = call(callId, on: socket) { return existing }
        let call = SystemCall(callId: callId, agentId: agentId, uuid: uuid, reportedAt: now, socket: socket)
        calls[uuid] = call
        return call
    }

    public mutating func confirmLegacyRings(_ known: [URL: [String: CallView]]) {
        for entry in calls.values where entry.socket == nil {
            if let socket = VoIPPayload.confirmedSocket(callId: entry.callId, agentId: entry.agentId, rings: known),
               call(entry.callId, on: socket) == nil {
                calls[entry.uuid]?.socket = socket
            }
        }
    }

    @discardableResult
    public mutating func answer(uuid: UUID) -> SystemCall? {
        calls[uuid]?.answered = true
        return calls[uuid]
    }

    @discardableResult
    public mutating func remove(uuid: UUID) -> SystemCall? {
        calls.removeValue(forKey: uuid)
    }

    @discardableResult
    public mutating func follow(_ session: CallSession?, on socket: URL? = nil) -> SystemCall? {
        guard let session, let callId = session.callId, call(callId, on: socket) == nil else { return nil }
        guard let old = calls.values.first(where: { $0.answered && session.legs.contains($0.callId) }) else { return nil }
        var moved = SystemCall(callId: callId, agentId: session.agentId, uuid: old.uuid, reportedAt: old.reportedAt, socket: socket)
        moved.answered = true
        calls[old.uuid] = moved
        return moved
    }

    public mutating func removeAll() -> [SystemCall] {
        let all = Array(calls.values)
        calls = [:]
        return all
    }

    public mutating func sync(known: [String: CallView], session: CallSession?, now: Date, on socket: URL? = nil,
                              other: [URL: [String: CallView]] = [:]) -> [(call: SystemCall, end: SystemCallEnd)] {
        var ended: [(call: SystemCall, end: SystemCallEnd)] = []
        for call in calls.values.sorted(by: { $0.reportedAt < $1.reportedAt }) {
            let view = call.socket == socket ? known[call.callId] : call.socket.flatMap { other[$0]?[call.callId] }
            if call.answered {
                if call.owns(session, on: socket) { continue }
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
            calls.removeValue(forKey: entry.call.uuid)
        }
        return ended
    }
}
