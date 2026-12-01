import Foundation

public struct AgentStatus: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let idle = AgentStatus(rawValue: "idle")
    public static let working = AgentStatus(rawValue: "working")
    public static let waitingForYou = AgentStatus(rawValue: "waiting-for-you")
    public static let refreshing = AgentStatus(rawValue: "refreshing")
    public static let error = AgentStatus(rawValue: "error")
}

public struct SubState: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let active = SubState(rawValue: "active")
    public static let queued = SubState(rawValue: "queued")
    public static let done = SubState(rawValue: "done")
    public static let stopped = SubState(rawValue: "stopped")
}

public struct MessageRole: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let andrei = MessageRole(rawValue: "andrei")
    public static let agent = MessageRole(rawValue: "agent")
    public static let system = MessageRole(rawValue: "system")
}

public struct MessageKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let text = MessageKind(rawValue: "text")
    public static let question = MessageKind(rawValue: "question")
    public static let call = MessageKind(rawValue: "call")
    public static let notice = MessageKind(rawValue: "notice")
}

public struct CallStatus: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let ringing = CallStatus(rawValue: "ringing")
    public static let active = CallStatus(rawValue: "active")
    public static let ended = CallStatus(rawValue: "ended")
    public static let missed = CallStatus(rawValue: "missed")
    public static let declined = CallStatus(rawValue: "declined")
}

public struct CallDirection: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let incoming = CallDirection(rawValue: "in")
    public static let outgoing = CallDirection(rawValue: "out")
}

public struct CallPhase: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let listening = CallPhase(rawValue: "listening")
    public static let thinking = CallPhase(rawValue: "thinking")
    public static let speaking = CallPhase(rawValue: "speaking")
}

extension KeyedDecodingContainer {
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(type, forKey: key)) ?? nil
    }
}

public struct SubView: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var state: SubState
    public var runStatus: String?
    public var activity: String?
    public var activityAt: String?
    public var link: String
    public var branch: String?
    public var task: String?

    public init(id: String, title: String, state: SubState, runStatus: String? = nil, activity: String? = nil, activityAt: String? = nil, link: String = "", branch: String? = nil, task: String? = nil) {
        self.id = id
        self.title = title
        self.state = state
        self.runStatus = runStatus
        self.activity = activity
        self.activityAt = activityAt
        self.link = link
        self.branch = branch
        self.task = task
    }

    enum CodingKeys: String, CodingKey {
        case id, title, state, runStatus, activity, activityAt, link, branch, task
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.lenient(String.self, .title) ?? ""
        state = c.lenient(SubState.self, .state) ?? .active
        runStatus = c.lenient(String.self, .runStatus)
        activity = c.lenient(String.self, .activity)
        activityAt = c.lenient(String.self, .activityAt)
        link = c.lenient(String.self, .link) ?? ""
        branch = c.lenient(String.self, .branch)
        task = c.lenient(String.self, .task)
    }
}

public struct AgentView: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var status: AgentStatus
    public var unread: Int
    public var openQuestions: Int
    public var attention: Int
    public var contextTokens: Int?
    public var model: String
    public var voiceId: String?
    public var link: String?
    public var subagents: [SubView]

    public init(id: String, name: String, status: AgentStatus = .idle, unread: Int = 0, openQuestions: Int = 0, attention: Int = 0, contextTokens: Int? = nil, model: String = "", voiceId: String? = nil, link: String? = nil, subagents: [SubView] = []) {
        self.id = id
        self.name = name
        self.status = status
        self.unread = unread
        self.openQuestions = openQuestions
        self.attention = attention
        self.contextTokens = contextTokens
        self.model = model
        self.voiceId = voiceId
        self.link = link
        self.subagents = subagents
    }

    enum CodingKeys: String, CodingKey {
        case id, name, status, unread, openQuestions, attention, contextTokens, model, voiceId, link, subagents
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? id
        status = c.lenient(AgentStatus.self, .status) ?? .idle
        unread = c.lenient(Int.self, .unread) ?? 0
        openQuestions = c.lenient(Int.self, .openQuestions) ?? 0
        attention = c.lenient(Int.self, .attention) ?? openQuestions
        contextTokens = c.lenient(Int.self, .contextTokens)
        model = c.lenient(String.self, .model) ?? ""
        voiceId = c.lenient(String.self, .voiceId)
        link = c.lenient(String.self, .link)
        subagents = (c.lenient([Lossy<SubView>].self, .subagents) ?? []).compactMap(\.value)
    }
}

