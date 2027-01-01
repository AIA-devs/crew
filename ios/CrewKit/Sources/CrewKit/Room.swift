import Foundation

public struct SeatTask: Codable, Hashable, Sendable {
    public var threadId: String
    public var title: String

    public init(threadId: String, title: String) {
        self.threadId = threadId
        self.title = title
    }

    init?(_ value: JSONValue?) {
        guard let threadId = value?["threadId"]?.stringValue, !threadId.isEmpty else { return nil }
        self.init(threadId: threadId, title: value?["title"]?.stringValue ?? "")
    }
}

public enum SeatState: String, Codable, Hashable, Sendable {
    case here
    case left
}

public struct RoomSeat: Codable, Hashable, Sendable {
    public static let maxSeats = 12

    public var agentId: String
    public var name: String
    public var look: Look?
    public var environment: CallEnvironment?
    public var task: SeatTask?
    public var taskOnly: Bool?
    public var state: SeatState
    public var leftAt: Double?
    public var handRaised: Bool?
    public var handOrder: Int?

    public init(agentId: String, name: String, look: Look? = nil, environment: CallEnvironment? = nil, task: SeatTask? = nil, state: SeatState, leftAt: Double? = nil, handRaised: Bool? = nil, handOrder: Int? = nil) {
        self.agentId = agentId
        self.name = name
        self.look = look
        self.environment = environment
        self.task = task
        self.state = state
        self.leftAt = leftAt
        self.handRaised = handRaised
        self.handOrder = handOrder
    }

    public var leftDate: Date? {
        leftAt.map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    enum CodingKeys: String, CodingKey {
        case agentId, name, look, environment, task, taskOnly, state, leftAt, handRaised, handOrder
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let agentId = try c.decode(String.self, forKey: .agentId)
        guard !agentId.isEmpty else { throw DecodingError.dataCorruptedError(forKey: .agentId, in: c, debugDescription: "empty agent id") }
        self.agentId = agentId
        let name = c.lenient(String.self, .name) ?? ""
        self.name = name.isEmpty ? agentId : name
        handRaised = c.lenient(Bool.self, .handRaised)
        handOrder = c.lenient(Int.self, .handOrder)
        look = c.lenient(Look.self, .look) ?? c.lenient(String.self, .look).flatMap(Look.from(key:))
        environment = c.lenient(CallEnvironment.self, .environment)
        taskOnly = c.lenient(Bool.self, .taskOnly)
        task = c.lenient(SeatTask.self, .task).flatMap { $0.threadId.isEmpty ? nil : $0 }
        state = c.lenient(SeatState.self, .state) ?? .left
        leftAt = c.lenient(Double.self, .leftAt).flatMap { $0.isFinite ? $0 : nil }
    }

    init?(_ value: JSONValue?) {
        guard let value, let agentId = value["agentId"]?.stringValue, !agentId.isEmpty else { return nil }
        var environment: CallEnvironment?
        if let name = value["environment"]?["name"]?.stringValue, let url = value["environment"]?["url"]?.stringValue {
            environment = CallEnvironment(name: name, url: url)
        }
        let name = value["name"]?.stringValue ?? ""
        let leftAt = value["leftAt"]?.doubleValue
        self.init(
            agentId: agentId,
            name: name.isEmpty ? agentId : name,
            look: value["look"]?.stringValue.flatMap(Look.from(key:)),
            environment: environment,
            task: SeatTask(value["task"]),
            state: value["state"]?.stringValue == "here" ? .here : .left,
            leftAt: leftAt.flatMap { $0.isFinite ? $0 : nil },
            handRaised: value["handRaised"]?.boolValue,
            handOrder: value["handOrder"]?.intValue
        )
        taskOnly = value["taskOnly"]?.boolValue
    }

    public static func room(_ seats: [RoomSeat]) -> [RoomSeat] {
        var out: [RoomSeat] = []
        var here = false
        for seat in seats.prefix(maxSeats) {
            var seat = seat
            if seat.state == .here {
                if here {
                    seat.state = .left
                } else {
                    here = true
                    seat.leftAt = nil
                }
            }
            out.append(seat)
        }
        return out
    }

    static func room(_ value: JSONValue?) -> [RoomSeat]? {
        guard let items = value?.arrayValue else { return nil }
        return room(items.compactMap { RoomSeat($0) })
    }
}

public struct MeetingScope: Codable, Hashable, Sendable {
    public var kind: String
    public var name: String
    public var environment: String?
    public var agentId: String?
    public var agentName: String?
    public var error: String?
    public var local: Bool?

    public init(kind: String, name: String, environment: String?, agentId: String?, agentName: String?, error: String? = nil, local: Bool? = nil) {
        self.kind = kind
        self.name = name
        self.environment = environment
        self.agentId = agentId
        self.agentName = agentName
        self.error = error
        self.local = local
    }

    init?(_ value: JSONValue) {
        guard let kind = value["kind"]?.stringValue, let name = value["name"]?.stringValue else { return nil }
        self.init(kind: kind, name: name, environment: value["environment"]?.stringValue, agentId: value["agentId"]?.stringValue,
                  agentName: value["agentName"]?.stringValue, error: value["error"]?.stringValue, local: value["local"]?.boolValue)
    }
}

public struct MeetingFloor: Codable, Hashable, Sendable {
    public var scopes: [MeetingScope]?
    public var roomId: String
    public var floorVersion: Int
    public var pendingVersion: Int?
    public var revision: Int
    public var activeSpeaker: RoomSeat
    public var pendingSpeaker: RoomSeat?
    public var participants: [RoomSeat]

    func matches(_ speaker: RoomSeat?, version: Int?) -> Bool {
        guard version == floorVersion else { return false }
        guard let speaker else { return true }
        return speaker.agentId == activeSpeaker.agentId &&
            speaker.environment?.name.lowercased() == activeSpeaker.environment?.name.lowercased()
    }

    func matches(_ line: TranscriptLine) -> Bool {
        matches(line.speaker, version: line.floorVersion ?? (line.speaker == nil ? 1 : floorVersion))
    }

    public init(roomId: String, floorVersion: Int, revision: Int, activeSpeaker: RoomSeat, pendingSpeaker: RoomSeat? = nil, participants: [RoomSeat], scopes: [MeetingScope]? = nil) {
        self.scopes = scopes
        self.roomId = roomId
        self.floorVersion = floorVersion
        self.revision = revision
        self.activeSpeaker = activeSpeaker
        self.pendingSpeaker = pendingSpeaker
        self.participants = participants
    }

    init?(_ value: JSONValue?) {
        guard let value, let id = value["roomId"]?.stringValue, let version = value["floorVersion"]?.intValue,
              let revision = value["revision"]?.intValue, let speaker = RoomSeat(value["activeSpeaker"]),
              let seats = RoomSeat.room(value["participants"]) else { return nil }
        self.init(roomId: id, floorVersion: version, revision: revision, activeSpeaker: speaker, pendingSpeaker: RoomSeat(value["pendingSpeaker"]), participants: seats)
        pendingVersion = value["pendingVersion"]?.intValue
        scopes = value["scopes"]?.arrayValue?.compactMap { MeetingScope($0) }
    }
}
