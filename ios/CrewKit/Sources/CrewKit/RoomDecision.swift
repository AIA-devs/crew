import Foundation

extension RoomLayout {
    public static func of(_ input: RoomInput) -> RoomLayout {
        let decision = RoomDecision(input)
        let seats: [RoomSeat] = decision.seated()
        let groups: [RoomGroup] = [
            RoomGroup(id: .left, heading: "Were here", tiles: decision.pressable(decision.leftTiles(seats))),
            RoomGroup(id: .here, heading: input.current.map { "On \($0)" } ?? "On this server", tiles: decision.pressable(decision.hereTiles(seats))),
            RoomGroup(id: .servers, heading: "Other servers", tiles: decision.pressable(decision.serverTiles())),
        ].filter { !$0.tiles.isEmpty }
        return RoomLayout(label: decision.presenter(seats) ?? input.current, count: seats.count, large: decision.large(seats[0]), groups: groups)
    }
}

struct RoomDecision {
    let input: RoomInput

    init(_ input: RoomInput) {
        self.input = input
    }

    func place(_ environment: CallEnvironment?) -> String? {
        place(environment?.name)
    }

    func place(_ name: String?) -> String? {
        guard let name, !name.isEmpty else { return nil }
        if let current = input.current, current.caseInsensitiveCompare(name) == .orderedSame { return nil }
        return name
    }

    func who(_ agentId: String, _ place: String?) -> String {
        "\(place ?? "")/\(agentId)"
    }

    func same(_ seat: RoomSeat, _ online: RoomOnLine) -> Bool {
        seat.agentId == online.agentId && place(seat.environment) == place(online.server)
    }

    func agent(_ seat: RoomSeat) -> AgentView? {
        guard place(seat.environment) == nil else { return nil }
        return input.agents.first { $0.id == seat.agentId }
    }

    func seated() -> [RoomSeat] {
        let room: [RoomSeat] = input.room ?? []
        if let here = room.first(where: { $0.state == .here }), same(here, input.onLine) {
            return [here] + room.filter { $0 != here }
        }
        let at: Double = (input.movedAt ?? input.now).timeIntervalSince1970 * 1000
        let back: RoomSeat? = room.first { same($0, input.onLine) }
        let environment: CallEnvironment? = input.onLine.server.map { CallEnvironment(name: $0, url: "") }
        let arriving = RoomSeat(agentId: input.onLine.agentId, name: input.onLine.name, look: input.onLine.look ?? back?.look, environment: environment, task: back?.task, state: .here)
        let rest: [RoomSeat] = room.filter { !same($0, input.onLine) }.map { seat in
            guard seat.state == .here else { return seat }
            var gone = seat
            gone.state = .left
            gone.leftAt = at
            return gone
        }
        return Array(([arriving] + rest).prefix(RoomSeat.maxSeats))
    }

    func large(_ seat: RoomSeat) -> RoomLarge {
        let away: String? = place(seat.environment)
        let agent: AgentView? = agent(seat)
        let model: String? = agent.map { AgentPanelModel.modelLabel($0.model) }.flatMap { $0.isEmpty ? nil : $0 }
        return RoomLarge(
            key: "large:\(who(seat.agentId, away))",
            who: who(seat.agentId, away),
            agentId: seat.agentId,
            remote: away != nil,
            name: agent?.name ?? seat.name,
            look: agent?.look ?? seat.look,
            task: seat.task.map { $0.title.isEmpty ? $0.threadId : $0.title },
            server: away ?? (input.servers.count >= 2 ? input.current : nil),
            model: model,
            joining: input.joining
        )
    }

    func leftTiles(_ seats: [RoomSeat]) -> [RoomTile] {
        seats.filter { $0.state == .left }
            .enumerated()
            .sorted { lhs, rhs in
                let a: Double = lhs.element.leftAt ?? -.infinity
                let b: Double = rhs.element.leftAt ?? -.infinity
                return a == b ? lhs.offset < rhs.offset : a > b
            }
            .map { seatTile($0.element) }
    }

