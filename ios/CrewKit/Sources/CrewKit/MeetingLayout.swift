import Foundation

public struct MeetingOrchestrator: Identifiable, Hashable, Sendable {
    public let id: String
    public let project: Bool
    public let name: String
    public let tile: RoomTile?
    public let error: String?
    public let active: Bool

    public var kind: String { project ? "Project" : "Server" }

    fileprivate static func rows(_ scopes: [MeetingScope], home: String?, live: String, blocked: Bool, pressed: String?) -> [Self] {
        func isLocal(_ scope: MeetingScope) -> Bool {
            scope.local ?? (scope.environment == nil || scope.environment?.lowercased() == home?.lowercased())
        }
        func key(_ scope: MeetingScope) -> String {
            [scope.kind, isLocal(scope) ? "" : (scope.environment ?? ""), scope.name].joined(separator: "\u{1f}").lowercased()
        }
        let byKey = Dictionary(grouping: scopes, by: key)
        var seen = Set<String>()
        let rows: [Self] = scopes.compactMap { scope in
            let id = key(scope)
            guard seen.insert(id).inserted, scope.kind == "server" || scope.kind == "project" else { return nil }
            let project = scope.kind == "project"
            let environment = scope.environment?.trimmingCharacters(in: .whitespacesAndNewlines)
            let local = isLocal(scope)
            let name = [scope.name, project ? (environment ?? home) : nil].compactMap { $0 }.joined(separator: " · ")
            func unavailable(_ error: String) -> Self {
                Self(id: id, project: project, name: name, tile: nil, error: error, active: false)
            }
            if let error = scope.error, !error.isEmpty { return unavailable(error) }
            guard byKey[id]?.count == 1 else { return unavailable("Ambiguous orchestrator") }
            guard let agentId = scope.agentId, !agentId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return unavailable("No orchestrator assigned")
            }
            guard local || environment?.isEmpty == false else { return unavailable("Server unavailable") }
            let agent = scope.agentName.flatMap { $0.isEmpty ? nil : $0 } ?? agentId
            let place = local ? nil : environment
            let target = place.map { SwitchTarget.server($0, agentId: agentId) } ?? .agent(agentId)
            let address = MeetingLayout.key(agentId, place: place)
            let active = address == live
            let tile = RoomTile(key: "scope:\(id)", kind: .agent, who: address, agentId: agentId, name: agent, local: local,
                                caption: name, brief: name, place: place, label: "Switch to \(agent) for \(name)",
                                to: target, press: !active && !blocked, pending: pressed == "scope:\(id)")
            return Self(id: id, project: project, name: name, tile: tile, error: nil, active: active)
        }
        return rows.sorted { !$0.project && $1.project }
    }
}

public struct MeetingBird: Identifiable, Hashable, Sendable {
    public let tile: RoomTile
    public let host: Bool
    public let orchestrator: Bool
    public let active: Bool
    public let server: String?
    public fileprivate(set) var position: Int?

    public var id: String { tile.key }
    public var name: String { tile.name }
    public var identity: String { [name, server].compactMap { $0 }.joined(separator: " · ") }
    public var roles: String {
        [host ? "Host" : nil, orchestrator ? "Orchestrator" : nil].compactMap { $0 }.joined(separator: " · ")
    }
    public var roleSuffix: String { roles.isEmpty ? "" : ", " + roles }
    public var handLabel: String {
        guard tile.hand else { return "" }
        return position.map { "Raised hand, number \($0)" } ?? "Raised hand"
    }
}

public struct MeetingLayout: Sendable {
    public let active: MeetingBird
    public let others: [MeetingBird]
    public let pending: String?
    public let locked: Bool
    public let orchestrators: [MeetingOrchestrator]?

    public var birds: [MeetingBird] { [active] + others }

