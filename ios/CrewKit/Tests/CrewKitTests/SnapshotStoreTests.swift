import Foundation
import XCTest
@testable import CrewKit

final class SnapshotStoreTests: XCTestCase {
    var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-snapshot-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    func liveState() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-extra.json"))
        state.apply(try Fixture.frame("voices.json"))
        state.connection = .open
        return state
    }

    func testRoundTripKeepsAgentsMessagesAndVoices() throws {
        let state = try liveState()
        let store = SnapshotStore(directory: directory.appendingPathComponent("nested", isDirectory: true))
        try store.save(state, server: "wss://claude-box/ws")
        let restored = try XCTUnwrap(store.load(server: "wss://claude-box/ws"))
        XCTAssertTrue(restored.ready)
        XCTAssertEqual(restored.connection, .connecting)
        XCTAssertEqual(restored.agents, state.agents)
        XCTAssertEqual(restored.voices, state.voices)
        XCTAssertEqual(restored.messages, state.messages)
        XCTAssertEqual(restored.calls, state.calls)
        XCTAssertEqual(restored.agent("rvn")?.subagents.count, 2)
        let reply = try XCTUnwrap(restored.messages(for: "rvn").first { $0.id == 10 })
        XCTAssertEqual(reply.replyTo?.id, 9)
        XCTAssertNil(store.load(server: "wss://elsewhere/ws"))
        XCTAssertNotNil(store.load())
    }

    func testKeepsTheLast200MessagesPerAgent() throws {
        var state = try liveState()
        for id in 1000..<1300 {
            state.upsert(Message(id: id, agentId: "heartbit", role: .agent, kind: .text, body: ["text": .string("n\(id)")], createdAt: "2026-12-01T10:00:00.000Z"))
        }
        let cache = CachedCrew(state: state, savedAt: Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertEqual(cache.messages["heartbit"]?.count, 200)
        XCTAssertEqual(cache.messages["heartbit"]?.first?.id, 1100)
        XCTAssertEqual(cache.messages["heartbit"]?.last?.id, 1299)
        XCTAssertEqual(cache.messages["rvn"]?.count, state.messages(for: "rvn").count)
        let decoded = try SnapshotStore.decode(try SnapshotStore.encode(cache))
        XCTAssertEqual(decoded, cache)
    }

    func testNothingToLoadOrSaveIsSafe() throws {
        let store = SnapshotStore(directory: directory)
        XCTAssertNil(store.load())
        XCTAssertNil(store.lastServer())
        try store.save(CrewState())
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.url.path))
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: store.url)
        XCTAssertNil(store.load())
        XCTAssertNil(store.lastServer())
        try store.save(try liveState())
        XCTAssertNotNil(store.load())
        store.clear()
        XCTAssertNil(store.load())
    }

    func testTheCacheKeepsUsageAndAnOlderCacheHasNone() throws {
        var state = try liveState()
        state.apply(try Fixture.frame("usage.json"))
        XCTAssertEqual(state.usage.count, 2)
        let store = SnapshotStore(directory: directory)
        try store.save(state, server: "wss://claude-box/ws")
        let restored = try XCTUnwrap(store.load(server: "wss://claude-box/ws"))
        XCTAssertEqual(restored.usage, state.usage)
        let older = #"{"version":1,"savedAt":1800000000,"agents":[],"voices":[],"messages":{}}"#
        let old = try SnapshotStore.decode(Data(older.utf8)).restored()
        XCTAssertEqual(old.usage, [])
        XCTAssertTrue(old.ready)
    }

    func testTheCacheKeepsTodosAndAnOlderCacheHasNone() throws {
        var state = try liveState()
        let todos = [
            TodoItem(id: "t2", title: "Call the bank", createdAt: "2026-12-18T09:00:00.000Z", updatedAt: "2026-12-18T09:00:00.000Z"),
            TodoItem(id: "t1", title: "Renew the domain", done: true, createdAt: "2026-12-17T09:00:00.000Z", updatedAt: "2026-12-18T08:00:00.000Z", doneAt: "2026-12-18T08:00:00.000Z"),
        ]
        state.apply(.todos(todos))
        let store = SnapshotStore(directory: directory)
        try store.save(state, server: "wss://claude-box/ws")
        let restored = try XCTUnwrap(store.load(server: "wss://claude-box/ws"))
        XCTAssertEqual(restored.todos, todos)
        XCTAssertEqual(restored.agents, state.agents)
        let older = #"{"version":1,"savedAt":1800000000,"agents":[],"voices":[],"messages":{},"inbox":[]}"#
        let old = try SnapshotStore.decode(Data(older.utf8)).restored()
        XCTAssertEqual(old.todos, [])
        XCTAssertTrue(old.ready)
    }

    func testOtherVersionIsIgnoredButItsServerIsKept() throws {
        var cache = CachedCrew(state: try liveState(), server: "wss://crew.example.ts.net:8443/ws")
        cache.version = 99
        let store = SnapshotStore(directory: directory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try SnapshotStore.encode(cache).write(to: store.url)
        XCTAssertNil(store.load())
        XCTAssertEqual(store.lastServer(), "wss://crew.example.ts.net:8443/ws")
    }

    func testConnectionShowsTheCacheUntilTheServerSnapshot() async throws {
        let cached = CachedCrew(state: try liveState()).restored()
        let snapshot = try Fixture.text("snapshot-empty.json")
        let gate = Gate()
        let pool = TransportPool { transport in
            Task {
                await gate.wait()
                transport.deliver(text: snapshot)
            }
        }
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        await connection.restore(cached)
        var state = await connection.state
        XCTAssertTrue(state.ready)
        XCTAssertEqual(state.messages(for: "rvn").count, cached.messages(for: "rvn").count)
        await connection.start()
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        state = await connection.state
        XCTAssertFalse(state.messages(for: "rvn").isEmpty)
        await gate.open()
        let replaced = await eventually { await connection.state.messages(for: "rvn").isEmpty }
        XCTAssertTrue(replaced)
        await connection.restore(cached)
        let after = await connection.state.messages(for: "rvn")
        XCTAssertTrue(after.isEmpty)
        await connection.stop()
    }
}

actor Gate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            waiters.append(continuation)
        }
    }

    func open() {
        isOpen = true
        let pending = waiters
        waiters = []
        for waiter in pending { waiter.resume() }
    }
}
