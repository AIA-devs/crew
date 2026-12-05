import Foundation
import XCTest
@testable import CrewKit

final class UsageTests: XCTestCase {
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

    let now: Date = CrewDate.parse("2026-12-03T08:00:00.000Z")!

    func meters() throws -> [UsageMeter] {
        guard case .usage(let meters) = try Fixture.frame("usage.json") else { throw XCTSkip("usage.json is not a usage frame") }
        return meters
    }

    func meter(left: Double = 81.4, spent: Double? = 19.2, since: String? = nil, checkedAt: String = "2026-12-03T07:58:00.000Z", error: String? = nil) -> UsageMeter {
        UsageMeter(id: "claude", name: "Claude", leftPercent: left, spent24h: spent, spentSince: since, checkedAt: checkedAt, error: error)
    }

    func testDecodesTheUsageFrame() throws {
        let meters = try meters()
        XCTAssertEqual(meters.map(\.id), [UsageMeter.claude, UsageMeter.elevenlabs])
        guard meters.count == 2 else { return XCTFail("expected 2 meters, got \(meters.count)") }
        let claude = meters[0]
        XCTAssertEqual(claude.name, "Claude")
        XCTAssertEqual(claude.leftPercent, 81.4)
        XCTAssertEqual(claude.severity, .normal)
        XCTAssertEqual(claude.resetsAt, "2026-12-03T11:00:00.000Z")
        XCTAssertEqual(claude.spent24h, 19.2)
        XCTAssertNil(claude.spentSince)
        XCTAssertFalse(claude.pace)
        XCTAssertEqual(claude.limits, [
            UsageLimit(label: "Session (5 h)", usedPercent: 18.6, resetsAt: "2026-12-03T11:00:00.000Z", severity: .normal),
            UsageLimit(label: "Week, all models", usedPercent: 41, resetsAt: "2026-12-10T08:00:00.000Z", severity: .warning),
            UsageLimit(label: "Week, Fable only", usedPercent: 92.5, resetsAt: nil, severity: .critical),
        ])
        XCTAssertNil(claude.detail)
        XCTAssertEqual(claude.checkedAt, "2026-12-03T07:58:00.000Z")
        XCTAssertNil(claude.error)

        let eleven = meters[1]
        XCTAssertEqual(eleven.severity, .warning)
        XCTAssertEqual(eleven.spentSince, "2026-12-02T15:30:00.000Z")
        XCTAssertTrue(eleven.pace)
        XCTAssertEqual(eleven.limits.map(\.label), ["Month"])
        XCTAssertEqual(eleven.detail, "62,061 of 131,840 credits used")
        XCTAssertEqual(eleven.error, "ElevenLabs did not answer.")
        XCTAssertEqual(ServerFrame.usage([]).type, "usage")
    }

