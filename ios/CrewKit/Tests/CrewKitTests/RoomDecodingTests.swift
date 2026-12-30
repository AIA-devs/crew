import Foundation
import XCTest
@testable import CrewKit

final class RoomDecodingTests: XCTestCase {
    func frame(_ text: String) throws -> ServerFrame {
        try XCTUnwrap(ServerFrame.decode(text))
    }

    func call(_ text: String) throws -> CallView {
        guard case .call(let view) = try frame(text) else {
            XCTFail("not a call frame")
            throw XCTSkip("not a call frame")
        }
        return view
    }

    func testACallFrameCarriesItsSeatsAndWhenTheChainBegan() throws {
        let view = try call(#"{"t":"call","call":{"id":"c8","agentId":"eth","direction":"in","status":"active","reason":null,"startedAt":"2026-12-18T10:00:05.000Z","firstAt":"2026-12-18T10:00:00.000Z","endedAt":null,"transcript":[],"room":[{"agentId":"eth","name":"Ethflow","look":"round-teal-crown","environment":null,"task":null,"state":"here","leftAt":null},{"agentId":"rvn","name":"Raven","look":null,"environment":null,"task":{"threadId":"t-1","title":"Reports"},"state":"left","leftAt":1797328805000},{"agentId":"front","name":"Global","look":"tall-blue-tuft","environment":{"name":"Mac","url":"https://mac.example.test"},"task":null,"state":"left","leftAt":1797328800000}]}}"#)
        XCTAssertEqual(view.firstAt, "2026-12-18T10:00:00.000Z")
        XCTAssertEqual(view.firstDate, CrewDate.parse("2026-12-18T10:00:00.000Z"))
        let room = try XCTUnwrap(view.room)
        XCTAssertEqual(room.map(\.agentId), ["eth", "rvn", "front"])
        XCTAssertEqual(room.map(\.state), [.here, .left, .left])
        XCTAssertEqual(room[0].look, Look(shape: "round", color: "teal", crest: "crown"))
        XCTAssertNil(room[0].environment)
        XCTAssertEqual(room[1].task, SeatTask(threadId: "t-1", title: "Reports"))
        XCTAssertEqual(room[1].leftDate, Date(timeIntervalSince1970: 1_797_328_805))
        XCTAssertEqual(room[2].environment, CallEnvironment(name: "Mac", url: "https://mac.example.test"))
    }

    func testAnOlderServerSendsNoneOfItAndTheCallStillReads() throws {
        let view = try call(#"{"t":"call","call":{"id":"c7","agentId":"rvn","direction":"in","status":"active","startedAt":"2026-12-18T10:00:00.000Z","transcript":[],"to":{"agentId":"eth","name":"Ethflow","callId":"c8"}}}"#)
        XCTAssertNil(view.room)
        XCTAssertNil(view.firstAt)
        XCTAssertNil(view.to?.look)
        XCTAssertEqual(view.to?.callId, "c8")
    }

    func testSeatsItCannotReadAreSkippedOnlyOneIsHereAndAtMost12() throws {
        var seats: [String] = [#"{"agentId":"","name":"x","state":"here"}"#, #"{"name":"nobody"}"#, #"{"agentId":"a","name":"A","state":"here","look":42,"leftAt":"soon"}"#, #"{"agentId":"b","state":"here","leftAt":5}"#]
        for index in 0..<14 { seats.append(#"{"agentId":"s\#(index)","name":"S","state":"left","leftAt":\#(index)}"#) }
        let view = try call(#"{"t":"call","call":{"id":"c1","agentId":"a","status":"active","startedAt":"","room":[\#(seats.joined(separator: ","))]}}"#)
        let room = try XCTUnwrap(view.room)
        XCTAssertEqual(room.count, 12)
        XCTAssertEqual(room[0].agentId, "a")
        XCTAssertEqual(room[0].state, .here)
        XCTAssertNil(room[0].look)
        XCTAssertNil(room[0].leftAt)
        XCTAssertEqual(room[1].agentId, "b")
        XCTAssertEqual(room[1].name, "b")
        XCTAssertEqual(room[1].state, .left)
        XCTAssertEqual(room.filter { $0.state == .here }.count, 1)
    }

    func testTheEndedLegsToCarriesTheNextAgentsLook() throws {
        let view = try call(#"{"t":"call","call":{"id":"c7","agentId":"rvn","status":"ended","startedAt":"","to":{"agentId":"front","name":"Global","environment":{"name":"Mac","url":"https://mac.example.test"},"ticket":"f3a9","look":"tall-blue-tuft"}}}"#)
        XCTAssertEqual(view.to?.look, Look(shape: "tall", color: "blue", crest: "tuft"))
        let broken = try call(#"{"t":"call","call":{"id":"c7","agentId":"rvn","status":"ended","startedAt":"","to":{"agentId":"front","name":"Global","look":"not a look"}}}"#)
        XCTAssertNil(broken.to?.look)
        XCTAssertEqual(broken.to?.agentId, "front")
    }

    func testACallRebuiltFromItsMessageKeepsItsRoom() {
        let body: JSONValue = [
            "callId": "c8", "direction": "in", "status": "active", "startedAt": "2026-12-18T10:00:05.000Z", "firstAt": "2026-12-18T10:00:00.000Z",
            "room": [["agentId": "eth", "name": "Ethflow", "look": "round-teal-crown", "environment": .null, "task": .null, "state": "here", "leftAt": .null], ["agentId": "rvn", "name": "Raven", "look": .null, "environment": .null, "task": .null, "state": "left", "leftAt": 1_797_328_805_000]],
            "to": ["agentId": "hb", "name": "HeartBit", "callId": "c9", "look": "round-pink-heart"],
        ]
        let message = Message(id: 9, agentId: "eth", role: .system, kind: .call, body: body, createdAt: "2026-12-18T10:00:05.000Z")
        let view = message.call
        XCTAssertEqual(view?.room?.map(\.agentId), ["eth", "rvn"])
        XCTAssertEqual(view?.room?.first?.look, Look(shape: "round", color: "teal", crest: "crown"))
        XCTAssertEqual(view?.firstAt, "2026-12-18T10:00:00.000Z")
        XCTAssertEqual(view?.to?.look, Look(shape: "round", color: "pink", crest: "heart"))

        var state = CrewState()
        state.apply(.message(message))
        let bare = Message(id: 9, agentId: "eth", role: .system, kind: .call, body: ["callId": "c8", "direction": "in", "status": "active", "startedAt": "2026-12-18T10:00:05.000Z"], createdAt: "")
        state.apply(.message(bare))
        XCTAssertEqual(state.calls["c8"]?.room?.count, 2)
        XCTAssertEqual(state.calls["c8"]?.firstAt, "2026-12-18T10:00:00.000Z")
        state.apply(.call(CallView(id: "c8", agentId: "eth", direction: .incoming, status: .ended, startedAt: "")))
        XCTAssertEqual(state.calls["c8"]?.status, .ended)
        XCTAssertEqual(state.calls["c8"]?.room?.count, 2)
    }

    func testTaskViewsSayWhetherTheyCanBeBroughtIn() throws {
        let agent = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"rvn","name":"Raven","status":"idle","subagents":[{"id":"t-1","title":"Reports","state":"active","runStatus":"running","callable":true},{"id":"t-2","title":"Audit","state":"active","linked":true,"callable":false},{"id":"t-3","title":"Old","state":"done"}]}"#.utf8))
        XCTAssertEqual(agent.subagents.map(\.callable), [true, false, nil])
        XCTAssertEqual(agent.subagents.map(\.linked), [false, true, false])
    }

    func testEnvironmentsNameTheirFrontAgentWhenKnown() throws {
        let body = Data(#"{"ok":true,"environments":[{"name":"Studio","url":"https://studio.example.test","front":{"agentId":"hb","name":"HeartBit"}},{"name":"Mac","url":"https://mac.example.test","front":null},{"name":"Work","url":"https://work.example.test","front":{"agentId":"","name":"x"}},{"name":"Old","url":"https://old.example.test"}]}"#.utf8)
        let choices = try XCTUnwrap(Environments.decode(body))
        XCTAssertEqual(choices.map(\.name), ["Studio", "Mac", "Work", "Old"])
        XCTAssertEqual(choices.map { $0.front?.name }, ["HeartBit", nil, nil, nil])
        XCTAssertEqual(Environments.stored(Environments.store(choices)), choices)
        let older = Data(#"[{"name":"Studio","socket":"wss://studio.example.test/ws"},{"name":"Mac","socket":"wss://mac.example.test/ws"}]"#.utf8)
        XCTAssertEqual(Environments.stored(older).map(\.name), ["Studio", "Mac"])
        XCTAssertNil(Environments.stored(older).first?.front)
        XCTAssertEqual(Environments.named(choices, "mac")?.name, "Mac")
        XCTAssertNil(Environments.named(choices, "Nowhere"))
        XCTAssertNil(Environments.named(choices, nil))
    }

    func testTheSwitchFrameNamesTheCallTheTargetAndTheClientId() {
        let agent = ClientFrame.callSwitch(callId: "c7", to: .agent("eth"), clientId: "k1")
        XCTAssertEqual(agent.encoded(), #"{"callId":"c7","clientId":"k1","t":"call.switch","to":{"agentId":"eth"}}"#)
        XCTAssertEqual(agent.clientId, "k1")
        XCTAssertEqual(agent.with(clientId: "k2").clientId, "k2")
        XCTAssertEqual(ClientFrame.callSwitch(callId: "c7", to: .server("Mac", agentId: "front"), clientId: "k1").encoded(), #"{"callId":"c7","clientId":"k1","t":"call.switch","to":{"agentId":"front","environment":"Mac"}}"#)
        XCTAssertEqual(ClientFrame.callSwitch(callId: "c7", to: .server("Mac", agentId: nil), clientId: "k1").encoded(), #"{"callId":"c7","clientId":"k1","t":"call.switch","to":{"environment":"Mac"}}"#)
        XCTAssertEqual(ClientFrame.callSwitch(callId: "c7", to: .thread("t-1"), clientId: "k1").encoded(), #"{"callId":"c7","clientId":"k1","t":"call.switch","to":{"threadId":"t-1"}}"#)
    }

    func testTheSwitchAckIsAnOrdinaryAck() throws {
        XCTAssertEqual(try frame(#"{"t":"ack","clientId":"k1"}"#), .ack(clientId: "k1", callId: nil, error: nil))
        XCTAssertEqual(try frame(#"{"t":"ack","clientId":"k1","error":"This call is already being transferred."}"#), .ack(clientId: "k1", callId: nil, error: "This call is already being transferred."))
    }
}
