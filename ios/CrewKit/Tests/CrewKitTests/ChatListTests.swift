import Foundation
import XCTest
@testable import CrewKit

final class ChatListTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func v17() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        return state
    }

    func testSummaryFromTheSnapshot() throws {
        let state = try v17()
        XCTAssertEqual(ChatListText.summary(state.agents), "2 questions wait for you · 2 agents at work")
        XCTAssertEqual(state.chatList().summary, "2 questions wait for you · 2 agents at work")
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

    func testPinnedChatsAreOrdinaryRowsOnTop() throws {
        let page = try v17().chatList()
        XCTAssertFalse(page.searching)
        XCTAssertEqual(page.rows.map(\.id), ["claude-workers", "rvn", "recapp", "heartbit", "yourproblemsuka"])
        XCTAssertEqual(page.rows.map(\.row.pinned), [true, true, false, false, false])

        let kesha = page.rows[0]
        XCTAssertEqual(kesha.row.name, "Кеша")
        XCTAssertEqual(kesha.projectName, "Claude Workers")
        XCTAssertEqual(kesha.row.status.text, "Searching the web")
        XCTAssertTrue(kesha.typing)
        XCTAssertEqual(kesha.unread, 1)
        XCTAssertTrue(kesha.canMarkRead)

        let rvn = page.rows[1]
        XCTAssertFalse(rvn.typing)
        XCTAssertFalse(rvn.canMarkRead)

        let recapp = page.rows[2]
        XCTAssertTrue(recapp.typing)
        XCTAssertEqual(recapp.row.status.text, "Running a command")

        let heartbit = page.rows[3]
        XCTAssertEqual(heartbit.unread, 3)
        XCTAssertFalse(heartbit.typing)
    }

    func testEveryPinnedChatStaysOnTopWhateverItsLastMessage() {
        var state = CrewState()
        state.apply(.snapshot(agents: [
            AgentView(id: "a", name: "A", pinnedAt: "2026-12-02T08:00:00.000Z", lastMessageAt: "2026-11-01T08:00:00.000Z"),
            AgentView(id: "b", name: "B", pinnedAt: "2026-12-02T08:01:00.000Z"),
            AgentView(id: "c", name: "C", pinnedAt: "2026-12-02T08:02:00.000Z"),
            AgentView(id: "d", name: "D", pinnedAt: "2026-12-02T08:03:00.000Z"),
            AgentView(id: "e", name: "E", lastMessageAt: "2026-12-02T09:59:00.000Z"),
        ], messages: [:]))
        let page = state.chatList()
        XCTAssertEqual(page.rows.map(\.id), ["d", "c", "b", "a", "e"])
        XCTAssertEqual(page.rows.map(\.row.pinned), [true, true, true, true, false])
    }

    func testSearchByNameProjectAndPreview() throws {
        let state = try v17()
        let byAlias = state.chatList(query: "  кеш ")
        XCTAssertTrue(byAlias.searching)
        XCTAssertEqual(byAlias.query, "кеш")
        XCTAssertEqual(byAlias.rows.map(\.id), ["claude-workers"])

        XCTAssertEqual(state.chatList(query: "CLAUDE").rows.map(\.id), ["claude-workers"])
        XCTAssertEqual(state.chatList(query: "heart").rows.map(\.id), ["heartbit"])

        let rvn = try XCTUnwrap(state.chatList().rows.first { $0.id == "rvn" })
        let word = try XCTUnwrap(rvn.row.preview.split(separator: " ").last.map(String.init))
        XCTAssertTrue(state.chatList(query: word.uppercased()).rows.map(\.id).contains("rvn"))

        let none = state.chatList(query: "zzz")
        XCTAssertTrue(none.noResults)
        XCTAssertEqual(state.chatList(query: "   ").rows.count, 5)
    }

    func testSearchFoldsCaseAndDiacritics() {
        let row = AgentRow(id: "a", name: "Café Bot", initials: "CB", dot: .quiet, preview: "Готово к выкатке", time: nil, counter: 0, counterIsAttention: false)
        let item = ChatListItem(row: row, projectName: "Kitchen", unread: 0, typing: false)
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
        let item = ChatListItem(row: row, projectName: "RVN", unread: 0, typing: false)
        XCTAssertEqual(ChatListText.accessibility(item, time: "09:38"), "RVN, pinned, Needs you · 2 questions, 2 need you, Отозвать доступ?, 09:38")
        row.counter = 1
        row.counterIsAttention = false
        row.pinned = false
        row.preview = ""
        row.status = AgentStatusLine(tone: .quiet, text: "Idle")
        XCTAssertEqual(ChatListText.badge(row), "1 unread")
        let quiet = ChatListItem(row: row, projectName: "RVN", unread: 1, typing: false)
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
