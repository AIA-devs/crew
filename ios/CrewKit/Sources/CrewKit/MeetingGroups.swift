import Foundation

public struct MeetingContact: Codable, Hashable, Identifiable, Sendable {
    public struct ID: Codable, Hashable, Sendable {
        public let origin: URL
        public let agentId: String
    }

    public let id: ID
    public let server: String
    public let name: String
    public let task: Bool
    public var label: String { task ? "Task bird · \(server)" : "\(name) · \(server) (\(id.agentId))" }

    init(origin: URL, agentId: String, server: String, name: String, task: Bool = false) {
        id = ID(origin: origin, agentId: agentId)
        self.server = server
        self.name = name
        self.task = task
    }
}

public struct MeetingPlan: Equatable, Sendable {
    public let socket: URL
    public let agentId: String
    public let participants: [SwitchTarget]
    public let servers: [EnvironmentChoice]
}

public struct MeetingDirectory: Sendable {
    private struct Response: Decodable {
        struct Server: Decodable {
            struct Agent: Decodable {
                let id: String
                let name: String
                let inCall: Bool
            }
            let name: String
            let url: String
            let local: Bool
            let agents: [Agent]
            let error: String?
        }
        let servers: [Server]
    }

    public let servers: [EnvironmentChoice]
    public let contacts: [MeetingContact]
    public let busy: Set<MeetingContact.ID>
    public let unavailable: [String]
    public let home: URL

    public init(data: Data, socket: URL) throws {
        let response = try JSONDecoder().decode(Response.self, from: data)
        guard FileEndpoint.httpBase(socket: socket) != nil,
              response.servers.filter(\.local).count == 1 else { throw URLError(.badServerResponse) }
        var servers: [EnvironmentChoice] = []
        var contacts: [MeetingContact] = []
        var busy = Set<MeetingContact.ID>()
        var unavailable: [String] = []
        var ids = Set<MeetingContact.ID>()
        for server in response.servers {
            let url = server.local ? socket : Environments.socket(web: server.url)
            guard let url, let origin = FileEndpoint.httpBase(socket: url), !server.name.isEmpty, Environments.named(servers, server.name) == nil,
                  Environments.current(servers, socket: url) == nil else { throw URLError(.badServerResponse) }
            servers.append(EnvironmentChoice(name: server.name, socket: url))
            if server.error != nil {
                unavailable.append(server.name)
                continue
            }
            for agent in server.agents {
                let contact = MeetingContact(origin: origin, agentId: agent.id, server: server.name, name: agent.name)
                guard !agent.id.isEmpty, ids.insert(contact.id).inserted else { throw URLError(.badServerResponse) }
                contacts.append(contact)
                if agent.inCall { busy.insert(contact.id) }
            }
        }
        self.home = socket
        self.servers = servers
        self.contacts = contacts
        self.busy = busy
        self.unavailable = unavailable
    }

    public func contains(_ contact: MeetingContact) -> Bool {
        !contact.task && contacts.contains { $0.id == contact.id }
    }

    public func plan(_ group: [MeetingContact]) -> MeetingPlan? {
        guard (2...RoomSeat.maxSeats).contains(group.count),
              Set(group.map(\.id)).count == group.count,
              let first = group.first, let host = Environments.current(servers, socket: first.id.origin) else { return nil }
        var targets: [SwitchTarget] = []
        for saved in group {
            guard contains(saved), !busy.contains(saved.id),
                  let current = Environments.current(servers, socket: saved.id.origin) else { return nil }
            let id = saved.id.agentId
            targets.append(current == host ? .agent(id) : .server(current.name, agentId: id))
        }
        return MeetingPlan(socket: host.socket, agentId: first.id.agentId, participants: targets, servers: servers)
    }
}

public struct RecentMeeting: Codable, Equatable, Identifiable, Sendable {
    public let host: URL
    public let room: String
    public let date: Date
    public let birds: [MeetingContact]
    public var id: String { host.absoluteString + "/" + room }
}

public struct MeetingHistory: Codable, Equatable, Sendable {
    public private(set) var recent: [RecentMeeting] = []

    public init() {}

    @discardableResult
    public mutating func record(_ floor: MeetingFloor, anchor: String, socket: URL, server: String, date: Date) -> Bool {
        guard let origin = FileEndpoint.httpBase(socket: socket) else { return false }
        let earlier = recent.first { $0.host == origin && $0.room == floor.roomId }
        var birds = earlier?.birds ?? []
        var tasks = Set<MeetingContact.ID>()
        for seat in floor.participants + [floor.activeSpeaker] {
            let address: URL
            if let remote = seat.environment {
                guard let url = Environments.socket(web: remote.url), let base = FileEndpoint.httpBase(socket: url) else { continue }
                address = base
            } else {
                address = origin
            }
            let task = seat.task != nil || seat.taskOnly == true
            let raw = MeetingContact(origin: address, agentId: seat.agentId, server: seat.environment?.name ?? server, name: seat.name)
            let contact: MeetingContact
            if task {
                guard tasks.insert(raw.id).inserted else { continue }
                let index = tasks.filter { $0.origin == raw.id.origin }.count
                contact = MeetingContact(origin: address, agentId: "#task-\(index)", server: raw.server, name: "Task bird", task: true)
            } else {
                contact = raw
            }
            if let index = birds.firstIndex(where: { $0.id == contact.id }) {
                birds[index] = contact
            } else if seat.environment == nil && seat.agentId == anchor {
                birds.insert(contact, at: 0)
            } else {
                birds.append(contact)
            }
        }
        guard birds.count > 1, birds != earlier?.birds else { return false }
        recent.removeAll { $0.host == origin && $0.room == floor.roomId }
        recent.insert(RecentMeeting(host: origin, room: floor.roomId, date: earlier?.date ?? date, birds: birds), at: 0)
        recent = Array(recent.prefix(20))
        return true
    }
}