    public init(floor: MeetingFloor, anchor: String, home: String?, agents: [AgentView], pressed: String?, offline: Bool) {
        let home = home ?? floor.scopes?.first { $0.local == true && $0.kind == "server" }?.name
        let blocked = offline || floor.pendingSpeaker != nil || floor.pendingVersion != nil || pressed != nil
        let live = Self.key(floor.activeSpeaker, home: home)
        let joining = floor.pendingSpeaker.map { Self.key($0, home: home) }
        let choices = floor.scopes.map { MeetingOrchestrator.rows($0, home: home, live: live, blocked: blocked, pressed: pressed) }
        orchestrators = choices
        func displayName(_ seat: RoomSeat) -> String {
            guard Self.remote(seat, home: home) == nil else { return seat.name }
            return agents.first { $0.id == seat.agentId }?.name ?? seat.name
        }
        let seats = floor.participants + [floor.activeSpeaker]
        func bird(_ seat: RoomSeat) -> MeetingBird {
            let key = Self.key(seat, home: home)
            let place = Self.remote(seat, home: home)
            let agent = place == nil ? agents.first { $0.id == seat.agentId } : nil
            let raw = displayName(seat)
            let duplicate = seats.contains {
                $0.agentId != seat.agentId && Self.remote($0, home: home)?.lowercased() == place?.lowercased() &&
                displayName($0).caseInsensitiveCompare(raw) == .orderedSame
            }
            let name = duplicate ? "\(raw) (\(seat.agentId))" : raw
            let server = place ?? home
            let label = [name, server].compactMap { $0 }.joined(separator: " on ")
            let target = place.map { SwitchTarget.server($0, agentId: seat.agentId) } ?? .agent(seat.agentId)
            let tile = RoomTile(
                key: key, kind: .agent, who: key, agentId: seat.agentId, name: name,
                look: agent?.look ?? seat.look, local: place == nil, caption: server ?? "", brief: server ?? "",
                place: place, label: "Switch to \(label)", to: target, press: key != live && !blocked,
                pending: key == joining || (joining == nil && key == pressed), hand: key != live && seat.handRaised == true
            )
            let designated = choices?.contains { $0.tile?.who == key } == true
            return MeetingBird(tile: tile, host: seat.agentId == anchor && place == nil, orchestrator: designated, active: key == live, server: server)
        }
        active = bird(floor.activeSpeaker)
        var seen = Set([live])
        var queue: [(bird: MeetingBird, order: Int)] = []
        var rest: [MeetingBird] = []
        for seat in floor.participants {
            let item = bird(seat)
            guard seen.insert(item.id).inserted else { continue }
            if item.tile.hand {
                queue.append((item, seat.handOrder ?? Int.max))
            } else if item.host {
                rest.insert(item, at: 0)
            } else {
                rest.append(item)
            }
        }
        queue.sort { $0.order < $1.order }
        let raised = queue.enumerated().map { index, entry in
            var item = entry.bird
            item.position = queue.count > 1 ? index + 1 : nil
            return item
        }
        let candidates = raised + rest
        others = candidates
        pending = floor.pendingSpeaker.map { bird($0).identity } ?? candidates.first { $0.tile.pending }?.identity
            ?? choices?.first { $0.tile?.pending == true }?.tile?.name
        locked = blocked
    }

    private static func remote(_ seat: RoomSeat, home: String?) -> String? {
        guard let place = seat.environment?.name, place.lowercased() != home?.lowercased() else { return nil }
        return place
    }

    private static func key(_ seat: RoomSeat, home: String?) -> String {
        key(seat.agentId, place: remote(seat, home: home))
    }

    fileprivate static func key(_ agentId: String, place: String?) -> String {
        "bird:\(place?.lowercased() ?? "")/\(agentId)"
    }

    public func directory(_ input: RoomInput) -> [RoomGroup] {
        var source = input
        source.locked = locked || source.locked
        let places = birds.map(\.tile)
        return RoomLayout.of(source).groups.compactMap { group in
            guard group.id != .left, group.id != .servers || orchestrators == nil else { return nil }
            let tiles = group.tiles.filter { tile in
                switch tile.to {
                case .agent(let id):
                    return !input.busy.contains(id) && !places.contains { $0.to == .agent(id) }
                case .server(let name, _):
                    guard let front = Environments.named(input.servers, name)?.front else { return true }
                    return !places.contains { $0.place?.lowercased() == name.lowercased() && $0.agentId == front.agentId }
                case .thread:
                    return true
                }
            }
            let labeled = tiles.map { tile in
                guard case .agent(let id) = tile.to,
                      input.agents.contains(where: { $0.id != id && $0.name.caseInsensitiveCompare(tile.name) == .orderedSame }) else { return tile }
                var choice = tile
                choice.name += " (\(id))"
                choice.label += " (\(id))"
                return choice
            }
            return labeled.isEmpty ? nil : RoomGroup(id: group.id, heading: group.heading, tiles: labeled)
        }
    }

    public static func label(_ speaker: RoomSeat?, fallback: String) -> String {
        guard let speaker else { return fallback }
        return [speaker.name, speaker.environment?.name].compactMap { $0 }.joined(separator: " · ")
    }

    public static func captions(_ transcript: [TranscriptLine], unspoken: [Int], anchorName: String, floor: MeetingFloor? = nil) -> [CallCaption] {
        var lines: [CallCaption] = []
        for index in transcript.indices.reversed() {
            let line = transcript[index]
            if let floor, !floor.matches(line) { continue }
            guard !line.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            let name = label(line.speaker ?? floor?.activeSpeaker, fallback: anchorName)
            lines.append(CallCaptions.caption(line, index: index, unspoken: unspoken, agentName: name))
            if lines.count == 2 { break }
        }
        return lines.reversed()
    }
}

public struct MeetingGeometry: Sendable {
    public let sideRail: Bool
    public let compact: Bool
    public let verticalControls: Bool
    public let railSize: Double
    public let directoryWidth: Double?
    public let control: Double
    public let gutter: Double
    public let gap: Double
    public let endWidth: Double
    public let captionHeight: Double

    public init(width: Double, height: Double, expanded: Bool = false) {
        compact = height < 490 && width >= 480
        verticalControls = expanded && compact && height >= 260
        sideRail = width >= 720 || compact
        railSize = sideRail ? min(236, max(124, width * 0.21)) : max(0, min(134, max(96, height * 0.16), (width - 28) / 2.72))
        directoryWidth = sideRail ? min(300, max(224, railSize + 60)) : nil
        control = width < 360 || height < 490 ? 44 : 50
        gutter = width < 360 ? 8 : 12
        gap = verticalControls ? 4 : (width < 360 ? 6 : 10)
        endWidth = control + 20
        captionHeight = expanded && compact ? 26 : (height < 490 ? 46 : (height < 660 ? 60 : 90))
    }
}
