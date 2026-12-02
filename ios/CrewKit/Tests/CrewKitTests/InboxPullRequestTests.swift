import Foundation
import XCTest
@testable import CrewKit

final class InboxPullRequestTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func items() throws -> [InboxItem] {
        guard case .inbox(let items) = try Fixture.frame("inbox-pr.json") else { throw XCTSkip("inbox-pr.json is not an inbox frame") }
        return items
    }

    func fastSettings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    func testDecodesPullRequestsWithAndWithoutAnAgent() throws {
        let items = try items()
        XCTAssertEqual(items.map(\.id), ["q17", "c30", "pr:AIA-devs/crew#41", "pr:acme/website#7", "a3"])
        guard items.count == 5 else { return XCTFail("expected 5 items, got \(items.count)") }
        XCTAssertEqual(items[2].kind, .pr)
        XCTAssertEqual(items[2].agentId, "claude-workers")
        XCTAssertEqual(items[2].pr, InboxPullRequest(repo: "AIA-devs/crew", number: 41, title: "Show the waiting-for-you list in the iPhone app", url: "https://github.com/AIA-devs/crew/pull/41", createdAt: "2026-11-30T12:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", review: "changes_requested", checks: "failing", conflicts: true))
        XCTAssertEqual(items[2].pr?.line, "AIA-devs/crew #41")
        XCTAssertEqual(items[2].pr?.link, URL(string: "https://github.com/AIA-devs/crew/pull/41"))
        XCTAssertTrue(items[2].isShowable)

        XCTAssertNil(items[3].agentId)
        XCTAssertEqual(items[3].pr?.repo, "acme/website")
        XCTAssertEqual(items[3].pr?.author, "pipeline-bot")
        XCTAssertEqual(items[3].pr?.line, "acme/website #7 · by pipeline-bot")
        XCTAssertNil(items[3].pr?.review)
        XCTAssertNil(items[3].pr?.checks)
        XCTAssertEqual(items[3].pr?.chips, [])
        XCTAssertTrue(items[3].isShowable)
    }

    func testOnlyPullRequestsMayComeWithoutAnAgent() throws {
        let text = #"""
        {"t":"inbox","items":[
          {"id":"pr:o/a#1","kind":"pr","pr":{"repo":"o/a","number":1,"title":"A","url":"https://github.com/o/a/pull/1","createdAt":"2026-12-01T10:00:00.000Z"}},
          {"id":"pr:o/b#2","kind":"pr","agentId":"","pr":{"repo":"o/b","number":"2","title":7,"review":5,"checks":"later","conflicts":"yes"}},
          {"id":"pr:o/c#3","kind":"pr","agentId":null},
          {"id":"a7","kind":"agenda","agentId":null,"agenda":{"id":"a7","text":"x"}},
          {"id":"c9","kind":"missed-call"},
          {"id":"q9","kind":"question","agentId":null,"message":{"id":9,"agentId":"rvn","role":"agent","kind":"question","body":{"questionId":"q9","status":"open"},"createdAt":"2026-12-02T08:00:00.000Z"}}
        ]}
        """#
        guard case .inbox(let items) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not an inbox frame") }
        XCTAssertEqual(items.map(\.id), ["pr:o/a#1", "pr:o/b#2", "pr:o/c#3", "q9"])
        guard items.count == 4 else { return XCTFail("expected 4 items, got \(items.count)") }
        XCTAssertNil(items[0].agentId)
        XCTAssertEqual(items[0].at, "2026-12-01T10:00:00.000Z")
        XCTAssertEqual(items[0].pr?.updatedAt, "2026-12-01T10:00:00.000Z")
        XCTAssertNil(items[1].agentId)
        XCTAssertEqual(items[1].pr, InboxPullRequest(repo: "o/b", number: 0, title: "", review: nil, checks: "later", conflicts: false))
        XCTAssertEqual(items[1].pr?.line, "o/b")
        XCTAssertNil(items[1].pr?.link)
        XCTAssertTrue(items[1].isShowable)
        XCTAssertNil(items[2].pr)
        XCTAssertFalse(items[2].isShowable)
        XCTAssertEqual(items[3].agentId, "rvn")
    }

    func testChips() {
        func chips(_ review: String?, _ checks: String?, _ conflicts: Bool) -> [String] {
            InboxPullRequest(repo: "o/a", number: 1, title: "t", review: review, checks: checks, conflicts: conflicts).chips.map { "\($0.text):\($0.tone.rawValue)" }
        }
        XCTAssertEqual(chips("approved", "passing", false), ["Approved:green", "Checks passing:green"])
        XCTAssertEqual(chips("changes_requested", "failing", true), ["Changes requested:red", "Checks failing:red", "Conflicts:red"])
        XCTAssertEqual(chips("review_required", "running", false), ["Review required:grey", "Checks running:amber"])
        XCTAssertEqual(chips(nil, nil, false), [])
        XCTAssertEqual(chips("dismissed", "neutral", true), ["Conflicts:red"])
    }

    func testThePullRequestSectionSitsBetweenMissedCallsAndTheListToDiscuss() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        state.apply(try Fixture.frame("inbox-pr.json"))
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        let page = state.inboxPage(now: now, calendar: utc)
        XCTAssertEqual(page.sections.map(\.kind), [.needsAnswer, .missedCalls, .pullRequests, .toDiscuss])
        XCTAssertEqual(page.sections.map(\.title), ["Needs an answer", "Missed calls", "Pull requests", "To discuss"])
        XCTAssertEqual(page.summary, "1 question · 1 missed call · 2 pull requests · 1 to discuss")
        XCTAssertEqual(page.count, 5)
        XCTAssertEqual(page.tone, .attention)
        guard page.sections.count == 4 else { return XCTFail("expected 4 sections") }
        let prs = page.sections[2].entries
        XCTAssertEqual(prs.map(\.id), ["pr:AIA-devs/crew#41", "pr:acme/website#7"])
        guard prs.count == 2 else { return XCTFail("expected 2 pull requests") }
        XCTAssertTrue(prs[0].hasAgent)
        XCTAssertEqual(prs[0].agentId, "claude-workers")
        XCTAssertEqual(prs[0].agentName, "Кеша")
        XCTAssertEqual(prs[0].age, "since Nov 30")
        XCTAssertEqual(prs[0].pr?.chips.map(\.text), ["Changes requested", "Checks failing", "Conflicts"])
        XCTAssertFalse(prs[1].hasAgent)
        XCTAssertEqual(prs[1].agentId, "")
        XCTAssertEqual(prs[1].agentName, "acme/website")
        XCTAssertEqual(prs[1].age, "since Dec 1")
    }

    func testPullRequestsAreQuietLikeTheListToDiscuss() throws {
        var state = CrewState()
        let all = try items()
        state.apply(.inbox(all.filter { $0.kind == .pr }))
        let prs = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(prs.summary, "2 pull requests")
        XCTAssertEqual(prs.tone, .muted)
        state.apply(.inbox(all.filter { $0.id == "pr:acme/website#7" || $0.kind == .agenda }))
        let one = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(one.summary, "1 pull request · 1 to discuss")
        XCTAssertEqual(one.tone, .muted)
        state.apply(.inbox(all.filter { $0.kind == .pr || $0.kind == .missedCall }))
        XCTAssertEqual(state.inboxPage(now: Date(), calendar: utc).tone, .attention)
    }

    func testTheCacheKeepsAPullRequestWithoutAnAgent() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        state.apply(try Fixture.frame("inbox-pr.json"))
        let cache = CachedCrew(state: state, savedAt: Date(timeIntervalSince1970: 1_800_000_000))
        let restored = try SnapshotStore.decode(try SnapshotStore.encode(cache)).restored()
        XCTAssertEqual(restored.inbox, state.inbox)
        XCTAssertEqual(restored.inbox.filter { $0.kind == .pr && $0.agentId == nil }.map(\.id), ["pr:acme/website#7"])
    }

    func testInboxRefreshFrame() async throws {
        XCTAssertEqual(ClientFrame.inboxRefresh.encoded(), #"{"t":"inbox.refresh"}"#)
        XCTAssertNil(ClientFrame.inboxRefresh.clientId)

        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let offline = await connection.refreshInbox()
        XCTAssertFalse(offline)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let sent = await connection.refreshInbox()
        XCTAssertTrue(sent)
        let transport = try XCTUnwrap(pool.transports.first)
        let seen = await eventually { transport.sentTypes.contains("inbox.refresh") }
        XCTAssertTrue(seen)
        let outbox = await connection.outbox.items
        XCTAssertEqual(outbox, [])
        await connection.stop()
    }
}
