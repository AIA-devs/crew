import Foundation

extension CallMachine {
    public mutating func press(key: String, name: String, to target: SwitchTarget, clientId: String = ClientID.make(), now: Date) -> [CallEffect] {
        run {
            guard let session = $0.session, let callId = session.callId, !session.moving, $0.press == nil else { return }
            guard $0.connected else {
                $0.effects.append(.toast(RoomPress.offline))
                return
            }
            if let lost = $0.lostSwitch {
                $0.effects.append(.clearToast(lost.text))
                $0.lostSwitch = nil
            }
            $0.send(.callSwitch(callId: callId, to: target, clientId: clientId))
            $0.press = RoomPress(key: key, name: name, callId: callId, clientId: clientId, at: now)
        }
    }

    mutating func switchAcked(clientId: String, error: String?, now: Date) -> Bool {
        guard let press, press.clientId == clientId else { return false }
        if let error {
            self.press = nil
            effects.append(.toast(error))
        } else if press.ackedAt == nil {
            self.press?.ackedAt = now
        }
        return true
    }

    mutating func settleSwitch(leaving callId: String) {
        if let press, press.callId == callId { self.press = nil }
        guard let lost = lostSwitch, lost.callId == callId else { return }
        effects.append(.clearToast(lost.text))
        lostSwitch = nil
    }

    mutating func watchRoom(now: Date) {
        if let joining = session?.joining, session?.moving == false, now.timeIntervalSince(joining) >= CallMachine.joiningMax {
            session?.joining = nil
        }
        guard let press, press.expired(now: now) else { return }
        self.press = nil
        let text: String = RoomPress.lost(press.name)
        lostSwitch = (press.callId, text)
        effects.append(.toast(text))
    }

    mutating func joined() {
        guard session?.joining != nil, session?.moving == false else { return }
        session?.joining = nil
    }

    mutating func noteLeg(now: Date = Date()) {
        guard let session, let id = session.callId ?? session.legs.last, let call = calls[id] else { return }
        if let floor = call.floor {
            let version: Int = floor.floorVersion
            speakers[version] = floor.activeSpeaker
            if let previous = meetingVersion, version > previous {
                settleSwitch(leaving: id)
                self.session?.joining = now
                self.session?.speaking = false
                effects.append(.stopPlayback)
            }
            meetingVersion = version
        }
        if let room = call.room, room != session.room { self.session?.room = room }
        if session.firstAt == nil, let first = CallClock.first(call) { self.session?.firstAt = first }
    }
}
