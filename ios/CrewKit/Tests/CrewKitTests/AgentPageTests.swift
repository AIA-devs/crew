import Foundation
import XCTest
@testable import CrewKit

final class AgentPageTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func sub(_ id: String, _ state: SubState = .active) -> SubView {
        SubView(id: id, title: id, state: state)
    }

    func testStatusAddsSubAgentsOnce() {
        let waiting = AgentView(id: "rvn", name: "RVN", status: .waitingForYou, openQuestions: 2, attention: 2, subagents: [sub("a"), sub("b"), sub("c", .queued), sub("d", .done)])
        XCTAssertEqual(AgentPageText.status(AgentStatusLine.of(waiting), agent: waiting), "Needs you · 2 questions · 3 sub-agents")
        let working = AgentView(id: "rvn", name: "RVN", status: .working, subagents: [sub("a")])
        XCTAssertEqual(AgentPageText.status(AgentStatusLine.of(working), agent: working), "Working · 1 sub-agent")
        let thinking = AgentView(id: "rvn", name: "RVN", status: .working, subagents: [sub("a"), sub("b")], activity: AgentActivity(kind: .web, at: ""))
        XCTAssertEqual(AgentPageText.status(AgentStatusLine.of(thinking), agent: thinking), "Searching the web · 2 sub-agents")
        let idle = AgentView(id: "rvn", name: "RVN", subagents: [sub("d", .done)])
        XCTAssertEqual(AgentPageText.status(AgentStatusLine.of(idle), agent: idle), "Idle")
    }

    func testAgendaAge() throws {
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        XCTAssertEqual(AgentPageText.age("2026-12-02T09:59:50.000Z", now: now, calendar: utc), "just now")
        XCTAssertEqual(AgentPageText.age("2026-12-02T09:56:00.000Z", now: now, calendar: utc), "4 min ago")
        XCTAssertEqual(AgentPageText.age("2026-12-02T08:00:00.000Z", now: now, calendar: utc), "2 h ago")
        XCTAssertEqual(AgentPageText.age("2026-11-28T08:00:00.000Z", now: now, calendar: utc), "since Nov 28")
        XCTAssertEqual(AgentPageText.age("", now: now, calendar: utc), "")
        XCTAssertEqual(AgentPageText.completed(4), "Completed · 4")
        XCTAssertEqual(AgentPageText.activeSubAgents(3), "3 active")
    }

    func testProfileDraft() {
        let plain = AgentView(id: "cw", name: "Claude Workers", projectName: "Claude Workers")
        var draft = ProfileDraft(agent: plain)
        XCTAssertEqual(draft.name, "")
        XCTAssertEqual(draft.character, "")
        XCTAssertTrue(draft.isSaved(in: plain))
        XCTAssertTrue(draft.fits)
        XCTAssertNil(draft.problem)

        draft.name = "  Кеша   Второй "
        draft.character = " Спокойный \n"
        XCTAssertEqual(draft.alias, "Кеша Второй")
        XCTAssertEqual(draft.persona, "Спокойный")
        XCTAssertFalse(draft.isSaved(in: plain))
        let saved = AgentView(id: "cw", name: "Кеша Второй", projectName: "Claude Workers", alias: "Кеша Второй", persona: "Спокойный")
        XCTAssertTrue(draft.isSaved(in: saved))
        XCTAssertEqual(ProfileDraft(agent: saved), ProfileDraft(name: "Кеша Второй", character: "Спокойный"))

        let blank = AgentView(id: "cw", name: "Claude Workers", alias: "", persona: "  ")
        XCTAssertTrue(ProfileDraft(name: " ", character: "").isSaved(in: blank))

        draft.name = String(repeating: "я", count: 33)
        XCTAssertTrue(draft.nameTooLong)
        XCTAssertFalse(draft.fits)
        XCTAssertEqual(draft.problem, "The name can be up to 32 characters.")
        draft.name = String(repeating: "я", count: 32)
        XCTAssertTrue(draft.fits)

        draft.character = String(repeating: "x", count: 1199)
        XCTAssertNil(draft.characterCount)
        draft.character = String(repeating: "x", count: 1200)
        XCTAssertEqual(draft.characterCount, "1200 / 1500")
        draft.character = String(repeating: "x", count: 1501)
        XCTAssertTrue(draft.characterTooLong)
        XCTAssertFalse(draft.fits)
        XCTAssertEqual(draft.problem, "The character can be up to 1500 characters.")
    }
}
