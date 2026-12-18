import Foundation
import XCTest
@testable import CrewKit

final class DecodingTests: XCTestCase {
    func testEveryCapturedFrameDecodesToAKnownType() throws {
        let lines = try Fixture.session()
        XCTAssertGreaterThan(lines.count, 10)
        for line in lines where !line.hasPrefix("{\"binary\"") {
            let frame = try XCTUnwrap(ServerFrame.decode(line), line)
            if case .unknown(let type) = frame {
                XCTFail("unknown frame \(type): \(line)")
            }
            XCTAssertEqual(frame.type, jsonObject(line)["t"] as? String)
        }
    }

    func testSnapshot() throws {
        guard case .snapshot(let agents, let messages, _, _, _, _, _, _, _) = try Fixture.frame("snapshot-full.json") else { return XCTFail("not a snapshot") }
        XCTAssertGreaterThanOrEqual(agents.count, 3)
        let rvn = try XCTUnwrap(agents.first { $0.id == "rvn" })
        XCTAssertEqual(rvn.name, "RVN")
        XCTAssertEqual(rvn.status, .idle)
        XCTAssertEqual(rvn.unread, 2)
        XCTAssertEqual(rvn.attention, 0)
        XCTAssertNotNil(rvn.voiceId)
        XCTAssertEqual(rvn.model, "claude-opus-5-5")
        let list = try XCTUnwrap(messages["rvn"])
        XCTAssertEqual(list.map(\.id), Array(1...8))
        XCTAssertEqual(messages["heartbit"], [])
    }

    func testEmptySnapshot() throws {
        guard case .snapshot(let agents, let messages, _, _, _, _, _, _, _) = try Fixture.frame("snapshot-empty.json") else { return XCTFail("not a snapshot") }
        XCTAssertFalse(agents.isEmpty)
        XCTAssertTrue(messages.values.allSatisfy { $0.isEmpty })
    }

