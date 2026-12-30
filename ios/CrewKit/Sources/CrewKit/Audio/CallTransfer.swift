import Foundation

public struct JoinedPart: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case name
        case server
        case word
    }

    public var kind: Kind
    public var text: String
    public var leaving: Bool

    public init(_ kind: Kind, _ text: String, leaving: Bool = false) {
        self.kind = kind
        self.text = text
        self.leaving = leaving
    }
}

public struct CallTransfer: Hashable, Sendable {
    public static let shownSeconds: TimeInterval = 6

    public var from: String
    public var to: String
    public var agentId: String
    public var server: String?
    public var fromServer: String?
    public var look: Look?
    public var at: Date
    public var shownAt: Date?

    public init(from: String, to: String, agentId: String, server: String? = nil, fromServer: String? = nil, look: Look? = nil, at: Date, arrived: Bool = true) {
        self.from = from
        self.to = to
        self.agentId = agentId
        self.server = server
        self.fromServer = fromServer
        self.look = look
        self.at = at
        self.shownAt = arrived ? at : nil
    }

    public var across: Bool {
        guard let server, !server.isEmpty else { return false }
        guard let fromServer, !fromServer.isEmpty else { return true }
        return server.caseInsensitiveCompare(fromServer) != .orderedSame
    }

    public var parts: [JoinedPart] {
        guard across, let server else {
            return [JoinedPart(.name, from, leaving: true), JoinedPart(.word, " left · "), JoinedPart(.name, to), JoinedPart(.word, " joined")]
        }
        var parts: [JoinedPart] = [JoinedPart(.name, from, leaving: true)]
        if let fromServer, !fromServer.isEmpty {
            parts.append(JoinedPart(.word, " · "))
            parts.append(JoinedPart(.server, fromServer, leaving: true))
        }
        parts.append(JoinedPart(.word, " left · "))
        parts.append(JoinedPart(.name, to))
        parts.append(JoinedPart(.word, " · "))
        parts.append(JoinedPart(.server, server))
        parts.append(JoinedPart(.word, " joined"))
        return parts
    }

    public var line: String {
        parts.map(\.text).joined()
    }

    public var spoken: String {
        guard across, let server else { return "\(to) joined, \(from) left" }
        guard let fromServer, !fromServer.isEmpty else { return "\(to) on \(server) joined, \(from) left" }
        return "\(to) on \(server) joined, \(from) on \(fromServer) left"
    }

    public func remaining(now: Date) -> TimeInterval {
        guard let shownAt else { return 0 }
        return min(CallTransfer.shownSeconds, max(0, CallTransfer.shownSeconds - now.timeIntervalSince(shownAt)))
    }
}

public struct CallServerSwitch: Hashable, Sendable {
    public var socket: URL
    public var server: String
    public var agentId: String
    public var ticket: String
    public var origin: String
    public var from: String
    public var to: String

    public init(socket: URL, server: String, agentId: String, ticket: String, origin: String, from: String, to: String) {
        self.socket = socket
        self.server = server
        self.agentId = agentId
        self.ticket = ticket
        self.origin = origin
        self.from = from
        self.to = to
    }
}

public enum CallStep: Equatable, Sendable {
    case nothing
    case follow(callId: String, agentId: String, from: String, to: String)
    case move(agentId: String, name: String, ticket: String, server: EnvironmentChoice)
    case ended

    public static func of(_ call: CallView, callId: String?, legs: [String], servers: [EnvironmentChoice]) -> CallStep {
        guard let callId else { return .nothing }
        guard call.id == callId else {
            guard call.status == .active, let from = call.from, from.callId == callId else { return .nothing }
            return .follow(callId: call.id, agentId: call.agentId, from: from.name, to: "")
        }
        if call.status == .active || call.status == .ringing { return .nothing }
        guard let to = call.to else { return .ended }
        if let next = to.callId, next != callId, !legs.contains(next) {
            return .follow(callId: next, agentId: to.agentId, from: "", to: to.name)
        }
        guard let environment = to.environment, let ticket = to.ticket, !ticket.isEmpty else { return .ended }
        guard let server = Environments.known(servers, web: environment.url) else { return .ended }
        return .move(agentId: to.agentId, name: to.name, ticket: ticket, server: server)
    }
}

struct CallMove: Hashable, Sendable {
    var target: CallServerSwitch
    var arrived: Bool
    var deadline: Date
}

struct CallDeparture: Hashable, Sendable {
    var clientId: String?
    var deadline: Date
    var origin: String
    var voice: Data?
}
