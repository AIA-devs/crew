import Foundation
import XCTest
@testable import CrewKit

final class StateTests: XCTestCase {
    func replayed() throws -> CrewState {
        var state = CrewState()
        for frame in try Fixture.sessionFrames() {
            state.apply(frame)
        }
        return state
    }

    func testReplayMatchesTheLaterSnapshot() throws {
        let state = try replayed()
        var fresh = CrewState()
        fresh.apply(try Fixture.frame("snapshot-full.json"))
        XCTAssertTrue(state.ready)
        XCTAssertEqual(state.agents.map(\.id), fresh.agents.map(\.id))
        XCTAssertEqual(state.agent("rvn"), fresh.agent("rvn"))
        XCTAssertEqual(state.messages(for: "rvn").map(\.id), fresh.messages(for: "rvn").map(\.id))
        XCTAssertEqual(state.messages(for: "rvn").map(\.body), fresh.messages(for: "rvn").map(\.body))
        XCTAssertEqual(Set(state.calls.keys), Set(fresh.calls.keys))
        XCTAssertFalse(state.voices.isEmpty)
    }

    func testMessagesStaySortedAndUpsertById() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        state.apply(try Fixture.frame("message-agent-text.json"))
        state.apply(try Fixture.frame("message-andrei-text.json"))
        state.apply(try Fixture.frame("message-question-open.json"))
        state.apply(try Fixture.frame("message-notice.json"))
        XCTAssertEqual(state.messages(for: "rvn").map(\.id), [1, 2, 3, 4])
        XCTAssertEqual(state.messages(for: "rvn")[3].question?.isOpen, true)
        state.apply(try Fixture.frame("message-question-answered.json"))
        XCTAssertEqual(state.messages(for: "rvn").map(\.id), [1, 2, 3, 4])
        XCTAssertEqual(state.messages(for: "rvn")[3].question?.isOpen, false)
        let questionId = try XCTUnwrap(state.messages(for: "rvn")[3].questionId)
        XCTAssertTrue(state.isAnswered(agentId: "rvn", questionId: questionId))
    }

    func testCallsFromMessagesAndFrames() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        state.apply(try Fixture.frame("message-call.json"))
        let callId = try XCTUnwrap(state.messages(for: "rvn").first?.callId)
        XCTAssertEqual(state.calls[callId]?.status, .ringing)
        XCTAssertNotNil(state.activeCall(agentId: "rvn"))
        state.apply(try Fixture.frame("call-declined.json"))
        XCTAssertEqual(state.calls[callId]?.status, .declined)
        XCTAssertNil(state.activeCall(agentId: "rvn"))
        state.apply(.callPhase(callId: callId, phase: .speaking))
        XCTAssertEqual(state.phases[callId], .speaking)
        state.apply(try Fixture.frame("snapshot-empty.json"))
        XCTAssertTrue(state.phases.isEmpty)
        XCTAssertTrue(state.calls.isEmpty)
    }

    func testAgentUpsertKeepsOrderAndAppendsNew() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        let order = state.agents.map(\.id)
        state.apply(try Fixture.frame("agent.json"))
        XCTAssertEqual(state.agents.map(\.id), order)
        state.apply(.agent(AgentView(id: "new", name: "New One")))
        XCTAssertEqual(state.agents.map(\.id), order + ["new"])
    }

    func testBannerSetAndClear() {
        var state = CrewState()
        state.apply(.banner(level: .error, text: "T3 is down"))
        XCTAssertEqual(state.banner, Banner(level: .error, text: "T3 is down"))
        state.apply(.banner(level: .info, text: ""))
        XCTAssertNil(state.banner)
    }

    func testIgnoredFramesChangeNothing() throws {
        var state = try replayed()
        let before = state
        state.apply(.ping)
        state.apply(.unknown(type: "x"))
        state.apply(.ack(clientId: "a", callId: nil, error: nil))
        state.apply(.callStopAudio(callId: "c"))
        XCTAssertEqual(state, before)
    }

    func testUsageKeepsTheNewestListAndAnOlderSnapshotClearsIt() throws {
        var state = CrewState()
        XCTAssertEqual(state.usage, [])
        let claude = UsageMeter(id: "claude", name: "Claude", leftPercent: 81.4, spent24h: 19.2, checkedAt: "2026-12-03T07:58:00.000Z")
        state.apply(.snapshot(agents: [], messages: [:], usage: [claude]))
        XCTAssertEqual(state.usage, [claude])
        state.apply(try Fixture.frame("usage.json"))
        XCTAssertEqual(state.usage.map(\.id), ["claude", "elevenlabs"])
        XCTAssertEqual(state.usage.first?.leftPercent, 81.4)
        let fresher = UsageMeter(id: "claude", name: "Claude", leftPercent: 79, checkedAt: "2026-12-03T08:01:00.000Z")
        state.apply(.usage([fresher]))
        XCTAssertEqual(state.usage, [fresher])
        state.apply(.usage([]))
        XCTAssertEqual(state.usage, [])
        state.apply(.usage([claude]))
        state.apply(try Fixture.frame("snapshot-full.json"))
        XCTAssertEqual(state.usage, [])
    }

    func testTodosKeepTheNewestListAndAnOlderSnapshotClearsThem() throws {
        var state = CrewState()
        XCTAssertEqual(state.todos, [])
        let bank = TodoItem(id: "t1", title: "Call the bank")
        let domain = TodoItem(id: "t2", title: "Renew the domain", done: true, doneAt: "2026-12-18T08:00:00.000Z")
        state.apply(.snapshot(agents: [], messages: [:], todos: [bank, domain]))
        XCTAssertEqual(state.todos, [bank, domain])
        state.apply(.todos([domain]))
        XCTAssertEqual(state.todos, [domain])
        state.apply(ServerFrame.decode(#"{"t":"todos"}"#) ?? .ping)
        XCTAssertEqual(state.todos, [domain])
        state.apply(.inbox([]))
        state.remove(agentId: "rvn")
        XCTAssertEqual(state.todos, [domain])
        state.apply(.todos([]))
        XCTAssertEqual(state.todos, [])
        state.apply(.todos([bank]))
        state.apply(try Fixture.frame("snapshot-full.json"))
        XCTAssertEqual(state.todos, [])
    }

    func testMessageCap() {
        var state = CrewState()
        for id in (1...(CrewState.maxMessages + 5)).reversed() {
            state.upsert(Message(id: id, agentId: "a", role: .agent, kind: .text, body: ["text": "x"], createdAt: ""))
        }
        let list = state.messages(for: "a")
        XCTAssertEqual(list.count, CrewState.maxMessages)
        XCTAssertEqual(list.map(\.id), list.map(\.id).sorted())
    }

    func testReconnectSnapshotKeepsEarlierMessagesItOverlaps() {
        func text(_ id: Int, _ value: String = "x") -> Message {
            Message(id: id, agentId: "a", role: .agent, kind: .text, body: ["text": .string(value)], createdAt: "")
        }
        let call = Message(id: 2, agentId: "a", role: .system, kind: .call, body: ["callId": "c1", "status": "ended", "direction": "in"], createdAt: "")
        var state = CrewState()
        state.apply(.snapshot(agents: [], messages: ["a": [text(1), call] + (3...10).map { text($0) }]))
        XCTAssertEqual(state.snapshotCount, 1)
        state.upsert(text(11))
        state.upsert(text(12))

        state.apply(.snapshot(agents: [], messages: ["a": (5...12).map { text($0, $0 == 6 ? "edited" : "x") } + [text(14)]]))
        XCTAssertEqual(state.messages(for: "a").map(\.id), Array(1...12) + [14])
        XCTAssertEqual(state.messages(for: "a").first { $0.id == 6 }?.text, "edited")
        XCTAssertEqual(state.calls["c1"]?.status, .ended)
        XCTAssertEqual(state.snapshotCount, 2)

        state.apply(.snapshot(agents: [], messages: ["a": (20...22).map { text($0) }]))
        XCTAssertEqual(state.messages(for: "a").map(\.id), [20, 21, 22])
        XCTAssertNil(state.calls["c1"])

        state.apply(.snapshot(agents: [], messages: ["a": []]))
        XCTAssertEqual(state.messages(for: "a").map(\.id), [])
    }

    func testAgentRows() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        for name in ["message-andrei-text.json", "message-agent-text.json", "message-question-open.json"] {
            state.apply(try Fixture.frame(name))
        }
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .waitingForYou, unread: 2, openQuestions: 1, attention: 1)))
        let row = try XCTUnwrap(state.agentRows().first { $0.id == "rvn" })
        XCTAssertEqual(row.initials, "RVN")
        XCTAssertEqual(row.dot, .wait)
        XCTAssertEqual(row.preview, "Выкатывать сегодня вечером?")
        XCTAssertEqual(row.counter, 1)
        XCTAssertTrue(row.counterIsAttention)
        XCTAssertNotNil(row.time)

        state.apply(try Fixture.frame("message-question-answered.json"))
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .working, unread: 3)))
        let after = try XCTUnwrap(state.agentRows().first { $0.id == "rvn" })
        XCTAssertEqual(after.dot, .work)
        XCTAssertEqual(after.counter, 3)
        XCTAssertFalse(after.counterIsAttention)
        XCTAssertEqual(after.preview, "Выкатывать сегодня вечером?")

        state.apply(try Fixture.frame("message-call.json"))
        let ringing = try XCTUnwrap(state.agentRows().first { $0.id == "rvn" })
        XCTAssertEqual(ringing.dot, .call)
        XCTAssertEqual(ringing.preview, "Нужно решение по выгрузке")
    }

    func testPreviewTexts() throws {
        let andrei = try Fixture.message("message-andrei-text.json")
        XCTAssertEqual(CrewState.preview(of: andrei, agentName: "RVN"), "You: Привет! Как дела с выгрузкой?")
        let voice = try Fixture.message("message-voice-result.json")
        XCTAssertEqual(CrewState.preview(of: voice, agentName: "RVN"), "You: voice message")
        let notice = try Fixture.message("message-notice.json")
        XCTAssertEqual(CrewState.preview(of: notice, agentName: "RVN"), notice.text)
        XCTAssertEqual(CrewState.preview(of: nil, agentName: "RVN"), "")
    }

    func testInitials() {
        XCTAssertEqual(Initials.of("RVN"), "RVN")
        XCTAssertEqual(Initials.of("HeartBit"), "HB")
        XCTAssertEqual(Initials.of("RECAPP"), "RE")
        XCTAssertEqual(Initials.of("claude-workers"), "CW")
        XCTAssertEqual(Initials.of("yourproblemsuka"), "Yo")
        XCTAssertEqual(Initials.of(""), "?")
    }

    func testChatItemsHideCallTextsAndShowPending() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-full.json"))
        state.upsert(Message(id: 100, agentId: "rvn", role: .agent, kind: .text, body: ["text": "said in call", "via": "call"], createdAt: ""))
        var outbox = Outbox()
        outbox.addText(agentId: "rvn", text: "pending one", now: Date())
        outbox.addText(agentId: "heartbit", text: "elsewhere", now: Date())
        let items = state.chatItems(agentId: "rvn", outbox: outbox.items)
        XCTAssertEqual(items.count, 9)
        XCTAssertFalse(items.contains { if case .message(let m) = $0 { return m.id == 100 } else { return false } })
        guard case .pending(let pending) = items.last else { return XCTFail("no pending item") }
        XCTAssertEqual(pending.text, "pending one")
    }

    func testPlainText() {
        XCTAssertEqual(PlainText.from(markdown: "**Bold** and `code` and [link](https://x.y)\n\n# Head"), "Bold and code and link Head")
        XCTAssertEqual(PlainText.from(markdown: "Готово: `~/chats/a.md`, ~~old~~ **new** ~/b/c.txt"), "Готово: ~/chats/a.md, old new ~/b/c.txt")
    }
}