    func testTheSnapshotCarriesUsageAndAnOlderOneDoesNot() throws {
        let text = #"{"t":"snapshot","agents":[],"messages":{},"usage":[{"id":"claude","name":"Claude","leftPercent":81.4,"severity":"warning","spent24h":19.2,"pace":true,"limits":[],"checkedAt":"2026-12-03T07:58:00.000Z","error":null},{"id":"broken"}]}"#
        guard case .snapshot(_, _, _, _, _, _, _, let usage, _) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(usage, [UsageMeter(id: "claude", name: "Claude", leftPercent: 81.4, severity: .warning, spent24h: 19.2, pace: true, checkedAt: "2026-12-03T07:58:00.000Z")])
        guard case .snapshot(_, _, _, _, _, _, _, let old, _) = try Fixture.frame("snapshot-full.json") else { return XCTFail("not a snapshot") }
        XCTAssertNil(old)
        guard case .snapshot(_, _, _, _, _, _, _, let broken, _) = try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{},"usage":"soon"}"#)) else { return XCTFail("not a snapshot") }
        XCTAssertNil(broken)
    }

    func testTheSnapshotCarriesTodosAndAnOlderOneDoesNot() throws {
        let text = #"{"t":"snapshot","agents":[],"messages":{},"todos":[{"id":"t3","title":"Call the bank","done":false,"createdAt":"2026-12-18T09:00:00.000Z","updatedAt":"2026-12-18T09:00:00.000Z","doneAt":null},{"title":"no id"},{"id":"t1","title":"Renew the domain","done":true,"createdAt":"2026-12-17T09:00:00.000Z","updatedAt":"2026-12-18T08:00:00.000Z","doneAt":"2026-12-18T08:00:00.000Z"}]}"#
        guard case .snapshot(_, _, _, _, _, _, _, _, let todos) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(todos, [
            TodoItem(id: "t3", title: "Call the bank", createdAt: "2026-12-18T09:00:00.000Z", updatedAt: "2026-12-18T09:00:00.000Z"),
            TodoItem(id: "t1", title: "Renew the domain", done: true, createdAt: "2026-12-17T09:00:00.000Z", updatedAt: "2026-12-18T08:00:00.000Z", doneAt: "2026-12-18T08:00:00.000Z"),
        ])
        guard case .snapshot(_, _, _, _, _, _, _, _, let old) = try Fixture.frame("snapshot-full.json") else { return XCTFail("not a snapshot") }
        XCTAssertNil(old)
        guard case .snapshot(_, _, _, _, _, _, _, _, let broken) = try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{},"todos":"soon"}"#)) else { return XCTFail("not a snapshot") }
        XCTAssertNil(broken)
    }

    func testTheTodosFrameIsLenient() throws {
        let text = #"{"t":"todos","items":[{"id":"t4","title":"Buy a charger"},{"id":"","title":"empty id"},{"id":"t5","title":7,"done":"yes","doneAt":3,"extra":{"a":1}},{"id":"t6","title":"Pay rent","done":true,"createdAt":"2026-12-18T09:00:00.000Z","doneAt":"2026-12-18T10:00:00.000Z"},7]}"#
        guard case .todos(let items) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a todos frame") }
        XCTAssertEqual(items.map(\.id), ["t4", "t5", "t6"])
        XCTAssertEqual(items[0], TodoItem(id: "t4", title: "Buy a charger"))
        XCTAssertEqual(items[1], TodoItem(id: "t5", title: ""))
        XCTAssertEqual(items[2].updatedAt, "2026-12-18T09:00:00.000Z")
        XCTAssertTrue(items[2].done)
        XCTAssertEqual(items[2].doneAt, "2026-12-18T10:00:00.000Z")
        XCTAssertEqual(items.map(\.sequence), [4, 5, 6])
        XCTAssertEqual(ServerFrame.todos([]).type, "todos")
        XCTAssertEqual(ServerFrame.decode(#"{"t":"todos"}"#), .unknown(type: "todos"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"todos","items":{}}"#), .unknown(type: "todos"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"todos","items":[]}"#), .todos([]))
    }

    func testVoices() throws {
        guard case .voices(let voices) = try Fixture.frame("voices.json") else { return XCTFail("not voices") }
        XCTAssertFalse(voices.isEmpty)
        let first = try XCTUnwrap(voices.first)
        XCTAssertTrue(first.preview.hasPrefix("/voices/"))
        XCTAssertTrue(["female", "male", "neutral"].contains(first.gender))
    }

    func testAndreiTextMessage() throws {
        let message = try Fixture.message("message-andrei-text.json")
        XCTAssertEqual(message.role, .andrei)
        XCTAssertEqual(message.kind, .text)
        XCTAssertEqual(message.text, "Привет! Как дела с **выгрузкой**?")
        XCTAssertEqual(message.via, "text")
        XCTAssertEqual(message.clientId, "fixture-send-1")
        XCTAssertNotNil(message.createdDate)
        XCTAssertNil(message.topic)
    }

    func testAgentTextMessage() throws {
        let message = try Fixture.message("message-agent-text.json")
        XCTAssertEqual(message.role, .agent)
        XCTAssertNil(message.clientId)
        XCTAssertTrue(message.text?.contains("выгрузкой") ?? false)
    }

    func testVoiceTranscript() throws {
        let message = try Fixture.message("message-voice-result.json")
        XCTAssertTrue(message.isVoice)
        XCTAssertEqual(message.language, "ru")
        XCTAssertEqual(message.clientId, "fixture-voice-1")
        XCTAssertFalse(message.text?.isEmpty ?? true)
    }

    func testQuestionCard() throws {
        let open = try XCTUnwrap(Fixture.message("message-question-open.json").question)
        XCTAssertTrue(open.questionId.hasPrefix("q"))
        XCTAssertEqual(open.task, "Миграция отчётов")
        XCTAssertEqual(open.question, "Выкатывать сегодня вечером?")
        XCTAssertEqual(open.options, ["Подождать сверки", "Только для меня"])
        XCTAssertEqual(open.recommendation, "Выкатить в 19:00")
        XCTAssertEqual(open.ifNoAnswer, "Выкачу завтра в 10:00")
        XCTAssertFalse(open.urgent)
        XCTAssertTrue(open.isOpen)
        XCTAssertNil(open.answer)

        let answered = try XCTUnwrap(Fixture.message("message-question-answered.json").question)
        XCTAssertEqual(answered.questionId, open.questionId)
        XCTAssertFalse(answered.isOpen)
        XCTAssertNotNil(answered.answer)
    }

    func testCallMessageAndCallFrames() throws {
        let message = try Fixture.message("message-call.json")
        let fromBody = try XCTUnwrap(message.call)
        XCTAssertEqual(fromBody.status, .ringing)
        XCTAssertEqual(fromBody.agentId, "rvn")
        XCTAssertEqual(fromBody.reason, "Нужно решение по выгрузке")

        guard case .call(let ringing) = try Fixture.frame("call-ringing.json") else { return XCTFail("not a call") }
        XCTAssertEqual(ringing.id, fromBody.id)
        XCTAssertEqual(ringing, fromBody)
        guard case .call(let declined) = try Fixture.frame("call-declined.json") else { return XCTFail("not a call") }
        XCTAssertEqual(declined.status, .declined)
        XCTAssertNotNil(declined.endedAt)
        XCTAssertEqual(declined.transcript, [])
    }

    func testNotice() throws {
        let message = try Fixture.message("message-notice.json")
        XCTAssertEqual(message.kind, .notice)
        XCTAssertEqual(message.role, .system)
        XCTAssertNil(message.t3Request)
        XCTAssertFalse(message.text?.isEmpty ?? true)
    }

    func testAcksAndPing() throws {
        XCTAssertEqual(try Fixture.frame("ack-send.json"), .ack(clientId: "fixture-send-1", callId: nil, error: nil))
        XCTAssertEqual(try Fixture.frame("ack-duplicate.json"), .ack(clientId: "fixture-send-1", callId: nil, error: nil))
        XCTAssertEqual(try Fixture.frame("ack-answer.json"), .ack(clientId: "fixture-answer-1", callId: nil, error: nil))
        XCTAssertEqual(try Fixture.frame("ack-voice.json"), .ack(clientId: "fixture-voice-1", callId: nil, error: nil))
        XCTAssertEqual(try Fixture.frame("ping.json"), .ping)
    }

    func testAgentFrame() throws {
        guard case .agent(let agent) = try Fixture.frame("agent.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(agent.id, "rvn")
        guard case .agent(let read) = try Fixture.frame("agent-read.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(read.unread, 0)
    }

    func testFramesFromTheProtocolText() {
        XCTAssertEqual(ServerFrame.decode(#"{"t":"call.phase","callId":"c1","phase":"thinking"}"#), .callPhase(callId: "c1", phase: .thinking))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"call.audio","callId":"c1","seq":3,"mime":"audio/wav"}"#), .callAudio(CallAudioHeader(callId: "c1", seq: 3, mime: "audio/wav")))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"call.audio","callId":"c1","seq":4,"mime":"audio/wav","item":7}"#), .callAudio(CallAudioHeader(callId: "c1", seq: 4, mime: "audio/wav", item: 7)))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"call.stopAudio","callId":"c1"}"#), .callStopAudio(callId: "c1"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"call.moved","callId":"c1"}"#), .callMoved(callId: "c1"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"banner","level":"error","text":"Down"}"#), .banner(level: .error, text: "Down"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"banner","level":"info","text":""}"#), .banner(level: .info, text: ""))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"version","web":"index-abc.js"}"#), .version(web: "index-abc.js"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"ack","clientId":"x","callId":"c9"}"#), .ack(clientId: "x", callId: "c9", error: nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"ack","clientId":"x","error":"Too long"}"#), .ack(clientId: "x", callId: nil, error: "Too long"))
    }

    func testUnknownAndBrokenFramesNeverCrash() {
        XCTAssertEqual(ServerFrame.decode(#"{"t":"future.thing","x":1}"#), .unknown(type: "future.thing"))
        XCTAssertEqual(ServerFrame.decode(#"{"x":1}"#), .unknown(type: ""))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"message","message":{"id":"nope"}}"#), .unknown(type: "message"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"ack"}"#), .unknown(type: "ack"))
        XCTAssertNil(ServerFrame.decode("not json"))
        XCTAssertNil(ServerFrame.decode("[1,2]"))
    }

    func testLenientFields() throws {
        let text = #"{"t":"snapshot","agents":[{"id":"a","status":"brand-new"},{"name":"no id"}],"messages":{"a":[{"id":2,"agentId":"a","role":"agent","kind":"poll","body":{"n":1.5,"ok":true,"list":[1,"x",null]},"createdAt":"2026-12-01T10:00:00Z"},{"broken":true}]}}"#
        guard case .snapshot(let agents, let messages, _, _, _, _, _, _, _) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(agents.count, 1)
        XCTAssertEqual(agents[0].status.rawValue, "brand-new")
        XCTAssertEqual(agents[0].name, "a")
        let message = try XCTUnwrap(messages["a"]?.first)
        XCTAssertEqual(messages["a"]?.count, 1)
        XCTAssertEqual(message.kind.rawValue, "poll")
        XCTAssertEqual(message.body["n"]?.doubleValue, 1.5)
        XCTAssertEqual(message.body["ok"]?.boolValue, true)
        XCTAssertEqual(message.body["list"]?[1]?.stringValue, "x")
        XCTAssertEqual(message.body["list"]?[2]?.isNull, true)
        XCTAssertEqual(message.body["list"]?[0]?.intValue, 1)
        XCTAssertNotNil(message.createdDate)
    }

    func testT3RequestNotice() throws {
        let text = #"{"t":"message","message":{"id":9,"agentId":"rvn","role":"system","kind":"notice","body":{"text":"RVN is waiting in T3: a question","t3Request":{"kind":"user_input","link":"https://app.t3.codes/x"}},"createdAt":"2026-12-01T10:00:00.000Z"}}"#
        guard case .message(let message) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a message") }
        XCTAssertEqual(message.t3Request, T3Request(kind: "user_input", link: "https://app.t3.codes/x"))
    }
}
