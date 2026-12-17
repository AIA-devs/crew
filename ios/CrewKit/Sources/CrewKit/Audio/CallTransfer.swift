import Foundation

public struct CallTransfer: Hashable, Sendable {
    public static let shownSeconds: TimeInterval = 4

    public var from: String
    public var to: String
    public var agentId: String
    public var server: String?
    public var at: Date

    public init(from: String, to: String, agentId: String, server: String? = nil, at: Date) {
        self.from = from
        self.to = to
        self.agentId = agentId
        self.server = server
        self.at = at
    }

    public var line: String {
        guard let server else { return "\(from) → \(to)" }
        return "\(from) → \(to) · \(server)"
    }

    public var spoken: String {
        guard let server else { return "Call transferred from \(from) to \(to)" }
        return "Call transferred from \(from) to \(to) on \(server)"
    }

    public func remaining(now: Date) -> TimeInterval {
        min(CallTransfer.shownSeconds, max(0, CallTransfer.shownSeconds - now.timeIntervalSince(at)))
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
