import Foundation
import XCTest
@testable import CrewKit

final class ScheduleTests: XCTestCase {
    var berlin: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Berlin")!
        return calendar
    }

    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func date(_ iso: String) throws -> Date {
        try XCTUnwrap(CrewDate.parse(iso))
    }

    func v18() throws -> AgentView {
        guard case .agent(let agent) = try Fixture.frame("agent-v18.json") else {
            throw XCTSkip("agent-v18.json is not an agent frame")
        }
        return agent
    }

    func testDecodesSchedules() throws {
        let rvn = try v18()
        XCTAssertEqual(rvn.schedules.map(\.id), ["r4", "r2", "w3", "w5"])
        XCTAssertEqual(rvn.schedules[0], ScheduleItem(id: "r4", kind: .reminder, text: "Проверить, дошёл ли платёж", task: "billing", createdAt: "2026-12-02T09:00:00.000Z", nextAt: "2026-12-02T15:30:00.000Z"))
        XCTAssertEqual(rvn.schedules[0].icon, .once)
        XCTAssertFalse(rvn.schedules[0].repeats)
        XCTAssertNotNil(rvn.schedules[0].nextDate)
        XCTAssertNotNil(rvn.schedules[0].createdDate)

        let daily = rvn.schedules[1]
        XCTAssertEqual(daily.repeatRule, "weekdays 09:00")
        XCTAssertTrue(daily.repeats)
        XCTAssertEqual(daily.icon, .repeating)
        XCTAssertEqual(daily.until, "2026-12-31T22:00:00.000Z")
        XCTAssertNil(daily.task)

        let ci = rvn.schedules[2]
        XCTAssertEqual(ci.kind, .watch)
        XCTAssertTrue(ci.isWatch)
        XCTAssertEqual(ci.icon, .watch)
        XCTAssertEqual(ci.every, 300_000)
        XCTAssertEqual(ci.check, "gh run list --branch release --limit 1 --json conclusion | grep -q success")
        XCTAssertEqual(ci.lastCheckAt, "2026-12-02T09:40:00.000Z")
        XCTAssertNotNil(ci.lastCheckDate)
        XCTAssertNotNil(ci.untilDate)
        XCTAssertTrue(ci.failing)
        XCTAssertFalse(ci.repeats)

        let health = rvn.schedules[3]
        XCTAssertEqual(health.every, 60_000)
        XCTAssertNil(health.until)
        XCTAssertNil(health.lastCheckAt)
        XCTAssertFalse(health.failing)
    }

    func testAnOlderServerHasNoSchedules() throws {
        guard case .agent(let old) = try Fixture.frame("agent.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(old.schedules, [])
        guard case .agent(let v17) = try Fixture.frame("agent-v17.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(v17.schedules, [])
        XCTAssertEqual(v17.agenda.count, 1)
        guard case .snapshot(let agents, _, _, _, _, _, _, _, _) = try Fixture.frame("snapshot-v17.json") else { return XCTFail("not a snapshot") }
        XCTAssertTrue(agents.allSatisfy { $0.schedules.isEmpty })
        XCTAssertEqual(AgentView(id: "a", name: "A").schedules, [])
    }

    func testBrokenSchedulesAreTolerated() throws {
        let text = #"{"t":"agent","agent":{"id":"a","name":"A","schedules":[{"id":"w7","text":"no kind"},{"text":"no id","kind":"reminder"},5,{"id":"r1","kind":"later","text":"odd","repeat":"","every":"x","failing":"yes"}]}}"#
        guard case .agent(let agent) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not an agent") }
        XCTAssertEqual(agent.schedules.map(\.id), ["w7", "r1"])
        XCTAssertEqual(agent.schedules[0].kind, .watch)
        XCTAssertEqual(agent.schedules[0].createdAt, "")
        XCTAssertNil(agent.schedules[0].nextAt)
        XCTAssertEqual(agent.schedules[1].kind.rawValue, "later")
        XCTAssertFalse(agent.schedules[1].isWatch)
        XCTAssertFalse(agent.schedules[1].repeats)
        XCTAssertEqual(agent.schedules[1].icon, .once)
        XCTAssertNil(agent.schedules[1].every)
        XCTAssertFalse(agent.schedules[1].failing)

        let wrong = #"{"t":"agent","agent":{"id":"a","name":"A","schedules":"none"}}"#
        guard case .agent(let other) = try XCTUnwrap(ServerFrame.decode(wrong)) else { return XCTFail("not an agent") }
        XCTAssertEqual(other.schedules, [])
    }

    func testAnAgentFrameReplacesTheListAndTheCacheKeepsIt() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertEqual(state.agent("rvn")?.schedules, [])
        state.apply(try Fixture.frame("agent-v18.json"))
        XCTAssertEqual(state.agent("rvn")?.schedules.map(\.id), ["r4", "r2", "w3", "w5"])

        let data = try SnapshotStore.encode(CachedCrew(state: state, savedAt: Date(timeIntervalSince1970: 1_800_000_000)))
        let restored = try SnapshotStore.decode(data).restored()
        XCTAssertEqual(restored.agent("rvn")?.schedules, state.agent("rvn")?.schedules)
        XCTAssertEqual(restored.agent("rvn")?.schedules[1].repeatRule, "weekdays 09:00")

        var rvn = try XCTUnwrap(state.agent("rvn"))
        rvn.schedules.removeAll { $0.id == "w3" }
        state.apply(.agent(rvn))
        XCTAssertEqual(state.agent("rvn")?.schedules.map(\.id), ["r4", "r2", "w5"])
    }

    func testScheduleCancelFrame() {
        XCTAssertEqual(ClientFrame.scheduleCancel(agentId: "rvn", itemId: "w3").encoded(), #"{"agentId":"rvn","itemId":"w3","t":"schedule.cancel"}"#)
        XCTAssertEqual(ClientFrame.scheduleCancel(agentId: "claude-workers", itemId: "r12").encoded(), #"{"agentId":"claude-workers","itemId":"r12","t":"schedule.cancel"}"#)
        XCTAssertNil(ClientFrame.scheduleCancel(agentId: "rvn", itemId: "w3").clientId)
        XCTAssertEqual(ClientFrame.scheduleCancel(agentId: "rvn", itemId: "w3").with(clientId: "c1"), .scheduleCancel(agentId: "rvn", itemId: "w3"))
    }

    func testConnectionSendsScheduleCancel() async throws {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let snapshot = try Fixture.text("snapshot-v17.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.cancelSchedule(agentId: "rvn", itemId: "w3")
        XCTAssertFalse(offline)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let sent = await connection.cancelSchedule(agentId: "rvn", itemId: "w3")
        XCTAssertTrue(sent)
        let transport = try XCTUnwrap(pool.transports.first)
        let written = await eventually { transport.sentTypes.contains("schedule.cancel") }
        XCTAssertTrue(written)
        XCTAssertTrue(transport.sentTexts.contains(#"{"agentId":"rvn","itemId":"w3","t":"schedule.cancel"}"#))
        await connection.stop()
    }

    func testReminderWhenLine() throws {
        let now = try date("2026-12-02T10:00:00.000Z")
        let rvn = try v18()
        XCTAssertEqual(ScheduleText.line(rvn.schedules[0], now: now, calendar: berlin), ScheduleLine(text: "Today 16:30"))
        XCTAssertEqual(ScheduleText.line(rvn.schedules[1], now: now, calendar: berlin), ScheduleLine(text: "Tomorrow 09:00 · weekdays 09:00"))

        let unscheduled = ScheduleItem(id: "r9", kind: .reminder, text: "x", repeatRule: "every Mon 10:00")
        XCTAssertEqual(ScheduleText.line(unscheduled, now: now, calendar: berlin).text, "every Mon 10:00")
        let blankRule = ScheduleItem(id: "r9", kind: .reminder, text: "x", nextAt: "2026-12-02T17:00:00.000Z", repeatRule: "  ")
        XCTAssertEqual(ScheduleText.line(blankRule, now: now, calendar: berlin).text, "Today 18:00")
        XCTAssertEqual(blankRule.icon, .once)
        let empty = ScheduleItem(id: "r9", kind: .reminder, text: "x", nextAt: "garbage")
        XCTAssertEqual(ScheduleText.line(empty, now: now, calendar: berlin), ScheduleLine(text: ""))
        let failingReminder = ScheduleItem(id: "r9", kind: .reminder, text: "x", nextAt: "2026-12-02T17:00:00.000Z", failing: true)
        XCTAssertFalse(ScheduleText.line(failingReminder, now: now, calendar: berlin).failing)
    }

    func testWhenUsesTheLocalDayAndTime() throws {
        let now = try date("2026-12-02T10:00:00.000Z")
        let cases: [(String, String)] = [
            ("2026-12-02T10:00:00.000Z", "Today 11:00"),
            ("2026-12-02T22:59:00.000Z", "Today 23:59"),
            ("2026-12-02T23:30:00.000Z", "Tomorrow 00:30"),
            ("2026-12-03T09:00:00.000Z", "Tomorrow 10:00"),
            ("2026-12-04T09:00:00.000Z", "Fri 10:00"),
            ("2026-12-05T13:40:00.000Z", "Sat 14:40"),
            ("2026-12-08T09:00:00.000Z", "Tue 10:00"),
            ("2026-12-09T09:00:00.000Z", "Dec 9, 10:00"),
            ("2026-12-14T09:00:00.000Z", "Dec 14, 10:00"),
            ("2027-01-03T09:00:00.000Z", "Jan 3, 2027, 10:00"),
            ("2026-12-01T09:00:00.000Z", "Yesterday 10:00"),
            ("2026-11-30T09:00:00.000Z", "Nov 30, 10:00"),
        ]
        for (iso, expected) in cases {
            XCTAssertEqual(ScheduleText.when(try date(iso), now: now, calendar: berlin), expected, iso)
        }
        XCTAssertEqual(ScheduleText.when(try date("2026-12-02T23:30:00.000Z"), now: now, calendar: utc), "Today 23:30")
        XCTAssertEqual(ScheduleText.when(nil, now: now, calendar: berlin), "")
        let pastMidnightInBerlin = try date("2026-12-02T23:30:00.000Z")
        XCTAssertEqual(ScheduleText.when(try date("2026-12-03T06:00:00.000Z"), now: pastMidnightInBerlin, calendar: berlin), "Today 07:00")
        XCTAssertEqual(ScheduleText.when(try date("2026-12-03T06:00:00.000Z"), now: pastMidnightInBerlin, calendar: utc), "Tomorrow 06:00")
    }

    func testWatcherLine() throws {
        let now = try date("2026-12-02T10:00:00.000Z")
        let rvn = try v18()
        let ci = ScheduleText.line(rvn.schedules[2], now: now, calendar: berlin)
        XCTAssertEqual(ci, ScheduleLine(text: "Watching · every 5 min · until Sat 14:40", failing: true))
        XCTAssertEqual(ci.spoken, "Watching · every 5 min · until Sat 14:40 · check failing")
        let health = ScheduleText.line(rvn.schedules[3], now: now, calendar: berlin)
        XCTAssertEqual(health, ScheduleLine(text: "Watching · every 1 min"))
        XCTAssertEqual(health.spoken, "Watching · every 1 min")

        for item in rvn.schedules {
            let line = ScheduleText.line(item, now: now, calendar: berlin)
            XCTAssertFalse(line.spoken.contains("grep"), item.id)
            XCTAssertFalse(line.spoken.contains("curl"), item.id)
            if let task = item.task { XCTAssertFalse(line.spoken.contains(task), item.id) }
        }

        let today = ScheduleItem(id: "w1", kind: .watch, text: "x", every: 7_200_000, until: "2026-12-02T13:40:00.000Z")
        XCTAssertEqual(ScheduleText.line(today, now: now, calendar: berlin).text, "Watching · every 2 h · until 14:40")
        let tomorrow = ScheduleItem(id: "w1", kind: .watch, text: "x", every: 86_400_000, until: "2026-12-03T08:00:00.000Z")
        XCTAssertEqual(ScheduleText.line(tomorrow, now: now, calendar: berlin).text, "Watching · every 1 d · until tomorrow 09:00")
        let bare = ScheduleItem(id: "w1", kind: .watch, text: "x", failing: true)
        XCTAssertEqual(ScheduleText.line(bare, now: now, calendar: berlin), ScheduleLine(text: "Watching", failing: true))
        XCTAssertEqual(ScheduleLine(text: "", failing: true).spoken, "check failing")
    }

    func testUntilAndEvery() throws {
        let now = try date("2026-12-02T10:00:00.000Z")
        XCTAssertEqual(ScheduleText.until(try date("2026-12-02T13:40:00.000Z"), now: now, calendar: berlin), "14:40")
        XCTAssertEqual(ScheduleText.until(try date("2026-12-03T08:00:00.000Z"), now: now, calendar: berlin), "tomorrow 09:00")
        XCTAssertEqual(ScheduleText.until(try date("2026-12-01T08:00:00.000Z"), now: now, calendar: berlin), "yesterday 09:00")
        XCTAssertEqual(ScheduleText.until(try date("2026-12-05T13:40:00.000Z"), now: now, calendar: berlin), "Sat 14:40")
        XCTAssertEqual(ScheduleText.until(nil, now: now, calendar: berlin), "")

        XCTAssertEqual(ScheduleText.every(60_000), "every 1 min")
        XCTAssertEqual(ScheduleText.every(300_000), "every 5 min")
        XCTAssertEqual(ScheduleText.every(5_400_000), "every 90 min")
        XCTAssertEqual(ScheduleText.every(3_600_000), "every 1 h")
        XCTAssertEqual(ScheduleText.every(7_200_000), "every 2 h")
        XCTAssertEqual(ScheduleText.every(86_400_000), "every 1 d")
        XCTAssertEqual(ScheduleText.every(172_800_000), "every 2 d")
        XCTAssertEqual(ScheduleText.every(30_000), "every 30 s")
        XCTAssertEqual(ScheduleText.every(400), "every 1 s")
        XCTAssertEqual(ScheduleText.every(0), "")
        XCTAssertEqual(ScheduleText.every(-5), "")
        XCTAssertEqual(ScheduleText.every(nil), "")
    }

    func testAScheduleRemovalStaysPendingUntilTheAgentFrameDropsIt() throws {
        let sent = try date("2026-12-02T10:00:00.000Z")
        let rvn = try v18()
        var removals = ScheduleRemovals()
        XCTAssertTrue(removals.begin("w3", at: sent))
        XCTAssertFalse(removals.begin("w3", at: sent.addingTimeInterval(1)))
        XCTAssertTrue(removals.isPending("w3"))
        XCTAssertFalse(removals.isPending("r4"))
        XCTAssertEqual(removals.deadline, sent.addingTimeInterval(6))

        removals.confirm(rvn.schedules)
        XCTAssertTrue(removals.isPending("w3"))
        removals.confirm(rvn.schedules.filter { $0.id != "w3" })
        XCTAssertFalse(removals.isPending("w3"))
        XCTAssertTrue(removals.isEmpty)
        XCTAssertNil(removals.deadline)
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(60)), [])
    }

    func testAnUnconfirmedScheduleRemovalComesBackAfterSixSeconds() throws {
        let sent = try date("2026-12-02T10:00:00.000Z")
        let rvn = try v18()
        var removals = ScheduleRemovals()
        removals.begin("r4", at: sent)
        removals.begin("w5", at: sent.addingTimeInterval(3))
        removals.confirm(rvn.schedules)
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(5.9)), [])
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(6)), ["r4"])
        XCTAssertFalse(removals.isPending("r4"))
        XCTAssertTrue(removals.isPending("w5"))
        XCTAssertEqual(removals.deadline, sent.addingTimeInterval(9))
        XCTAssertEqual(removals.expire(now: sent.addingTimeInterval(9)), ["w5"])
        XCTAssertTrue(removals.isEmpty)
        XCTAssertTrue(removals.begin("r4", at: sent.addingTimeInterval(10)))
        XCTAssertEqual(ScheduleRemovals.confirmWindow, AgendaRemovals.confirmWindow)
    }

    func testSectionTexts() {
        XCTAssertEqual(ScheduleText.sectionTitle, "Reminders")
        XCTAssertEqual(ScheduleText.failing, "check failing")
        XCTAssertEqual(ScheduleText.removeFailed, "Couldn’t remove it. Try again.")
        XCTAssertEqual(ScheduleText.kindLabel(.once), "Reminder")
        XCTAssertEqual(ScheduleText.kindLabel(.repeating), "Repeating reminder")
        XCTAssertEqual(ScheduleText.kindLabel(.watch), "Watcher")
    }
}
