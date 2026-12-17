import Foundation

public struct EnvironmentChoice: Equatable, Sendable, Identifiable, Codable {
    public let name: String
    public let socket: URL

    public var id: String { socket.absoluteString }

    public init(name: String, socket: URL) {
        self.name = name
        self.socket = socket
    }
}

public enum Environments {
    public static func endpoint(socket: URL) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        return URL(string: "\(base.absoluteString)/api/environments")
    }

    public static func socket(web: String) -> URL? {
        guard var parts = URLComponents(string: web.trimmingCharacters(in: .whitespacesAndNewlines)), let scheme = parts.scheme?.lowercased() else { return nil }
        switch scheme {
        case "https", "wss": parts.scheme = "wss"
        case "http", "ws": parts.scheme = "ws"
        default: return nil
        }
        guard let host = parts.host, !host.isEmpty else { return nil }
        parts.user = nil
        parts.password = nil
        parts.path = "/ws"
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    public static func decode(_ data: Data) -> [EnvironmentChoice]? {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let items = body["environments"] as? [Any] else { return nil }
        var found: [EnvironmentChoice] = []
        for item in items {
            guard let fields = item as? [String: Any], let name = fields["name"] as? String, !name.isEmpty, let web = fields["url"] as? String, let socket = socket(web: web) else { continue }
            if found.contains(where: { $0.socket == socket }) { continue }
            found.append(EnvironmentChoice(name: name, socket: socket))
        }
        return found.count < 2 ? [] : found
    }

    public static func current(_ choices: [EnvironmentChoice], socket: URL?) -> EnvironmentChoice? {
        guard let socket, let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        return choices.first { FileEndpoint.httpBase(socket: $0.socket) == base }
    }

    public static func known(_ choices: [EnvironmentChoice], web: String) -> EnvironmentChoice? {
        guard let parts = URLComponents(string: web.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        guard parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else { return nil }
        return current(choices, socket: socket(web: web))
    }

    public static func stored(_ data: Data?) -> [EnvironmentChoice] {
        guard let data, let choices = try? JSONDecoder().decode([EnvironmentChoice].self, from: data) else { return [] }
        return choices
    }

    public static func store(_ choices: [EnvironmentChoice]) -> Data? {
        try? JSONEncoder().encode(choices)
    }
}
