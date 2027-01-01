import CrewKit
import Foundation

extension CrewModel {
    func meetingLayout(_ session: CallSession) -> MeetingLayout? {
        guard !session.moving, let id = session.callId, let floor = calls.line.state.calls[id]?.floor else { return nil }
        return MeetingLayout(floor: floor, anchor: session.agentId, home: calls.line.home,
                             agents: calls.line.state.agents, pressed: calls.pending, offline: calls.connection != .open)
    }

    func speakerActivity(_ session: CallSession) -> AgentActivity? {
        if let speaker = meetingLayout(session)?.active {
            guard speaker.tile.local, let id = speaker.tile.agentId else { return nil }
            return calls.line.state.agent(id)?.activity
        }
        return calls.line.state.agent(session.agentId)?.activity
    }

    func roomLayout(_ session: CallSession, now: Date) -> RoomLayout {
        RoomLayout.of(roomInput(session, now: now))
    }

    func roomInput(_ session: CallSession, now: Date) -> RoomInput {
        if session.moving, let transfer = session.transfer {
            let online = RoomOnLine(agentId: transfer.agentId, name: transfer.to, server: transfer.server, look: transfer.look)
            return RoomInput(room: session.room, onLine: online, servers: calls.line.servers, current: transfer.fromServer, movedAt: transfer.at, joining: true, locked: true, now: now)
        }
        let agents: [AgentView] = calls.line.state.agents
        let waiting: Set<String> = agents.reduce(into: Set<String>()) { (found: inout Set<String>, agent: AgentView) in
            found.formUnion(AgentPanelModel.waitingSubs(agent: agent, messages: calls.line.state.messages(for: agent.id)))
        }
        let own: Set<String> = Set([session.callId].compactMap { $0 } + session.legs)
        let carried: Look? = session.transfer.flatMap { $0.agentId == session.agentId ? $0.look : nil }
        let online = RoomOnLine(agentId: session.agentId, name: callName(session), look: calls.line.state.agent(session.agentId)?.look ?? carried)
        return RoomInput(
            room: session.room,
            onLine: online,
            agents: agents,
            busy: RoomInput.busy(calls.line.state.calls, own: own),
            tasks: RoomTaskEntry.of(agents, waiting: waiting),
            servers: calls.line.servers,
            current: calls.line.home,
            movedAt: session.transfer?.at,
            joining: session.joining != nil,
            pending: calls.pending,
            locked: session.callId == nil,
            now: now
        )
    }
}
