import Foundation

extension CallMachine {
    public mutating func serverChanged(_ url: URL, now: Date) -> [CallEffect] {
        run {
            $0.socket = url
            guard let move = $0.move, move.target.socket.absoluteString == url.absoluteString, !move.arrived else { return }
            $0.move?.arrived = true
            if $0.connected && !$0.awaitingSnapshot { $0.startMoved(now: now) }
        }
    }

    public mutating func refuseMove(now: Date) -> [CallEffect] {
        run { $0.failMove(now: now) }
    }

    public mutating func departureDue(now: Date) -> [CallEffect] {
        run {
            guard let departure = $0.departure, now >= departure.deadline else { return }
            $0.finishDeparture()
        }
    }

    public var departing: Bool { departure != nil }

    var bufferedVoice: Data? {
        if meetingVersion != nil { return nil }
        let phrases: [Data] = buffered.map(\.wav)
        return phrases.isEmpty ? nil : Wav.join(phrases)
    }

    mutating func depart(agentId: String, name: String, ticket: String, server: EnvironmentChoice, now: Date) {
        guard let session else { return }
        let target = CallServerSwitch(socket: server.socket, server: server.name, agentId: agentId, ticket: ticket, origin: session.agentId, from: self.name(session.agentId, ""), to: name.isEmpty ? agentId : name)
        let here: String? = Environments.current(servers, socket: socket)?.name
        let look: Look? = session.callId.flatMap { calls[$0]?.to?.look }
        leave(for: nil, agentId: agentId, transfer: CallTransfer(from: target.from, to: target.to, agentId: agentId, server: target.server, fromServer: here, look: look, at: now, arrived: false))
        self.session?.moving = true
        startClientId = nil
        move = CallMove(target: target, arrived: false, deadline: now.addingTimeInterval(CallMachine.moveTimeout))
        effects.append(.switchServer(target))
    }

    mutating func startMoved(now: Date) {
        guard let move, move.arrived, session?.callId == nil else { return }
        let clientId: String = startClientId ?? ClientID.make()
        if startClientId == nil { self.move?.deadline = now.addingTimeInterval(CallMachine.moveTimeout) }
        startClientId = clientId
        send(.callStart(agentId: move.target.agentId, clientId: clientId, ticket: move.target.ticket))
    }

    mutating func failMove(now: Date) {
        guard session != nil, let move else { return }
        let voice: Data? = bufferedVoice
        abandon(now: now)
        let waits: Bool = awaitAck(voice: voice, now: now)
        teardown()
        guard let voice else {
            effects.append(.toast("The call did not reach \(move.target.server)"))
            return
        }
        if !waits { effects.append(.sendVoice(agentId: move.target.origin, mime: Wav.mime, data: voice)) }
        effects.append(.toast("The call did not reach \(move.target.server). What you said was sent as a message."))
    }

    mutating func awaitAck(voice: Data?, now: Date) -> Bool {
        guard let move, move.arrived, let clientId = startClientId, session?.callId == nil, connected else { return false }
        let deadline: Date = now.addingTimeInterval(CallMachine.departureWait)
        departure = CallDeparture(clientId: clientId, deadline: deadline, origin: move.target.origin, voice: voice)
        self.move = nil
        effects.append(.awaitDeparture(deadline))
        return true
    }

    mutating func finishDeparture() {
        guard let departure else { return }
        self.departure = nil
        effects.append(.returnHome)
        if let voice = departure.voice {
            effects.append(.sendVoice(agentId: departure.origin, mime: Wav.mime, data: voice))
        }
    }

    mutating func arrive(_ move: CallMove, now: Date) {
        effects.append(.arrived(move.target.socket))
        session?.transfer?.shownAt = now
        session?.joining = now
    }
}