    func testDecodingIsLenient() throws {
        let text = #"{"t":"usage","meters":[{"id":"claude","leftPercent":120,"severity":"apocalyptic","spent24h":-2,"limits":[{"label":"no percent"},{"label":"Week","usedPercent":-5,"severity":"bad"},7],"error":"","detail":"","checkedAt":"2026-12-03T07:58:00.000Z"},{"name":"no id","leftPercent":5},{"id":"elevenlabs","name":"ElevenLabs"},{"id":"future","leftPercent":64},42]}"#
        guard case .usage(let meters) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a usage frame") }
        XCTAssertEqual(meters.map(\.id), ["claude", "future"])
        guard meters.count == 2 else { return }
        XCTAssertEqual(meters[0].name, "claude")
        XCTAssertEqual(meters[0].leftPercent, 100)
        XCTAssertEqual(meters[0].severity, .normal)
        XCTAssertEqual(meters[0].spent24h, 0)
        XCTAssertEqual(meters[0].limits, [UsageLimit(label: "Week", usedPercent: 0, severity: .normal)])
        XCTAssertNil(meters[0].error)
        XCTAssertNil(meters[0].detail)
        XCTAssertEqual(meters[1], UsageMeter(id: "future", name: "future", leftPercent: 64))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"usage","meters":[]}"#), .usage([]))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"usage"}"#), .unknown(type: "usage"))
    }

    func testIndicatorTexts() throws {
        let meters = try meters()
        XCTAssertEqual(meters.map(UsageText.percent), ["81%", "53%"])
        XCTAssertEqual(meters.map(UsageText.delta), ["\u{2212}19", "\u{2212}4"])
        XCTAssertEqual(UsageText.percent(meter(left: 80.5)), "81%")
        XCTAssertEqual(UsageText.percent(meter(left: 0)), "0%")
        XCTAssertEqual(UsageText.percent(meter(left: 100)), "100%")
        XCTAssertEqual(UsageText.delta(meter(spent: 0.5)), "\u{2212}1")
        XCTAssertNil(UsageText.delta(meter(spent: 0.4)))
        XCTAssertNil(UsageText.delta(meter(spent: 0)))
        XCTAssertNil(UsageText.delta(meter(spent: nil)))
    }

    func testAccessibilityLabels() throws {
        let meters = try meters()
        XCTAssertEqual(meters.map { UsageText.accessibilityLabel($0, calendar: berlin) }, [
            "Claude: 81% left, 19% used in the last 24 hours",
            "ElevenLabs: 53% left, 4% used since 16:30",
        ])
        XCTAssertEqual(UsageText.accessibilityLabel(meter(spent: nil), calendar: berlin), "Claude: 81% left")
        XCTAssertEqual(UsageText.accessibilityLabel(meter(spent: 0.2), calendar: berlin), "Claude: 81% left, 0% used in the last 24 hours")
        XCTAssertEqual(UsageText.accessibilityLabel(meter(since: "not a date"), calendar: berlin), "Claude: 81% left, 19% used in the last 24 hours")
    }

    func testSpentLines() throws {
        XCTAssertEqual(UsageText.spent(meter(), calendar: berlin), "Last 24 h: 19% used")
        XCTAssertEqual(UsageText.spent(meter(since: "2026-12-02T15:30:00.000Z"), calendar: berlin), "Since 16:30: 19% used")
        XCTAssertEqual(UsageText.spent(meter(since: "2026-12-02T15:30:00.000Z"), calendar: utc), "Since 15:30: 19% used")
        XCTAssertEqual(UsageText.spent(meter(spent: nil), calendar: berlin), "Last 24 h: not known yet")
        XCTAssertEqual(UsageText.spent(meter(spent: nil, since: "2026-12-02T15:30:00.000Z"), calendar: berlin), "Last 24 h: not known yet")
    }

    func testResetPhrasesInLocalTime() {
        func resets(_ iso: String?, _ calendar: Calendar) -> String? {
            UsageText.resets(iso, now: now, calendar: calendar)
        }
        XCTAssertEqual(resets("2026-12-03T11:00:00.000Z", berlin), "resets 12:00")
        XCTAssertEqual(resets("2026-12-03T23:30:00.000Z", berlin), "resets tomorrow 00:30")
        XCTAssertEqual(resets("2026-12-03T23:30:00.000Z", utc), "resets 23:30")
        XCTAssertEqual(resets("2026-12-04T10:00:00Z", berlin), "resets tomorrow 11:00")
        XCTAssertEqual(resets("2026-12-05T10:00:00.000Z", berlin), "resets Sat 11:00")
        XCTAssertEqual(resets("2026-12-07T10:00:00.000Z", berlin), "resets Mon 11:00")
        XCTAssertEqual(resets("2026-12-09T22:59:00.000Z", berlin), "resets Wed 23:59")
        XCTAssertEqual(resets("2026-12-09T23:00:00.000Z", berlin), "resets 10 Dec")
        XCTAssertEqual(resets("2026-12-10T08:00:00.000Z", berlin), "resets 10 Dec")
        XCTAssertEqual(resets("2027-01-02T10:00:00.000Z", berlin), "resets 2 Jan")
        XCTAssertNil(resets(nil, berlin))
        XCTAssertNil(resets("soon", berlin))
    }

    func testCheckedLines() {
        func checked(_ iso: String, error: String? = nil) -> String? {
            UsageText.checked(meter(checkedAt: iso, error: error), now: now, calendar: berlin)
        }
        XCTAssertEqual(checked("2026-12-03T07:58:00.000Z"), "Checked 2 min ago")
        XCTAssertEqual(checked("2026-12-03T07:59:40.000Z"), "Checked just now")
        XCTAssertEqual(checked("2026-12-03T08:00:30.000Z"), "Checked just now")
        XCTAssertEqual(checked("2026-12-03T05:00:00.000Z"), "Checked 3 h ago")
        XCTAssertEqual(checked("2026-12-01T08:00:00.000Z"), "Checked on Dec 1")
        XCTAssertEqual(checked("2026-12-03T07:20:00.000Z", error: "Claude did not answer."), "Last checked 40 min ago")
        XCTAssertNil(checked(""))
    }

    func testDetailsForThePopover() throws {
        let meters = try meters()
        guard meters.count == 2 else { return XCTFail("expected 2 meters") }
        let claude = UsageText.details(meters[0], now: now, calendar: berlin)
        XCTAssertEqual(claude, UsageDetails(
            id: "claude",
            name: "Claude",
            left: "81% left",
            severity: .normal,
            limits: [
                UsageLimitLine(id: 0, label: "Session (5 h)", used: "19% used", resets: "resets 12:00", severity: .normal),
                UsageLimitLine(id: 1, label: "Week, all models", used: "41% used", resets: "resets 10 Dec", severity: .warning),
                UsageLimitLine(id: 2, label: "Week, Fable only", used: "93% used", resets: nil, severity: .critical),
            ],
            spent: "Last 24 h: 19% used",
            pace: nil,
            detail: nil,
            error: nil,
            checked: "Checked 2 min ago"
        ))
        XCTAssertEqual(UsageText.tooltip(meters[0], now: now, calendar: berlin), """
        Claude: 81% left
        Session (5 h): 19% used · resets 12:00
        Week, all models: 41% used · resets 10 Dec
        Week, Fable only: 93% used
        Last 24 h: 19% used
        Checked 2 min ago
        """)

        let eleven = UsageText.details(meters[1], now: now, calendar: berlin)
        XCTAssertEqual(eleven.left, "53% left")
        XCTAssertEqual(eleven.severity, .warning)
        XCTAssertEqual(eleven.pace, UsageText.pace)
        XCTAssertEqual(eleven.error, "ElevenLabs did not answer.")
        XCTAssertEqual(eleven.checked, "Last checked 40 min ago")
        XCTAssertEqual(eleven.lines, [
            "ElevenLabs: 53% left",
            "Month: 47% used · resets 28 Dec",
            "Since 16:30: 4% used",
            "At this pace it runs out before the reset",
            "62,061 of 131,840 credits used",
            "ElevenLabs did not answer.",
            "Last checked 40 min ago",
        ])
    }

    func testRefreshUsageSendsTheFrameWithoutTheOutbox() async throws {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.refreshUsage()
        XCTAssertFalse(offline)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let sent = await connection.refreshUsage()
        XCTAssertTrue(sent)
        let transport = try XCTUnwrap(pool.transports.first)
        let seen = await eventually { transport.sentTypes.contains("usage.refresh") }
        XCTAssertTrue(seen)
        let outbox = await connection.outbox.items
        XCTAssertEqual(outbox, [])
        await connection.stop()
    }
}
