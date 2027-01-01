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
    public static let secret = MessageKind(rawValue: "secret")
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
    public var linked: Bool
    public var callable: Bool?

    public init(id: String, title: String, state: SubState, runStatus: String? = nil, activity: String? = nil, activityAt: String? = nil, link: String = "", branch: String? = nil, task: String? = nil, linked: Bool = false, callable: Bool? = nil) {
        self.id = id
        self.title = title
        self.state = state
        self.runStatus = runStatus
        self.activity = activity
        self.activityAt = activityAt
        self.link = link
        self.branch = branch
        self.task = task
        self.linked = linked
        self.callable = callable
    }

    enum CodingKeys: String, CodingKey {
        case id, title, state, runStatus, activity, activityAt, link, branch, task, linked, callable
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
        linked = c.lenient(Bool.self, .linked) ?? false
        callable = c.lenient(Bool.self, .callable)
    }
}

public struct ActivityKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let thinking = ActivityKind(rawValue: "thinking")
    public static let agents = ActivityKind(rawValue: "agents")
    public static let web = ActivityKind(rawValue: "web")
    public static let memory = ActivityKind(rawValue: "memory")
    public static let tools = ActivityKind(rawValue: "tools")

    public var label: String {
        switch self {
        case .agents: return "Messaging sub-agents"
        case .web: return "Searching the web"
        case .memory: return "Checking notes"
        case .tools: return "Running a command"
        default: return "Thinking"
        }
    }

    public var tone: ActivityTone {
        switch self {
        case .agents: return .green
        case .web: return .blue
        case .memory: return .pink
        case .tools: return .grey
        default: return .accent
        }
    }
}

public enum ActivityTone: String, Hashable, Sendable {
    case accent
    case green
    case blue
    case pink
    case grey
}

public struct AgentActivity: Codable, Hashable, Sendable {
    public var kind: ActivityKind
    public var at: String

    public init(kind: ActivityKind, at: String) {
        self.kind = kind
        self.at = at
    }

    public var label: String { kind.label }
    public var tone: ActivityTone { kind.tone }
    public var date: Date? { CrewDate.parse(at) }

    enum CodingKeys: String, CodingKey {
        case kind, at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = c.lenient(ActivityKind.self, .kind) ?? .thinking
        at = c.lenient(String.self, .at) ?? ""
    }
}

public struct AgendaItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var task: String?
    public var createdAt: String
    public var updatedAt: String

    public init(id: String, text: String, task: String? = nil, createdAt: String = "", updatedAt: String = "") {
        self.id = id
        self.text = text
        self.task = task
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var createdDate: Date? { CrewDate.parse(createdAt) }
    public var updatedDate: Date? { CrewDate.parse(updatedAt) }

    enum CodingKeys: String, CodingKey {
        case id, text, task, createdAt, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = c.lenient(String.self, .text) ?? ""
        task = c.lenient(String.self, .task)
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        updatedAt = c.lenient(String.self, .updatedAt) ?? createdAt
    }
}

public struct ScheduleKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let reminder = ScheduleKind(rawValue: "reminder")
    public static let watch = ScheduleKind(rawValue: "watch")
}

public enum ScheduleIcon: String, Hashable, Sendable {
    case once
    case repeating
    case watch
}

