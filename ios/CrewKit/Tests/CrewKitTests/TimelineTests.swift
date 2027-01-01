import Foundation
import XCTest
@testable import CrewKit

final class TimelineTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func date(_ iso: String) -> Date {
        CrewDate.parse(iso)!
    }

    func text(_ id: Int, _ role: MessageRole, _ at: String, via: String = "text") -> Message {
        Message(id: id, agentId: "rvn", role: role, kind: .text, body: ["text": .string("m\(id)"), "via": .string(via)], createdAt: at)
    }

    func testDayLabels() {
        let now = date("2026-12-01T17:00:00.000Z")
        XCTAssertEqual(ChatDay.label(date("2026-12-01T00:10:00.000Z"), now: now, calendar: utc), "Today")
        XCTAssertEqual(ChatDay.label(date("2026-11-30T23:59:00.000Z"), now: now, calendar: utc), "Yesterday")
        XCTAssertEqual(ChatDay.label(date("2026-11-28T10:00:00.000Z"), now: now, calendar: utc), "November 28")
        XCTAssertEqual(ChatDay.label(date("2025-12-31T10:00:00.000Z"), now: now, calendar: utc), "December 31, 2025")
        var tbilisi = Calendar(identifier: .gregorian)
        tbilisi.timeZone = TimeZone(identifier: "Asia/Tbilisi")!
        XCTAssertEqual(ChatDay.label(date("2026-11-30T21:00:00.000Z"), now: now, calendar: tbilisi), "Today")
    }

    func testListTimeClockAndDurations() {
        let now = date("2026-12-01T17:00:00.000Z")
        XCTAssertEqual(ChatDay.listTime(date("2026-12-01T09:05:00.000Z"), now: now, calendar: utc), "09:05")
        XCTAssertEqual(ChatDay.listTime(date("2026-11-30T09:05:00.000Z"), now: now, calendar: utc), "Yesterday")
        XCTAssertEqual(ChatDay.listTime(date("2026-11-27T09:05:00.000Z"), now: now, calendar: utc), "Fri")
        XCTAssertEqual(ChatDay.listTime(date("2026-11-02T09:05:00.000Z"), now: now, calendar: utc), "Nov 2")
        XCTAssertEqual(ChatDay.listTime(nil, now: now, calendar: utc), "")
        XCTAssertEqual(ChatDay.duration(222), "3:42")
        XCTAssertEqual(ChatDay.duration(3725), "1:02:05")
        XCTAssertEqual(ChatDay.duration(-4), "0:00")
        XCTAssertEqual(ChatDay.relativeShort("2026-12-01T16:59:30.000Z", now: now, calendar: utc), "now")
        XCTAssertEqual(ChatDay.relativeShort("2026-12-01T16:34:00.000Z", now: now, calendar: utc), "26 min")
        XCTAssertEqual(ChatDay.relativeShort("2026-12-01T13:00:00.000Z", now: now, calendar: utc), "4 h")
        XCTAssertEqual(ChatDay.relativeShort("2026-11-20T13:00:00.000Z", now: now, calendar: utc), "Nov 20")
        XCTAssertEqual(ChatDay.relativeShort(nil, now: now, calendar: utc), "")
    }

    func testTimelineGroupsByDayAndHidesCallTexts() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        state.upsert(text(1, .agent, "2026-11-29T10:00:00.000Z"))
        state.upsert(text(2, .andrei, "2026-11-30T10:00:00.000Z"))
        state.upsert(text(3, .agent, "2026-11-30T11:00:00.000Z", via: "call"))
        state.upsert(text(4, .agent, "2026-12-01T09:00:00.000Z"))
        state.upsert(text(5, .agent, "2026-12-01T09:30:00.000Z"))
        let items = state.timeline(agentId: "rvn", outbox: [], now: date("2026-12-01T17:00:00.000Z"), calendar: utc)
        XCTAssertEqual(items.map(\.id), ["d2026-11-29", "m1", "d2026-11-30", "m2", "d2026-12-1", "m4", "m5"])
        guard case .day(let first) = items[0], case .day(let today) = items[4] else { return XCTFail("no day pills") }
        XCTAssertEqual(first.label, "November 29")
        XCTAssertEqual(today.label, "Today")
    }

    func testPendingBubblesExcludeCardAnswers() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-full.json"))
        var outbox = Outbox()
        let start = Date()
        let text = outbox.addText(agentId: "rvn", text: "pending", now: start)
        let voice = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: nil, now: start)
        outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: "q1", now: start)
        outbox.addAnswer(agentId: "rvn", questionId: "q1", value: "yes", now: start)
        outbox.addText(agentId: "heartbit", text: "elsewhere", now: start)
        let pending = state.timeline(agentId: "rvn", outbox: outbox.items, now: start, calendar: utc).compactMap { item -> String? in
            if case .pending(let p) = item { return p.clientId }
            return nil
        }
        XCTAssertEqual(pending, [text.clientId, voice.clientId])
    }

    func testMeetingRepliesAndFailedVoiceAreVisibleUntilTheChatReceivesTheSameClientID() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        var chat = Outbox()
        var calls = Outbox()
        let now = Date()
        let reply = calls.addText(agentId: "rvn", text: "Call me later", now: now)
        let regular = chat.addText(agentId: "rvn", text: reply.text, now: now.addingTimeInterval(1))
        let voice = calls.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: nil, now: now.addingTimeInterval(2))
        calls.ack(clientId: voice.clientId, error: "Rejected", answered: false, now: now)

        let visible = state.visibleOutbox(chat: chat.items, calls: calls.items)
        let pending = CrewState.chatPending(visible, agentId: "rvn")
        XCTAssertEqual(pending.map(\.clientId), [reply.clientId, regular.clientId, voice.clientId])
        XCTAssertEqual(pending.last?.status, .notDelivered)
        XCTAssertEqual(pending.last?.error, "Rejected")
        XCTAssertEqual(chat.items, [regular])
        XCTAssertEqual(state.visibleOutbox(chat: chat.items, calls: []), [regular])

        state.upsert(Message(id: 10, agentId: "rvn", role: .andrei, kind: .text,
                             body: ["clientId": .string(reply.clientId), "text": .string(reply.text)],
                             createdAt: "2027-01-01T10:00:00Z"))
        let settled = state.visibleOutbox(chat: chat.items, calls: calls.items)
        XCTAssertEqual(settled.map(\.clientId), [regular.clientId, voice.clientId])
        XCTAssertEqual(calls.items.count, 2, "Only the sending connection settles the underlying queue")
    }

    func testTypingWhileTheAgentWorksOnAndreisLastMessage() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        let andrei = try Fixture.message("message-andrei-text.json")
        state.upsert(andrei)
        let sent = try XCTUnwrap(andrei.createdDate)
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .working)))
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)), "only its sub-agents work")
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .working, activity: AgentActivity(kind: .thinking, at: andrei.createdAt))))
        XCTAssertTrue(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)))
        XCTAssertEqual(state.timeline(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30), calendar: utc).last, .typing)
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(11 * 60)))

        state.upsert(try Fixture.message("message-notice.json"))
        XCTAssertTrue(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)))

        state.upsert(try Fixture.message("message-agent-text.json"))
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)))

        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .idle)))
        state.upsert(Message(id: 20, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "ещё"], createdAt: andrei.createdAt))
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)))
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .refreshing)))
        XCTAssertTrue(state.wantsTyping(agentId: "rvn", outbox: [], now: sent.addingTimeInterval(30)))
    }

    func testTypingFollowsThePendingSend() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        state.upsert(try Fixture.message("message-agent-text.json"))
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .working, activity: AgentActivity(kind: .thinking, at: ""))))
        let now = Date()
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "hi", now: now)
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: outbox.items, now: now))
        outbox.markSent([item.clientId], now: now)
        outbox.ack(clientId: item.clientId, error: nil, answered: false, now: now)
        XCTAssertTrue(state.wantsTyping(agentId: "rvn", outbox: outbox.items, now: now))
        outbox.ack(clientId: item.clientId, error: "nope", answered: false, now: now)
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: outbox.items, now: now))
    }

    func testPendingBubbleStatus() {
        var outbox = Outbox()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let text = outbox.addText(agentId: "rvn", text: "hi", now: now)
        XCTAssertEqual(outbox.item(text.clientId)?.chatStatus(online: false), "waiting for connection…")
        XCTAssertEqual(outbox.item(text.clientId)?.chatStatus(online: true), "sending…")
        outbox.markSent([text.clientId], now: now)
        XCTAssertEqual(outbox.item(text.clientId)?.chatStatus(online: false), "sending…")
        outbox.ack(clientId: text.clientId, error: nil, answered: false, now: now)
        XCTAssertEqual(outbox.item(text.clientId)?.chatStatus(online: true), "delivered")
        let voice = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: nil, now: now)
        outbox.markSent([voice.clientId], now: now)
        outbox.ack(clientId: voice.clientId, error: nil, answered: false, now: now)
        XCTAssertEqual(outbox.item(voice.clientId)?.chatStatus(online: true), "recognizing…")
        outbox.ack(clientId: voice.clientId, error: "too long", answered: false, now: now)
        XCTAssertEqual(outbox.item(voice.clientId)?.chatStatus(online: true), "not delivered: too long")
        let late = outbox.addText(agentId: "rvn", text: "late", now: now)
        outbox.markSent([late.clientId], now: now)
        outbox.tick(now: now.addingTimeInterval(50))
        XCTAssertEqual(outbox.item(late.clientId)?.chatStatus(online: true), "not delivered")
    }

    func testTypingAfterAnAnsweredCardAndNotInACall() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        let answered = try Fixture.message("message-question-answered.json")
        state.upsert(answered)
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .working)))
        let at = try XCTUnwrap(CrewDate.parse(answered.question?.answeredAt ?? ""))
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: at.addingTimeInterval(5)), "its turn on the answer ended; only its sub-agents work")
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .waitingForYou, activity: AgentActivity(kind: .tools, at: answered.createdAt))))
        XCTAssertTrue(state.wantsTyping(agentId: "rvn", outbox: [], now: at.addingTimeInterval(5)), "its own turn runs, whatever the status says")
        state.apply(.call(CallView(id: "c9", agentId: "rvn", direction: .incoming, status: .active, startedAt: answered.createdAt)))
        XCTAssertFalse(state.wantsTyping(agentId: "rvn", outbox: [], now: at.addingTimeInterval(5)))
        XCTAssertFalse(state.wantsTyping(agentId: "nobody", outbox: [], now: at))
    }
}
