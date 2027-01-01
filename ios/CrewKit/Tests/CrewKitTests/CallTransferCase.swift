import Foundation
import XCTest
@testable import CrewKit

class CallTransferCase: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    let started = "2026-12-01T10:00:00.000Z"
    let ticket = "f3a9c1d2e4b5a6978877665544332211"
    let mac = CallEnvironment(name: "Mac", url: "https://mac.example.test:8443")
    let work = CallEnvironment(name: "Work", url: "https://work.example.test:8443")
    let macSocket = URL(string: "wss://mac.example.test:8443/ws")!
    let workSocket = URL(string: "wss://work.example.test:8443/ws")!
    let crew: [AgentView] = [AgentView(id: "rvn", name: "Raven"), AgentView(id: "eth", name: "Ethflow"), AgentView(id: "hb", name: "HeartBit")]

    var servers: [EnvironmentChoice] {
        [EnvironmentChoice(name: "Work", socket: workSocket), EnvironmentChoice(name: "Mac", socket: macSocket)]
    }

    func at(_ seconds: TimeInterval) -> Date {
        t0.addingTimeInterval(seconds)
    }

    func call(_ id: String = "c7", agentId: String = "rvn", status: CallStatus = .active, transcript: [TranscriptLine] = [], from: CallOrigin? = nil, to: CallPeer? = nil) -> CallView {
        CallView(id: id, agentId: agentId, direction: .incoming, status: status, startedAt: started, transcript: transcript, from: from, to: to)
    }

    func peer(_ value: CallPeer) -> JSONValue {
        var object: [String: JSONValue] = ["agentId": .string(value.agentId), "name": .string(value.name)]
        if let callId = value.callId { object["callId"] = .string(callId) }
        if let environment = value.environment { object["environment"] = ["name": .string(environment.name), "url": .string(environment.url)] }
        if let ticket = value.ticket { object["ticket"] = .string(ticket) }
        return .object(object)
    }

    func callMessage(_ view: CallView, id: Int = 7) -> Message {
        var body: [String: JSONValue] = [
            "callId": .string(view.id),
            "direction": .string(view.direction.rawValue),
            "status": .string(view.status.rawValue),
            "startedAt": .string(view.startedAt),
            "transcript": .array(view.transcript.map { ["who": .string($0.who), "text": .string($0.text), "at": .string($0.at)] }),
        ]
        if let from = view.from { body["from"] = peer(from.peer) }
        if let to = view.to { body["to"] = peer(to) }
        return Message(id: id, agentId: view.agentId, role: .system, kind: .call, body: .object(body), createdAt: view.startedAt)
    }

    func calls(_ effects: [CallEffect]) -> [ClientFrame] {
        effects.compactMap { effect in
            guard case .send(let frame, _) = effect else { return nil }
            if case .callDiag = frame { return nil }
            return frame
        }
    }

    func toasts(_ effects: [CallEffect]) -> [String] {
        effects.compactMap { effect in
            if case .toast(let text) = effect { return text }
            return nil
        }
    }

    func switches(_ effects: [CallEffect]) -> [CallServerSwitch] {
        effects.compactMap { effect in
            if case .switchServer(let target) = effect { return target }
            return nil
        }
    }

    func quiet(_ effects: [CallEffect], file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertFalse(effects.contains(.closeMic), file: file, line: line)
        XCTAssertFalse(effects.contains(.stopPlayback), file: file, line: line)
        XCTAssertFalse(effects.contains(.endTone), file: file, line: line)
        XCTAssertFalse(effects.contains(.stopRingback), file: file, line: line)
        XCTAssertFalse(effects.contains(.returnHome), file: file, line: line)
        XCTAssertEqual(toasts(effects), [], file: file, line: line)
        XCTAssertFalse(effects.contains { if case .openMic = $0 { return true }; return false }, file: file, line: line)
        XCTAssertFalse(effects.contains { if case .sendVoice = $0 { return true }; return false }, file: file, line: line)
    }

    func talking() -> CallMachine {
        var machine = CallMachine()
        machine.client = "ios 18.2 iPhone15,2"
        machine.servers = servers
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: crew, messages: [:]), now: t0)
        _ = machine.start(agentId: "rvn", clientId: "k1", now: t0)
        _ = machine.receive(.ack(clientId: "k1", callId: "c7", error: nil), now: at(0.3))
        _ = machine.receive(.call(call()), now: at(0.3))
        _ = machine.micOpened(token: machine.micToken)
        _ = machine.audio(CallAudioHeader(callId: "c7", seq: 1, mime: "audio/wav", kind: "greeting"), Data([1]), now: at(1))
        _ = machine.playbackIdle()
        return machine
    }

    var next: CallView {
        call("c8", agentId: "eth", from: CallOrigin(agentId: "rvn", name: "Raven", callId: "c7", note: "He asks about the deploy"))
    }

    var left: CallView {
        call(status: .ended, to: CallPeer(agentId: "eth", name: "Ethflow", callId: "c8"))
    }

    var away: CallView {
        call(status: .ended, to: CallPeer(agentId: "front", name: "Global", environment: mac, ticket: ticket))
    }

    var landed: CallView {
        call("c9", agentId: "front", from: CallOrigin(agentId: "rvn", name: "Raven", environment: work, note: "He asks about the Mac"))
    }

    func start(_ effects: [CallEffect], file: StaticString = #filePath, line: UInt = #line) -> String {
        let frames = calls(effects)
        guard frames.count == 1, case .callStart(let agentId, let clientId, let given, _) = frames[0] else {
            XCTFail("expected one call.start, got \(frames)", file: file, line: line)
            return ""
        }
        XCTAssertEqual(agentId, "front", file: file, line: line)
        XCTAssertEqual(given, ticket, file: file, line: line)
        XCTAssertNotNil(clientId, file: file, line: line)
        return clientId ?? ""
    }

    func arrived(_ machine: inout CallMachine) -> String {
        _ = machine.receive(.call(away), now: at(30))
        _ = machine.connection(.offline)
        _ = machine.serverChanged(macSocket, now: at(30.1))
        _ = machine.connection(.open)
        return start(machine.receive(.snapshot(agents: [AgentView(id: "front", name: "Global")], messages: [:]), now: at(31)))
    }
}
