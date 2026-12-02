import Foundation
import XCTest
@testable import CrewKit

final class ChatListTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    var now: Date { CrewDate.parse("2026-12-02T10:00:00.000Z")! }

    func v17() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        return state
    }

    func testSummaryFromTheSnapshot() throws {
        let state = try v17()
        XCTAssertEqual(ChatListText.summary(state.agents), "2 questions wait for you · 2 agents at work")
        XCTAssertEqual(state.chatList(now: now, calendar: utc).summary, "2 questions wait for you · 2 agents at work")
    }

    func testSummaryWords() {
        XCTAssertEqual(ChatListText.summary([]), "")
        XCTAssertEqual(ChatListText.summary([AgentView(id: "a", name: "A")]), "All quiet")
        XCTAssertEqual(ChatListText.summary([AgentView(id: "a", name: "A", status: .waitingForYou, openQuestions: 1, attention: 1)]), "1 question waits for you")
        XCTAssertEqual(ChatListText.summary([AgentView(id: "a", name: "A", status: .working)]), "1 agent at work")
        XCTAssertEqual(ChatListText.summary([
            AgentView(id: "a", name: "A", status: .waitingForYou, attention: 1),
            AgentView(id: "b", name: "B", status: .waitingForYou, attention: 2),
        ]), "2 agents need you")
        XCTAssertEqual(ChatListText.summary([
            AgentView(id: "a", name: "A", status: .waitingForYou, attention: 1),
            AgentView(id: "b", name: "B", status: .working),
            AgentView(id: "c", name: "C", status: .working),
            AgentView(id: "d", name: "D", status: .working),
        ]), "1 agent needs you · 3 agents at work")
    }

    func testPinnedAvatarsAndRows() throws {
        let page = try v17().chatList(now: now, calendar: utc)
        XCTAssertFalse(page.searching)
        XCTAssertEqual(page.pinned.map(\.id), ["claude-workers", "rvn"])
        XCTAssertEqual(page.rows.map(\.id), ["recapp", "heartbit", "yourproblemsuka"])

        let kesha = page.pinned[0]
        XCTAssertEqual(kesha.row.name, "Кеша")
        XCTAssertEqual(kesha.projectName, "Claude Workers")
        XCTAssertEqual(kesha.caption, "Searching the web")
        XCTAssertEqual(kesha.captionTone, .work)
        XCTAssertTrue(kesha.typing)
        XCTAssertEqual(kesha.unread, 1)
        XCTAssertTrue(kesha.canMarkRead)

        let rvn = page.pinned[1]
        XCTAssertEqual(rvn.caption, "2 questions")
        XCTAssertEqual(rvn.captionTone, .wait)
        XCTAssertFalse(rvn.typing)
        XCTAssertFalse(rvn.canMarkRead)

        let recapp = page.rows[0]
        XCTAssertTrue(recapp.typing)
        XCTAssertEqual(recapp.row.status.text, "Running a command")

        let heartbit = page.rows[1]
        XCTAssertEqual(heartbit.unread, 3)
        XCTAssertEqual(heartbit.captionTone, .quiet)
        XCTAssertEqual(heartbit.caption, "")
    }

    func testPinCaptions() {
        let idle = AgentView(id: "a", name: "A")
        XCTAssertEqual(ChatListText.pinCaption(agent: idle, status: AgentStatusLine.of(idle), inCall: false, time: "9:30").text, "9:30")
        let working = AgentView(id: "a", name: "A", status: .working, subagents: [SubView(id: "s", title: "S", state: .active)])
        XCTAssertEqual(ChatListText.pinCaption(agent: working, status: AgentStatusLine.of(working), inCall: false, time: "9:30").text, "Working")
        let waiting = AgentView(id: "a", name: "A", status: .waitingForYou, attention: 1)
        XCTAssertEqual(ChatListText.pinCaption(agent: waiting, status: AgentStatusLine.of(waiting), inCall: false, time: "").text, "Needs you")
        let one = AgentView(id: "a", name: "A", status: .waitingForYou, openQuestions: 1, attention: 1)
        XCTAssertEqual(ChatListText.pinCaption(agent: one, status: AgentStatusLine.of(one), inCall: false, time: "").text, "1 question")
        let refreshing = AgentView(id: "a", name: "A", status: .refreshing)
        XCTAssertEqual(ChatListText.pinCaption(agent: refreshing, status: AgentStatusLine.of(refreshing), inCall: false, time: "").tone, .refresh)
        let call = CallView(id: "c1", agentId: "a", direction: .outgoing, status: .active, startedAt: "2026-12-02T09:59:00.000Z")
        let caption = ChatListText.pinCaption(agent: waiting, status: AgentStatusLine.of(waiting, call: call), inCall: true, time: "")
        XCTAssertEqual(caption.text, "In a call")
        XCTAssertEqual(caption.tone, .work)
    }

    func testFourthPinIsARowWithItsPin() {
        var state = CrewState()
        state.apply(.snapshot(agents: [
            AgentView(id: "a", name: "A", pinnedAt: "2026-12-02T08:00:00.000Z"),
            AgentView(id: "b", name: "B", pinnedAt: "2026-12-02T08:01:00.000Z"),
            AgentView(id: "c", name: "C", pinnedAt: "2026-12-02T08:02:00.000Z"),
            AgentView(id: "d", name: "D", pinnedAt: "2026-12-02T08:03:00.000Z"),
            AgentView(id: "e", name: "E"),
        ], messages: [:]))
        let page = state.chatList(now: now, calendar: utc)
        XCTAssertEqual(page.pinned.map(\.id), ["d", "c", "b"])
        XCTAssertEqual(page.rows.map(\.id), ["a", "e"])
        XCTAssertTrue(page.rows[0].row.pinned)
        XCTAssertFalse(page.rows[1].row.pinned)
    }

    func testSearchByNameProjectAndPreview() throws {
        let state = try v17()
        let byAlias = state.chatList(query: "  кеш ", now: now, calendar: utc)
        XCTAssertTrue(byAlias.searching)
        XCTAssertEqual(byAlias.query, "кеш")
        XCTAssertEqual(byAlias.pinned, [])
        XCTAssertEqual(byAlias.rows.map(\.id), ["claude-workers"])

        XCTAssertEqual(state.chatList(query: "CLAUDE", now: now, calendar: utc).rows.map(\.id), ["claude-workers"])
        XCTAssertEqual(state.chatList(query: "heart", now: now, calendar: utc).rows.map(\.id), ["heartbit"])

        let rvn = try XCTUnwrap(state.chatList(now: now, calendar: utc).pinned.first { $0.id == "rvn" })
        let word = try XCTUnwrap(rvn.row.preview.split(separator: " ").last.map(String.init))
        XCTAssertTrue(state.chatList(query: word.uppercased(), now: now, calendar: utc).rows.map(\.id).contains("rvn"))

        let none = state.chatList(query: "zzz", now: now, calendar: utc)
        XCTAssertTrue(none.noResults)
        XCTAssertEqual(state.chatList(query: "   ", now: now, calendar: utc).pinned.count, 2)
    }

    func testSearchFoldsCaseAndDiacritics() {
        let row = AgentRow(id: "a", name: "Café Bot", initials: "CB", dot: .quiet, preview: "Готово к выкатке", time: nil, counter: 0, counterIsAttention: false)
        let item = ChatListItem(row: row, projectName: "Kitchen", unread: 0, caption: "", captionTone: .quiet, typing: false)
        XCTAssertTrue(ChatListText.matches(item, query: "cafe"))
        XCTAssertTrue(ChatListText.matches(item, query: "КАТКЕ"))
        XCTAssertTrue(ChatListText.matches(item, query: "kitch"))
        XCTAssertTrue(ChatListText.matches(item, query: ""))
        XCTAssertFalse(ChatListText.matches(item, query: "tea"))
    }

    func testAccessibilityAndBadge() throws {
        var row = AgentRow(id: "a", name: "RVN", initials: "RV", dot: .wait, preview: "Отозвать доступ?", time: nil, counter: 2, counterIsAttention: true)
        row.pinned = true
        row.status = AgentStatusLine(tone: .wait, text: "Needs you · 2 questions")
        let item = ChatListItem(row: row, projectName: "RVN", unread: 0, caption: "2 questions", captionTone: .wait, typing: false)
        XCTAssertEqual(ChatListText.accessibility(item, time: "09:38"), "RVN, pinned, Needs you · 2 questions, 2 need you, Отозвать доступ?, 09:38")
        row.counter = 1
        row.counterIsAttention = false
        row.pinned = false
        row.preview = ""
        row.status = AgentStatusLine(tone: .quiet, text: "Idle")
        XCTAssertEqual(ChatListText.badge(row), "1 unread")
        let quiet = ChatListItem(row: row, projectName: "RVN", unread: 1, caption: "", captionTone: .quiet, typing: false)
        XCTAssertEqual(ChatListText.accessibility(quiet, time: ""), "RVN, Idle, 1 unread, No messages yet")
        row.counter = 0
        XCTAssertEqual(ChatListText.badge(row), "")
    }

    func testSleepText() {
        XCTAssertNil(ChatListText.sleep(nil, agentName: nil, calendar: utc))
        XCTAssertEqual(ChatListText.sleep(SleepState(since: "2026-12-02T01:12:00.000Z", by: "rvn"), agentName: "RVN", calendar: utc), "Turned on by RVN at 01:12")
        XCTAssertEqual(ChatListText.sleep(SleepState(since: "2026-12-02T01:12:00.000Z", by: nil), agentName: nil, calendar: utc), "Turned on at 01:12")
        XCTAssertEqual(ChatListText.sleep(SleepState(since: "garbage", by: nil), agentName: nil, calendar: utc), "Turned on")
    }
}
