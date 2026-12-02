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

    func testAgendaAgeMatchesTheWebAtEveryBoundary() throws {
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        let cases: [(TimeInterval, String)] = [
            (0, "just now"),
            (44, "just now"),
            (45, "1 min ago"),
            (89, "1 min ago"),
            (90, "2 min ago"),
            (3569, "59 min ago"),
            (3570, "1 h ago"),
            (3600, "1 h ago"),
            (7199, "2 h ago"),
            (86369, "23 h ago"),
            (86370, "since Dec 1"),
            (86400, "since Dec 1"),
            (-30, "just now"),
        ]
        for (seconds, expected) in cases {
            let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(now.addingTimeInterval(-seconds))
            XCTAssertEqual(AgentPageText.age(iso, now: now, calendar: utc), expected, "\(seconds) s")
        }
    }

    func testStatusTailIsWhatFollowsTheActivity() {
        let thinking = AgentView(id: "rvn", name: "RVN", status: .working, subagents: [sub("a"), sub("b")], activity: AgentActivity(kind: .web, at: ""))
        let line = AgentStatusLine.of(thinking)
        XCTAssertEqual(AgentPageText.statusTail(line, agent: thinking), " · 2 sub-agents")
        let alone = AgentView(id: "rvn", name: "RVN", status: .working, activity: AgentActivity(kind: .memory, at: ""))
        XCTAssertEqual(AgentPageText.statusTail(AgentStatusLine.of(alone), agent: alone), "")
        let working = AgentView(id: "rvn", name: "RVN", status: .working, subagents: [sub("a")])
        XCTAssertEqual(AgentPageText.statusTail(AgentStatusLine.of(working), agent: working), "")
    }

    func testAnAgendaItemStaysPendingUntilTheAgentFrameDropsIt() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        let a1 = AgendaItem(id: "a1", text: "Demo", task: nil, createdAt: "", updatedAt: "")
        let a2 = AgendaItem(id: "a2", text: "Push", task: nil, createdAt: "", updatedAt: "")
        var removals = AgendaRemovals()
        XCTAssertTrue(removals.isEmpty)
        XCTAssertNil(removals.deadline)
        XCTAssertTrue(removals.begin("a1", at: sent))
        XCTAssertFalse(removals.begin("a1", at: sent.addingTimeInterval(2)))
        XCTAssertTrue(removals.isPending("a1"))
        XCTAssertFalse(removals.isPending("a2"))
        XCTAssertEqual(removals.deadline, sent.addingTimeInterval(6))

        removals.confirm([a1, a2])
        XCTAssertTrue(removals.isPending("a1"))
        removals.confirm([a2])
        XCTAssertFalse(removals.isPending("a1"))
        XCTAssertTrue(removals.isEmpty)
        XCTAssertNil(removals.deadline)
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(60)), [])
    }

    func testAnUnconfirmedRemovalComesBackAfterSixSeconds() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        var removals = AgendaRemovals()
        removals.begin("a1", at: sent)
        removals.begin("a2", at: sent.addingTimeInterval(4))
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(5.9)), [])
        XCTAssertTrue(removals.isPending("a1"))
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(6)), ["a1"])
        XCTAssertFalse(removals.isPending("a1"))
        XCTAssertTrue(removals.isPending("a2"))
        XCTAssertEqual(removals.deadline, sent.addingTimeInterval(10))
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(10)), ["a2"])
        XCTAssertTrue(removals.isEmpty)
        XCTAssertTrue(removals.begin("a1", at: sent.addingTimeInterval(11)))
    }

    func testSavingAnUnchangedProfileJustCloses() {
        let named = AgentView(id: "cw", name: "Кеша", projectName: "Claude Workers", alias: "Кеша", persona: "Спокойный")
        XCTAssertEqual(ProfileDraft(agent: named).save(for: named, online: true), .close)
        XCTAssertEqual(ProfileDraft(name: "  Кеша ", character: " Спокойный\n").save(for: named, online: true), .close)
        XCTAssertEqual(ProfileDraft(name: "Кеша", character: "Спокойный").save(for: named, online: false), .close)
        XCTAssertTrue(ProfileDraft(name: "Кеша ", character: "Спокойный").canSave(for: named, online: false))

        let plain = AgentView(id: "cw", name: "Claude Workers", projectName: "Claude Workers")
        XCTAssertEqual(ProfileDraft(name: "   ", character: "\n").save(for: plain, online: true), .close)

        XCTAssertEqual(ProfileDraft(name: " Кеша ", character: "").save(for: named, online: true), .send(alias: "Кеша", persona: nil))
        XCTAssertEqual(ProfileDraft(name: "", character: "Спокойный").save(for: named, online: true), .send(alias: nil, persona: "Спокойный"))
        XCTAssertEqual(ProfileDraft(name: "Кеша", character: "Весёлый").save(for: named, online: false), .offline)
        XCTAssertFalse(ProfileDraft(name: "Кеша", character: "Весёлый").canSave(for: named, online: false))
        XCTAssertTrue(ProfileDraft(name: "Кеша", character: "Весёлый").canSave(for: named, online: true))
        let long = ProfileDraft(name: String(repeating: "я", count: 33), character: "")
        XCTAssertEqual(long.save(for: named, online: true), .tooLong("The name can be up to 32 characters."))
        XCTAssertFalse(long.canSave(for: named, online: true))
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
