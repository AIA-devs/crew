import Foundation

public struct RecapCard: Hashable, Sendable {
    public enum Status: String, Hashable, Sendable {
        case preparing
        case ready
        case failed
    }

    public struct Subagent: Hashable, Sendable {
        public var id: String?
        public var title: String

        public init(id: String?, title: String) {
            self.id = id
            self.title = title
        }
    }

    public var recapId: String
    public var title: String
    public var subagent: Subagent?
    public var task: String?
    public var status: Status
    public var step: String?
    public var playable: Bool
    public var startedAt: String?
    public var readyAt: String?
    public var durationMs: Int?
    public var points: Int?
    public var error: String?
    public var url: String?
    public var poster: String?
    public var text: String

    public init?(body: JSONValue) {
        guard body.objectValue != nil else { return nil }
        guard let recapId = RecapCard.clean(body["recapId"]?.stringValue) else { return nil }
        guard let status = body["status"]?.stringValue else { return nil }
        self.recapId = recapId
        self.status = Status(rawValue: status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? .preparing
        title = RecapCard.clean(body["title"]?.stringValue) ?? ""
        if let sub = body["subagent"], sub.objectValue != nil {
            subagent = Subagent(id: RecapCard.clean(sub["id"]?.stringValue), title: RecapCard.clean(sub["title"]?.stringValue) ?? "")
        } else {
            subagent = nil
        }
        task = RecapCard.clean(body["task"]?.stringValue)
        step = RecapCard.clean(body["step"]?.stringValue)
        playable = body["playable"]?.boolValue ?? false
        startedAt = RecapCard.clean(body["startedAt"]?.stringValue)
        readyAt = RecapCard.clean(body["readyAt"]?.stringValue)
        durationMs = RecapCard.count(body["durationMs"])
        points = RecapCard.count(body["points"])
        error = RecapCard.clean(body["error"]?.stringValue)
        url = RecapCard.clean(body["url"]?.stringValue)
        poster = RecapCard.clean(body["poster"]?.stringValue)
        text = body["text"]?.stringValue ?? ""
    }

    public var isPreparing: Bool { status == .preparing }
    public var isReady: Bool { status == .ready }
    public var isFailed: Bool { status == .failed }

    public var heading: String { title.isEmpty ? "Recap" : title }

    public var fromLine: String? {
        guard let name = subagent?.title, !name.isEmpty else { return nil }
        return "from " + name
    }

    public var startedDate: Date? { startedAt.flatMap(CrewDate.parse) }
    public var readyDate: Date? { readyAt.flatMap(CrewDate.parse) }

    public var duration: String? {
        guard let durationMs else { return nil }
        return RecapCard.clock(seconds: Int((Double(durationMs) / 1000).rounded()))
    }

    public var pointsText: String? {
        guard let points, points > 0 else { return nil }
        return points == 1 ? "1 point" : "\(points) points"
    }

    public var ticks: Bool { isPreparing && startedDate != nil }

    public func statusLine(now: Date) -> String {
        switch status {
        case .preparing:
            var parts: [String] = ["Preparing"]
            if let step { parts.append(step) }
            if let started = startedDate {
                parts.append(RecapCard.clock(seconds: Int(max(0, now.timeIntervalSince(started)))))
            }
            return parts.joined(separator: " · ")
        case .ready:
            let parts: [String] = [duration, pointsText].compactMap { $0 }
            return parts.isEmpty ? "Ready" : parts.joined(separator: " · ")
        case .failed:
            guard let error else { return "Could not prepare" }
            return "Could not prepare: " + error
        }
    }

    public var watchURL: URL? {
        guard let url, let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
        guard let host = parsed.host, !host.isEmpty else { return nil }
        return parsed
    }

    public var canWatch: Bool {
        guard watchURL != nil else { return false }
        switch status {
        case .ready: return true
        case .preparing: return playable
        case .failed: return false
        }
    }

    public var showsWatch: Bool { !isFailed }

    public var watchTitle: String { isReady ? "Watch" : "Watch while it prepares" }

    public var canOpenInBrowser: Bool { watchURL != nil }

    public func posterURL(base: URL?) -> URL? {
        guard let base, let poster, poster.hasPrefix("/"), !poster.hasPrefix("//") else { return nil }
        guard let root = FileEndpoint.httpBase(socket: base) else { return nil }
        return URL(string: root.absoluteString + poster)
    }

    public var summary: String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        return "Recap «\(heading)»"
    }

    public static func clock(seconds: Int) -> String {
        let total = max(0, seconds)
        let rest = total % 60
        return "\(total / 60):" + (rest < 10 ? "0\(rest)" : "\(rest)")
    }

    static func clean(_ text: String?) -> String? {
        guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    static func count(_ value: JSONValue?) -> Int? {
        guard let number = value?.doubleValue, number.isFinite, number >= 0, number < 9_007_199_254_740_992 else { return nil }
        return Int(number.rounded())
    }
}

public struct WebOrigin: Hashable, Sendable {
    public var scheme: String
    public var host: String
    public var port: Int

    public init?(scheme: String, host: String, port: Int?) {
        let scheme = scheme.lowercased()
        let host = host.lowercased()
        guard !scheme.isEmpty, !host.isEmpty else { return nil }
        let given: Int? = (port ?? 0) > 0 ? port : nil
        guard let resolved = given ?? WebOrigin.defaultPort(scheme) else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = resolved
    }

    public init?(url: URL) {
        guard let scheme = url.scheme, let host = url.host else { return nil }
        self.init(scheme: scheme, host: host, port: url.port)
    }

    static func defaultPort(_ scheme: String) -> Int? {
        switch scheme {
        case "https", "wss": return 443
        case "http", "ws": return 80
        default: return nil
        }
    }
}

extension Message {
    public var recap: RecapCard? {
        guard kind == .recap else { return nil }
        return RecapCard(body: body)
    }
}