    func seatTile(_ seat: RoomSeat) -> RoomTile {
        let away: String? = place(seat.environment)
        let agent: AgentView? = agent(seat)
        let name: String = agent?.name ?? seat.name
        let busy: Bool = away == nil && input.busy.contains(seat.agentId)
        let left: String = RoomText.leftAgo(seat.leftDate, now: input.now)
        let short: String = seat.leftDate.map { RoomText.ago($0, now: input.now) } ?? "left"
        let caption: String = busy ? RoomText.inAnotherCall() : (away.map { "\($0) · \(left)" } ?? left)
        let brief: String = busy ? caption : (away.map { "\($0) · \(short)" } ?? left)
        var tile = RoomTile(
            key: "seat:\(who(seat.agentId, away))",
            kind: .seat,
            who: who(seat.agentId, away),
            agentId: seat.agentId,
            name: name,
            look: agent?.look ?? seat.look,
            local: agent != nil,
            caption: caption,
            brief: brief,
            place: away,
            label: "Bring \(name) in",
            to: away.map { SwitchTarget.server($0, agentId: seat.agentId) } ?? .agent(seat.agentId)
        )
        tile.dim = true
        tile.busy = busy
        return tile
    }

    func hereTiles(_ seats: [RoomSeat]) -> [RoomTile] {
        let local: Set<String> = Set(seats.filter { place($0.environment) == nil }.map(\.agentId))
        let seatedTasks: Set<String> = Set(seats.compactMap { $0.task?.threadId })
        let open: [RoomTaskEntry] = input.tasks.filter { !seatedTasks.contains($0.threadId) }
        let raised: [RoomTile] = open.filter { input.reports.contains($0.threadId) }.map { taskTile($0, hand: true) }
        let bench: [RoomTile] = input.agents.filter { !local.contains($0.id) && $0.id != input.onLine.agentId }.map(agentTile)
        let rest: [RoomTile] = open.filter { !input.reports.contains($0.threadId) }.prefix(RoomTaskEntry.maxShown).map { taskTile($0, hand: false) }
        return raised + bench + rest
    }

    func agentTile(_ agent: AgentView) -> RoomTile {
        let call: CallView? = input.busy.contains(agent.id) ? CallView(id: "", agentId: agent.id, direction: .incoming, status: .active, startedAt: "") : nil
        let status: AgentStatusLine = AgentStatusLine.of(agent, call: call)
        var tile = RoomTile(
            key: "agent:\(agent.id)",
            kind: .agent,
            who: who(agent.id, nil),
            agentId: agent.id,
            name: agent.name,
            look: agent.look,
            local: true,
            caption: status.text,
            brief: status.text,
            label: "Bring \(agent.name) in",
            to: .agent(agent.id)
        )
        tile.dot = call != nil ? .call : RoomDecision.dot(status.tone)
        return tile
    }

    static func dot(_ tone: AgentStatusLine.Tone) -> StatusDot {
        switch tone {
        case .wait: return .wait
        case .work: return .work
        case .quiet: return .quiet
        case .refresh: return .refresh
        case .error: return .error
        }
    }

    func taskTile(_ task: RoomTaskEntry, hand: Bool) -> RoomTile {
        let caption: String = hand ? "report ready" : task.tone.label
        var tile = RoomTile(key: "task:\(task.threadId)", kind: .task, name: task.title, local: true, caption: caption, brief: caption, owner: task.owner, label: "Bring \(task.title) in", to: .thread(task.threadId))
        tile.tone = task.tone
        tile.hand = hand
        return tile
    }

    func serverTiles() -> [RoomTile] {
        input.servers.filter { place($0.name) != nil }.map { server in
            let front: String = server.front?.name ?? ""
            return RoomTile(key: "server:\(server.name)", kind: .server, name: server.name, local: false, caption: front, brief: front, label: "Go to \(server.name)", to: .server(server.name, agentId: nil))
        }
    }

    func pressable(_ tiles: [RoomTile]) -> [RoomTile] {
        tiles.map { tile in
            var tile = tile
            tile.pending = tile.key == input.pending
            tile.press = !input.locked && input.pending == nil && !tile.busy
            return tile
        }
    }

    func presenter(_ seats: [RoomSeat]) -> String? {
        guard let presenting = input.presenting else { return nil }
        let name: String? = input.agents.first { $0.id == presenting }?.name ?? seats.first { $0.agentId == presenting }?.name
        return name.map { "\($0) is presenting" }
    }
}
