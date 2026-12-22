import Foundation
import XCTest
@testable import CrewKit

final class CatchUpTests: XCTestCase {
    private let first = "2026-12-22T10:00:00.000Z"
    private let second = "2026-12-22T10:05:00.000Z"

    private func message(_ id: Int, _ text: String, updated: String? = nil) -> Message {
        Message(id: id, agentId: "alpha", role: .agent, kind: .text, body: ["text": .string(text)], createdAt: first, updatedAt: updated)
    }

    private func text(_ message: Message) -> String {
        String(decoding: (try? JSONEncoder().encode(message)) ?? Data(), as: UTF8.self)
    }

    private func frame(_ type: String, at: String?, _ messages: [Message], history: [Message]? = nil, todos: String = "[]", sleep: String = "null") -> String {
        let stamp = at.map { #","at":"\#($0)""# } ?? ""
        let sum = history.map { (list: [Message]) -> String in
            let sum = HistorySum(list)
            return #","sums":{"alpha":{"count":\#(sum.count),"sum":"\#(sum.sum)"}}"#
        } ?? ""
        return #"{"t":"\#(type)"\#(stamp)\#(sum),"agents":[{"id":"alpha","name":"Alpha","status":"idle"}],"messages":{"alpha":[\#(messages.map(text).joined(separator: ","))]},"todos":\#(todos),"sleep":\#(sleep)}"#
    }

    private func settings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    private func connection(_ clock: Clock, _ urls: URLLog, _ pool: TransportPool) -> CrewConnection {
        CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings(), now: { clock.now }, factory: { urls.add($0); return pool.make($0) })
    }

    func testTheSumIsTheOneTheServerMakes() {
        XCTAssertEqual(HistorySum([Message]()), HistorySum(count: 0, sum: "811c9dc5"))
        XCTAssertEqual(HistorySum([message(1, "a"), message(2, "b", updated: second)]), HistorySum(count: 2, sum: "6117b9a5"))
    }