public struct ScheduleItem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: ScheduleKind
    public var text: String
    public var task: String?
    public var createdAt: String
    public var nextAt: String?
    public var repeatRule: String?
    public var every: Int?
    public var until: String?
    public var check: String?
    public var lastCheckAt: String?
    public var failing: Bool

    public init(id: String, kind: ScheduleKind, text: String, task: String? = nil, createdAt: String = "", nextAt: String? = nil, repeatRule: String? = nil, every: Int? = nil, until: String? = nil, check: String? = nil, lastCheckAt: String? = nil, failing: Bool = false) {
        self.id = id
        self.kind = kind
        self.text = text
        self.task = task
        self.createdAt = createdAt
        self.nextAt = nextAt
        self.repeatRule = repeatRule
        self.every = every
        self.until = until
        self.check = check
        self.lastCheckAt = lastCheckAt
        self.failing = failing
    }

    public var isWatch: Bool { kind == .watch }
    public var repeats: Bool { !isWatch && !(repeatRule ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    public var icon: ScheduleIcon { isWatch ? .watch : (repeats ? .repeating : .once) }
    public var createdDate: Date? { CrewDate.parse(createdAt) }
    public var nextDate: Date? { nextAt.flatMap(CrewDate.parse) }
    public var untilDate: Date? { until.flatMap(CrewDate.parse) }
    public var lastCheckDate: Date? { lastCheckAt.flatMap(CrewDate.parse) }

    enum CodingKeys: String, CodingKey {
        case id, kind, text, task, createdAt, nextAt, every, until, check, lastCheckAt, failing
        case repeatRule = "repeat"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(ScheduleKind.self, .kind) ?? (id.hasPrefix("w") ? .watch : .reminder)
        text = c.lenient(String.self, .text) ?? ""
        task = c.lenient(String.self, .task)
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        nextAt = c.lenient(String.self, .nextAt)
        repeatRule = c.lenient(String.self, .repeatRule)
        every = c.lenient(Int.self, .every)
        until = c.lenient(String.self, .until)
        check = c.lenient(String.self, .check)
        lastCheckAt = c.lenient(String.self, .lastCheckAt)
        failing = c.lenient(Bool.self, .failing) ?? false
    }
}

public struct SleepState: Codable, Hashable, Sendable {
    public var since: String
    public var by: String?

    public init(since: String, by: String? = nil) {
        self.since = since
        self.by = by
    }

    public var sinceDate: Date? { CrewDate.parse(since) }
    public var byAndrei: Bool { by == nil }

    enum CodingKeys: String, CodingKey {
        case since, by
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        since = try c.decode(String.self, forKey: .since)
        by = c.lenient(String.self, .by)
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
    public var projectName: String
    public var alias: String?
    public var persona: String?
    public var activity: AgentActivity?
    public var agenda: [AgendaItem]
    public var schedules: [ScheduleItem]
    public var pinnedAt: String?
    public var lastMessageAt: String?
    public var deliveredUpTo: Int?
    public var readUpTo: Int?
    public var readMessageId: Int?
    public var look: Look?
    public var baseLook: Look?
    public var projectDir: String?

    public init(id: String, name: String, status: AgentStatus = .idle, unread: Int = 0, openQuestions: Int = 0, attention: Int = 0, contextTokens: Int? = nil, model: String = "", voiceId: String? = nil, link: String? = nil, subagents: [SubView] = [], projectName: String? = nil, alias: String? = nil, persona: String? = nil, activity: AgentActivity? = nil, agenda: [AgendaItem] = [], schedules: [ScheduleItem] = [], pinnedAt: String? = nil, lastMessageAt: String? = nil, deliveredUpTo: Int? = nil, readUpTo: Int? = nil, readMessageId: Int? = nil, look: Look? = nil, baseLook: Look? = nil, projectDir: String? = nil) {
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
        self.projectName = projectName ?? name
        self.alias = alias
        self.persona = persona
        self.activity = activity
        self.agenda = agenda
        self.schedules = schedules
        self.pinnedAt = pinnedAt
        self.lastMessageAt = lastMessageAt
        self.deliveredUpTo = deliveredUpTo
        self.readUpTo = readUpTo
        self.readMessageId = readMessageId
        self.look = look
        self.baseLook = baseLook
        self.projectDir = projectDir
    }

    public var isPinned: Bool { pinnedAt != nil }
    public var pinnedDate: Date? { pinnedAt.flatMap(CrewDate.parse) }
    public var lastMessageDate: Date? { lastMessageAt.flatMap(CrewDate.parse) }
    public var hasAlias: Bool { !(alias ?? "").isEmpty }

    enum CodingKeys: String, CodingKey {
        case id, name, status, unread, openQuestions, attention, contextTokens, model, voiceId, link, subagents
        case projectName, alias, persona, activity, agenda, schedules, pinnedAt, lastMessageAt, deliveredUpTo, readUpTo, readMessageId, look, baseLook, projectDir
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
        projectName = c.lenient(String.self, .projectName) ?? name
        alias = c.lenient(String.self, .alias)
        persona = c.lenient(String.self, .persona)
        activity = c.lenient(AgentActivity.self, .activity)
        agenda = (c.lenient([Lossy<AgendaItem>].self, .agenda) ?? []).compactMap(\.value)
        schedules = (c.lenient([Lossy<ScheduleItem>].self, .schedules) ?? []).compactMap(\.value)
        pinnedAt = c.lenient(String.self, .pinnedAt)
        lastMessageAt = c.lenient(String.self, .lastMessageAt)
        deliveredUpTo = c.lenient(Int.self, .deliveredUpTo)
        readUpTo = c.lenient(Int.self, .readUpTo)
        readMessageId = c.lenient(Int.self, .readMessageId)
        look = c.lenient(Look.self, .look)
        baseLook = c.lenient(Look.self, .baseLook)
        projectDir = c.lenient(String.self, .projectDir).flatMap { (dir: String) -> String? in dir.isEmpty ? nil : dir }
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

    public var speaker: RoomSeat?
    public var floorVersion: Int?
    public var utteranceId: String?

    public init(who: String, text: String, at: String, speaker: RoomSeat? = nil, floorVersion: Int? = nil, utteranceId: String? = nil) {
        self.speaker = speaker
        self.floorVersion = floorVersion
        self.utteranceId = utteranceId
        self.who = who
        self.text = text
        self.at = at
    }

    enum CodingKeys: String, CodingKey {
        case who, text, at, speaker, floorVersion, utteranceId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        speaker = c.lenient(RoomSeat.self, .speaker)
        floorVersion = c.lenient(Int.self, .floorVersion)
        utteranceId = c.lenient(String.self, .utteranceId)
        who = c.lenient(String.self, .who) ?? "agent"
        text = c.lenient(String.self, .text) ?? ""
        at = c.lenient(String.self, .at) ?? ""
    }
}

public struct CallEnvironment: Codable, Hashable, Sendable {
    public var name: String
    public var url: String

    public init(name: String, url: String) {
        self.name = name
        self.url = url
    }
}

public struct CallPeer: Codable, Hashable, Sendable {
    public var agentId: String
    public var name: String
    public var callId: String?
    public var environment: CallEnvironment?
    public var ticket: String?
    public var look: Look?

    public init(agentId: String, name: String, callId: String? = nil, environment: CallEnvironment? = nil, ticket: String? = nil, look: Look? = nil) {
        self.agentId = agentId
        self.name = name
        self.callId = callId
        self.environment = environment
        self.ticket = ticket
        self.look = look
    }

    enum CodingKeys: String, CodingKey {
        case agentId, name, callId, environment, ticket, look
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = try c.decode(String.self, forKey: .agentId)
        name = c.lenient(String.self, .name) ?? ""
        callId = c.lenient(String.self, .callId)
        environment = c.lenient(CallEnvironment.self, .environment)
        ticket = c.lenient(String.self, .ticket)
        look = c.lenient(Look.self, .look)
    }
}

public struct CallOrigin: Codable, Hashable, Sendable {
    public var agentId: String
    public var name: String
    public var callId: String?
    public var environment: CallEnvironment?
    public var ticket: String?
    public var note: String?

    public init(agentId: String, name: String, callId: String? = nil, environment: CallEnvironment? = nil, ticket: String? = nil, note: String? = nil) {
        self.agentId = agentId
        self.name = name
        self.callId = callId
        self.environment = environment
        self.ticket = ticket
        self.note = note
    }

    public init(_ peer: CallPeer, note: String? = nil) {
        self.init(agentId: peer.agentId, name: peer.name, callId: peer.callId, environment: peer.environment, ticket: peer.ticket, note: note)
    }

    public var peer: CallPeer {
        CallPeer(agentId: agentId, name: name, callId: callId, environment: environment, ticket: ticket)
    }

    enum CodingKeys: String, CodingKey {
        case note
    }

    public init(from decoder: Decoder) throws {
        let peer = try CallPeer(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(peer, note: c.lenient(String.self, .note))
    }

    public func encode(to encoder: Encoder) throws {
        try peer.encode(to: encoder)
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(note, forKey: .note)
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
    public var from: CallOrigin?
    public var to: CallPeer?
    public var room: [RoomSeat]?
    public var floor: MeetingFloor?
    public var firstAt: String?

    public init(id: String, agentId: String, direction: CallDirection, status: CallStatus, reason: String? = nil, startedAt: String, endedAt: String? = nil, transcript: [TranscriptLine] = [], from: CallOrigin? = nil, to: CallPeer? = nil, room: [RoomSeat]? = nil, firstAt: String? = nil, floor: MeetingFloor? = nil) {
        self.floor = floor
        self.id = id
        self.agentId = agentId
        self.direction = direction
        self.status = status
        self.reason = reason
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.transcript = transcript
        self.from = from
        self.to = to
        self.room = room
        self.firstAt = firstAt
    }

    public var isLive: Bool { status == .active || status == .ringing }

    public var localSpeakerId: String? {
        guard let speaker = floor?.activeSpeaker else { return agentId }
        return speaker.environment == nil ? speaker.agentId : nil
    }

    public var firstDate: Date? {
        firstAt.flatMap(CrewDate.parse)
    }

    public func keeping(_ earlier: CallView?, fromHistory: Bool = false) -> CallView {
        guard let earlier, earlier.id == id else { return self }
        if status == .active, let floor = earlier.floor, earlier.status == .ended || (self.floor?.revision ?? -1) < floor.revision { return earlier }
        var merged = self
        if fromHistory, status == .active, earlier.floor != nil {
            if floor?.revision == earlier.floor?.revision { return earlier }
            merged.transcript = earlier.transcript
        }
        if merged.floor == nil { merged.floor = earlier.floor }
        if merged.room == nil { merged.room = earlier.room }
        if merged.firstAt == nil { merged.firstAt = earlier.firstAt }
        return merged
    }

    enum CodingKeys: String, CodingKey {
        case id, agentId, direction, status, reason, startedAt, endedAt, transcript, from, to, room, firstAt, floor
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
        from = c.lenient(CallOrigin.self, .from)
        to = c.lenient(CallPeer.self, .to)
        floor = c.lenient(MeetingFloor.self, .floor)
        room = c.lenient([Lossy<RoomSeat>].self, .room).map { RoomSeat.room($0.compactMap(\.value)) }
        firstAt = c.lenient(String.self, .firstAt)
    }
}

public struct Message: Codable, Hashable, Sendable, Identifiable {
    public var id: Int
    public var agentId: String
    public var role: MessageRole
    public var kind: MessageKind
    public var body: JSONValue
    public var createdAt: String
    public var updatedAt: String?
    public var topic: String?

    public var changedAt: String { updatedAt ?? createdAt }

    public init(id: Int, agentId: String, role: MessageRole, kind: MessageKind, body: JSONValue, createdAt: String, updatedAt: String? = nil, topic: String? = nil) {
        self.id = id
        self.agentId = agentId
        self.role = role
        self.kind = kind
        self.body = body
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.topic = topic
    }

    enum CodingKeys: String, CodingKey {
        case id, agentId, role, kind, body, createdAt, updatedAt, topic
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        agentId = try c.decode(String.self, forKey: .agentId)
        role = c.lenient(MessageRole.self, .role) ?? .system
        kind = c.lenient(MessageKind.self, .kind) ?? .notice
        body = c.lenient(JSONValue.self, .body) ?? .null
        createdAt = c.lenient(String.self, .createdAt) ?? ""
        updatedAt = c.lenient(String.self, .updatedAt)
        topic = c.lenient(String.self, .topic)
    }
}

struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}
