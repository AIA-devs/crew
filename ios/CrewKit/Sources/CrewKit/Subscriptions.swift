import Foundation

public struct Subscriptions: Decodable, Hashable, Sendable {
    public let accounts: [SubscriptionAccount]
    public let projectsError: String?
    public let birds: [BirdSettings]
    public let voices: [VoiceView]

    public func instanceName(_ id: String?) -> String {
        guard let id else { return "Account unavailable" }
        let name = accounts.lazy.compactMap { $0.directInstance(id) }.first?.name ?? id
        return name == id ? id : "\(name) (\(id))"
    }
}

public struct SubscriptionAccount: Decodable, Hashable, Sendable, Identifiable {
    public struct Route: Decodable, Hashable, Sendable {
        public enum Role: String, Decodable, Sendable, CaseIterable {
            case next, fallback, sub, proxy

            var label: String {
                switch self {
                case .next: return "Next turn"
                case .fallback: return "Fallback"
                case .sub: return "Sub-agents"
                case .proxy: return "Via proxy (possible)"
                }
            }
        }

        public let agentId: String
        public let role: Role
    }

    public struct Instance: Decodable, Hashable, Sendable {
        public let id: String
        public let name: String
        public let enabled: Bool
        public let proxy: Bool?

        public var display: String {
            (name == id ? id : "\(name) (\(id))") + (proxy == true ? " · proxy" : "") + (enabled ? "" : " · disabled")
        }
    }

    public struct Limit: Decodable, Hashable, Sendable {
        public let label: String
        public let usedPercent: Double
        public let resetsAt: String?
        public let scope: String?

        public var display: String {
            guard let scope, !scope.isEmpty, !label.localizedCaseInsensitiveContains(scope) else { return label }
            return "\(label) · \(scope)"
        }
    }

    public enum Status: String, Decodable, Sendable {
        case current
        case stale
        case unavailable
    }

    public let id: String
    public let name: String
    public let driver: String
    public let instances: [Instance]
    public let plan: String?
    public let status: Status
    public let checkedAt: String?
    public let error: String?
    public let limits: [Limit]
    public let projects: [String]
    public let routes: [Route]?

    public func directInstance(_ id: String?) -> Instance? {
        instances.first { $0.id == id && $0.proxy != true }
    }

    public func routeLines(for birds: [BirdSettings]) -> [String] {
        Route.Role.allCases.compactMap { role in
            let ids = Set((routes ?? []).filter { $0.role == role }.map(\.agentId))
            let names = birds.filter { ids.contains($0.id) }.map(\.name)
            return names.isEmpty ? nil : "\(role.label) · \(names.joined(separator: ", "))"
        }
    }

    public var title: String {
        var names = instances.map(\.display)
        if !instances.contains(where: { $0.name == name }) { names.insert(name, at: 0) }
        return names.joined(separator: ", ")
    }

    public func status(at now: Date) -> Status {
        guard status == .current else { return status }
        guard let checked = checkedAt.flatMap(CrewDate.parse), now.timeIntervalSince(checked) <= 15 * 60 else { return .stale }
        let resets = limits.compactMap { $0.resetsAt.flatMap(CrewDate.parse) }
        return resets.contains(where: { $0 <= now }) ? .stale : .current
    }
}

public struct BirdSettings: Decodable, Hashable, Sendable, Identifiable {
    public var id: String { agentId }
    public let agentId: String
    public let name: String
    public let project: String
    public let revision: String
    public let instanceId: String?
    public let model: String?
    public let nextInstanceId: String?
    public let nextModel: String?
    public let modelChoices: [String]
    public let voiceId: String?
    public let allowSelfChanges: Bool
}

public enum BirdChange: Hashable, Sendable {
    case model(String)
    case voice(String)
    case allowSelfChanges(Bool)
}

public enum SubscriptionRequest: Hashable, Sendable {
    case get(refresh: Bool = false)
    case set(agentId: String, revision: String, change: BirdChange)

    func json(nonce: String) -> JSONValue {
        switch self {
        case .get(let refresh):
            return ["t": "subscriptions.get", "nonce": .string(nonce), "refresh": .bool(refresh)]
        case .set(let id, let revision, let change):
            var fields: [String: JSONValue] = [
                "t": "subscriptions.set", "nonce": .string(nonce),
                "agentId": .string(id), "revision": .string(revision)
            ]
            switch change {
            case .model(let model): fields["model"] = .string(model)
            case .voice(let id): fields["voiceId"] = .string(id)
            case .allowSelfChanges(let allowed): fields["allowSelfChanges"] = .bool(allowed)
            }
            return .object(fields)
        }
    }
}

public enum SubscriptionResult: Hashable, Sendable {
    case loaded(Subscriptions)
    case failed(String)
    public static let offline = SubscriptionResult.failed("No connection to Crew. Reconnect and refresh.")
    public static let dropped = SubscriptionResult.failed("Connection lost. Refresh to check the settings.")
    public static let timedOut = SubscriptionResult.failed("No answer from Crew. Refresh to check the settings.")
}