    func testAReconnectAsksForWhatChangedAndMergesIt() async throws {
        let clock = Clock()
        let urls = URLLog()
        let pool = TransportPool { _ in }
        let connection = connection(clock, urls, pool)
        await connection.start()
        _ = await eventually { pool.transports.count == 1 }
        pool.transports[0].deliver(text: frame("snapshot", at: first, [message(1, "one"), message(2, "two")]))
        pool.transports[0].deliver(text: #"{"t":"ping","at":"\#(second)"}"#)
        _ = await eventually { await connection.state.syncedAt == self.second }
        pool.transports[0].close()
        let again = await eventually { urls.all.count == 2 }
        XCTAssertTrue(again)
        XCTAssertEqual(urls.all.map(\.absoluteString), ["ws://test/ws", "ws://test/ws?since=2026-12-22T10:05:00.000Z"])

        let open = await eventually { await connection.state.link == .updating }
        XCTAssertTrue(open)
        let news = [message(2, "two, edited", updated: second), message(3, "three")]
        pool.transports[1].deliver(text: frame("resume", at: second, news, history: [message(1, "one")] + news, todos: #"[{"id":"t1","title":"Tea"}]"#))
        let live = await eventually { await connection.state.link == .live }
        XCTAssertTrue(live)
        let state = await connection.state
        XCTAssertEqual(state.messages(for: "alpha").map(\.text), ["one", "two, edited", "three"])
        XCTAssertEqual(state.todos.map(\.title), ["Tea"])
        XCTAssertFalse(pool.transports[1].sentTypes.contains("snapshot.get"))
        await connection.stop()
    }

    func testAHistoryThatDoesNotMatchIsTakenWhole() async throws {
        let clock = Clock()
        let urls = URLLog()
        let pool = TransportPool { _ in }
        let connection = connection(clock, urls, pool)
        await connection.start()
        _ = await eventually { pool.transports.count == 1 }
        pool.transports[0].deliver(text: frame("snapshot", at: first, [message(1, "one"), message(2, "two")]))
        _ = await eventually { await connection.state.isLive }
        pool.transports[0].close()
        _ = await eventually { pool.transports.count == 2 }
        pool.transports[1].deliver(text: frame("resume", at: second, [message(3, "three")], history: [message(1, "one"), message(2, "changed", updated: second), message(3, "three")]))
        let asked = await eventually { pool.transports[1].sentTypes.contains("snapshot.get") }
        XCTAssertTrue(asked)
        let partial = await connection.state
        XCTAssertEqual(partial.messages(for: "alpha").map(\.id), [1, 2, 3])
        XCTAssertEqual(partial.link, .updating)
        XCTAssertNil(partial.syncedAt)
        pool.transports[1].deliver(text: frame("snapshot", at: second, [message(1, "one"), message(2, "changed", updated: second), message(3, "three")]))
        let live = await eventually { await connection.state.isLive }
        XCTAssertTrue(live)
        let whole = await connection.state
        XCTAssertEqual(whole.messages(for: "alpha").map(\.text), ["one", "changed", "three"])
        XCTAssertEqual(whole.syncedAt, second)
        await connection.stop()
    }

    func testAnOlderServerIsAskedPlainly() async throws {
        let clock = Clock()
        let urls = URLLog()
        let old = frame("snapshot", at: nil, [message(1, "one")])
        let pool = TransportPool { $0.deliver(text: old) }
        let connection = connection(clock, urls, pool)
        await connection.start()
        _ = await eventually { await connection.state.isLive }
        pool.transports[0].deliver(text: #"{"t":"ping"}"#)
        pool.transports[0].close()
        _ = await eventually { urls.all.count == 2 }
        XCTAssertEqual(Set(urls.all.map(\.absoluteString)), ["ws://test/ws"])
        await connection.stop()
    }

    func testASlowFirstLoadIsWaitedForAndSaysAlive() async throws {
        let clock = Clock()
        let pool = TransportPool { _ in }
        let connection = connection(clock, URLLog(), pool)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        for round in 1...10 {
            clock.advance(16)
            let said = await eventually { pool.transports[0].sentTypes.filter { $0 == "alive" }.count == round }
            XCTAssertTrue(said, "round \(round)")
        }
        let waiting = await connection.state
        XCTAssertEqual(waiting.link, .updating)
        XCTAssertEqual(pool.transports.count, 1)
        pool.transports[0].deliver(text: frame("snapshot", at: first, []))
        let live = await eventually { await connection.state.isLive }
        XCTAssertTrue(live)
        clock.advance(61)
        let dropped = await eventually { pool.transports.count == 2 }
        XCTAssertTrue(dropped)
        await connection.stop()
    }

    func testALinkThatGoesQuietIsNotCalledLive() async throws {
        let clock = Clock()
        let snapshot = frame("snapshot", at: first, [])
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = connection(clock, URLLog(), pool)
        await connection.start()
        _ = await eventually { await connection.state.isLive }
        clock.advance(36)
        let quiet = await eventually { await connection.state.link == .updating }
        XCTAssertTrue(quiet)
        pool.transports[0].deliver(text: #"{"t":"ping"}"#)
        let back = await eventually { await connection.state.isLive }
        XCTAssertTrue(back)
        XCTAssertEqual(pool.transports.count, 1)
        await connection.stop()
    }

    func testATodoWaitsInSightUntilTheListHasIt() async throws {
        let clock = Clock()
        let pool = TransportPool { _ in }
        let connection = connection(clock, URLLog(), pool)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let added = await connection.addTodo(title: "Buy  tea")
        XCTAssertTrue(added)
        clock.advance(50)
        try await Task.sleep(nanoseconds: 100_000_000)
        var shown = await connection.snapshot
        var rows = shown.state.inboxPage(now: clock.now, calendar: .current, outbox: shown.outbox).todo.rows
        XCTAssertEqual(rows.map(\.title), ["Buy tea"])
        XCTAssertEqual(rows.map { $0.tick(live: false) }, [.pending])

        pool.transports[0].close()
        _ = await eventually { pool.transports.count == 2 }
        _ = await eventually { await connection.state.connection == .open }
        XCTAssertFalse(pool.transports[1].sentTypes.contains("todo.add"))
        pool.transports[1].deliver(text: frame("snapshot", at: first, [], todos: #"[{"id":"t1","title":"Buy tea","createdAt":"2020-01-01T00:00:00.000Z"}]"#))
        let resent = await eventually { pool.transports[1].sentTypes.contains("todo.add") }
        XCTAssertTrue(resent)
        let ids = try pool.transports.map { try XCTUnwrap($0.sentTexts.map(jsonObject).first { $0["t"] as? String == "todo.add" }?["clientId"] as? String) }
        XCTAssertEqual(Set(ids).count, 1)
        pool.transports[1].deliver(text: #"{"t":"ack","clientId":"\#(ids[0])"}"#)
        let acked = await eventually { await connection.outbox.items.first?.tick == .sent }
        XCTAssertTrue(acked)
        pool.transports[1].deliver(text: #"{"t":"todos","items":[{"id":"t1","title":"Buy tea"},{"id":"t2","title":"Buy tea"}]}"#)
        let settled = await eventually { await connection.outbox.items.isEmpty }
        XCTAssertTrue(settled)
        shown = await connection.snapshot
        rows = shown.state.inboxPage(now: clock.now, calendar: .current, outbox: shown.outbox).todo.rows
        XCTAssertEqual(rows.map(\.id), ["t1", "t2"])
        await connection.stop()
    }

    func testATodoTheServerAlreadyHasIsNotSentTwice() async throws {
        let clock = Clock()
        let pool = TransportPool { _ in }
        let connection = connection(clock, URLLog(), pool)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        await connection.addTodo(title: "Buy tea")
        await connection.addTodo(title: "Buy tea")
        pool.transports[0].close()
        _ = await eventually { pool.transports.count == 2 }
        pool.transports[1].deliver(text: frame("snapshot", at: nil, [], todos: #"[{"id":"t1","title":"Buy tea","createdAt":"\#(CrewDate.format(clock.now))"}]"#))
        let resent = await eventually { pool.transports[1].sentTypes.contains("todo.add") }
        XCTAssertTrue(resent)
        let left = await connection.outbox.items.count
        XCTAssertEqual(left, 1)
        XCTAssertEqual(pool.transports[1].sentTypes.filter { $0 == "todo.add" }.count, 1)
        await connection.stop()
    }

    func testOwnMessagesPinsAndSleepAreHeldWhileDataIsBehind() async throws {
        let clock = Clock()
        let pool = TransportPool { _ in }
        let connection = connection(clock, URLLog(), pool)
        var cached = CrewState()
        cached.apply(try XCTUnwrap(ServerFrame.decode(frame("snapshot", at: first, []))))
        await connection.restore(cached)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "alpha", text: "hello")
        await connection.setPinned(agentId: "alpha", pinned: true)
        await connection.setSleep(true)
        clock.advance(100)
        try await Task.sleep(nanoseconds: 100_000_000)
        var shown = await connection.snapshot
        XCTAssertEqual(shown.outbox.map(\.tick), [.pending])
        XCTAssertEqual(shown.state.agents.map(\.isPinned), [true])
        XCTAssertTrue(shown.state.isAsleep)

        pool.transports[0].deliver(text: frame("snapshot", at: second, []))
        _ = await eventually { await connection.state.isLive }
        clock.advance(5)
        try await Task.sleep(nanoseconds: 100_000_000)
        shown = await connection.snapshot
        XCTAssertEqual(shown.state.agents.map(\.isPinned), [true])
        XCTAssertEqual(shown.outbox.map(\.tick), [.pending])
        pool.transports[0].deliver(text: #"{"t":"sleep","sleep":{"since":"\#(second)","by":null}}"#)
        clock.advance(2)
        let reverted = await eventually { await connection.snapshot.state.agents.map(\.isPinned) == [false] }
        XCTAssertTrue(reverted)
        shown = await connection.snapshot
        XCTAssertTrue(shown.state.isAsleep)
        pool.transports[0].deliver(text: #"{"t":"ping"}"#)
        clock.advance(30)
        pool.transports[0].deliver(text: #"{"t":"ping"}"#)
        clock.advance(10)
        let failed = await eventually { await connection.outbox.item(clientId)?.tick == .notDelivered }
        XCTAssertTrue(failed)
        await connection.stop()
    }

    func testTheLastKnownTimeAndWaitingTodosSurviveARelaunch() throws {
        var state = CrewState()
        state.apply(try XCTUnwrap(ServerFrame.decode(frame("snapshot", at: first, [message(1, "one", updated: second)]))))
        state.syncedAt = second
        let restored = try SnapshotStore.decode(SnapshotStore.encode(CachedCrew(state: state))).restored()
        XCTAssertEqual(restored.syncedAt, second)
        XCTAssertEqual(restored.messages(for: "alpha").first?.updatedAt, second)

        var outbox = Outbox()
        let made = Date(timeIntervalSince1970: 1_800_000_000)
        let item = outbox.addTodo(title: "Buy tea", now: made)
        let drafts = SavedDrafts(servers: ["s": ServerDrafts(pending: outbox.items.compactMap(PendingSend.init))])
        let back = try DraftStore.decode(DraftStore.encode(drafts)).drafts(for: "s").pending
        var next = Outbox()
        next.restore(back)
        XCTAssertEqual(next.items.map(\.clientId), [item.clientId])
        XCTAssertEqual(next.items.map(\.frame), [item.frame])
        XCTAssertEqual(next.items.first?.sentAt, made)
        next.settleTodos([TodoItem(id: "t4", title: "Buy tea", createdAt: CrewDate.format(made))])
        XCTAssertTrue(next.items.isEmpty)
    }
}

final class URLLog: @unchecked Sendable {
    private let lock = NSLock()
    private var urls: [URL] = []

    var all: [URL] { lock.withLock { urls } }

    func add(_ url: URL) {
        lock.withLock { urls.append(url) }
    }
}