public struct VoiceView: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var gender: String
    public var description: String
    public var preview: String

    public init(id: String, name: String, gender: String = "neutral", description: String = "", preview: String = "") {
        self.id = id
        self.name = name
        self.gender = gender
        self.description = description
        self.preview = preview
    }

    enum CodingKeys: String, CodingKey {
        case id, name, gender, description, preview
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? id
        gender = c.lenient(String.self, .gender) ?? "neutral"
        description = c.lenient(String.self, .description) ?? ""
        preview = c.lenient(String.self, .preview) ?? ""
    }
}

public struct TranscriptLine: Codable, Hashable, Sendable {
    public var who: String
    public var text: String
    public var at: String

    public init(who: String, text: String, at: String) {
        self.who = who
        self.text = text
        self.at = at
    }

    enum CodingKeys: String, CodingKey {
        case who, text, at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        who = c.lenient(String.self, .who) ?? "agent"
        text = c.lenient(String.self, .text) ?? ""
        at = c.lenient(String.self, .at) ?? ""
    }
}

public struct CallView: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var agentId: String
    public var direction: CallDirection
    public var status: CallStatus
    public var reason: String?
    public var startedAt: String
    public var endedAt: String?
    public var transcript: [TranscriptLine]

    public init(id: String, agentId: String, direction: CallDirection, status: CallStatus, reason: String? = nil, startedAt: String, endedAt: String? = nil, transcript: [TranscriptLine] = []) {
        self.id = id
        self.agentId = agentId
        self.direction = direction
        self.status = status
        self.reason = reason
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.transcript = transcript
    }

    enum CodingKeys: String, CodingKey {
        case id, agentId, direction, status, reason, startedAt, endedAt, transcript
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        agentId = c.lenient(String.self, .agentId) ?? ""
        direction = c.lenient(CallDirection.self, .direction) ?? .outgoing
        status = c.lenient(CallStatus.self, .status) ?? .ended
        reason = c.lenient(String.self, .reason)
        startedAt = c.lenient(String.self, .startedAt) ?? ""
        endedAt = c.lenient(String.self, .endedAt)
        transcript = (c.lenient([Lossy<TranscriptLine>].self, .transcript) ?? []).compactMap(\.value)
    }
}

public struct Message: Codable, Hashable, Sendable, Identifiable {
    public var id: Int
    public var agentId: String
    public var role: MessageRole
    public var kind: MessageKind
    public var body: JSONValue
    public var createdAt: String
    public var topic: String?

    public init(id: Int, agentId: String, role: MessageRole, kind: MessageKind, body: JSONValue, createdAt: String, topic: String? = nil) {
        self.id = id
        self.agentId = agentId
        self.role = role
        self.kind = kind
        self.body = body
        self.createdAt = createdAt
        self.topic = topic
    }

    enum CodingKeys: String, CodingKey {
        case id, agentId, role, kind, body, createdAt, topic
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        agentId = try c.decode(String.self, forKey: .agentId)
        role = c.lenient(MessageRole.self, .role) ?? .system
        kind = c.lenient(MessageKind.self, .kind) ?? .notice
        body = c.lenient(JSONValue.self, .body) ?? .null
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        topic = c.lenient(String.self, .topic)
    }
}

struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}
