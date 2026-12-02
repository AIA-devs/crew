import Foundation
import XCTest
@testable import CrewKit

final class SuspendTests: XCTestCase {
    let url = URL(string: "ws://test/ws")!

    func fastSettings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    func snapshotPool(sendDelay: TimeInterval = 0) throws -> TransportPool {
        let snapshot = try Fixture.text("snapshot-empty.json")
        return TransportPool(sendDelay: sendDelay) { transport in
            transport.deliver(text: snapshot)
        }
    }

    func presences(_ transport: FakeTransport?) -> [[String: Any]] {
        (transport?.sentTexts ?? []).map(jsonObject).filter { $0["t"] as? String == "presence" }
    }

    func openConnection(_ pool: TransportPool) async -> CrewConnection {
        let connection = CrewConnection(url: url, settings: fastSettings(), factory: { pool.make($0) })
        await connection.register(DeviceRegistration(deviceId: "d1", env: "sandbox", bundleId: "dev.aiadevs.crew"))
        await connection.setPresence(visible: true, agentId: "rvn")
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        _ = await eventually { Set(pool.transports.first?.sentTypes ?? []).isSuperset(of: ["device.register", "presence"]) }
        return connection
    }

    func testSuspendWritesPresenceFalseBeforeClosing() async throws {
        let pool = try snapshotPool()
        let connection = await openConnection(pool)
        let transport = try XCTUnwrap(pool.transports.first)
        XCTAssertFalse(transport.isClosed)
        let written = await connection.suspend(timeout: 2)
        XCTAssertTrue(written)
        XCTAssertTrue(transport.isClosed)
        let last = try XCTUnwrap(transport.sentTexts.last.map(jsonObject))
        XCTAssertEqual(last["t"] as? String, "presence")
        XCTAssertEqual(last["visible"] as? Bool, false)
        XCTAssertTrue(last["agentId"] is NSNull)
        let suspended = await connection.isSuspended
        XCTAssertTrue(suspended)
        let status = await connection.state.connection
        XCTAssertEqual(status, .connecting)
        await connection.stop()
    }

    func testSuspendWaitsForASlowWrite() async throws {
        let pool = try snapshotPool(sendDelay: 0.2)
        let connection = await openConnection(pool)
        let transport = try XCTUnwrap(pool.transports.first)
        let written = await connection.suspend(timeout: 3)
        XCTAssertTrue(written)
        XCTAssertTrue(transport.isClosed)
        XCTAssertEqual(presences(transport).last?["visible"] as? Bool, false)
        XCTAssertEqual(transport.sentTypes.last, "presence")
        await connection.stop()
    }

    func testSuspendClosesAtTheTimeoutWhenTheWriteHangs() async throws {
        let pool = TransportPool(sendDelay: 5) { _ in }
        let connection = CrewConnection(url: url, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        let started = Date()
        let written = await connection.suspend(timeout: 0.2)
        XCTAssertFalse(written)
        XCTAssertLessThan(Date().timeIntervalSince(started), 2)
        XCTAssertTrue(pool.transports.first?.isClosed ?? false)
        let suspended = await connection.isSuspended
        XCTAssertTrue(suspended)
        await connection.stop()
    }

    func testNoReconnectWhileSuspended() async throws {
        let pool = try snapshotPool()
        let connection = await openConnection(pool)
        await connection.suspend(timeout: 2)
        await connection.reconnectNow()
        await connection.forceReconnect()
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(pool.transports.count, 1)
        let status = await connection.state.connection
        XCTAssertNotEqual(status, .open)
        await connection.stop()
    }

    func testResumeReconnectsAndReplaysRegistrationAndPresence() async throws {
        let pool = try snapshotPool()
        let connection = await openConnection(pool)
        await connection.suspend(timeout: 2)
        await connection.setPresence(visible: true, agentId: "rvn")
        await connection.resume()
        let reopened = await eventually { pool.transports.count == 2 && Set(pool.transports.last?.sentTypes ?? []).isSuperset(of: ["device.register", "presence"]) }
        XCTAssertTrue(reopened)
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        let presence = try XCTUnwrap(presences(pool.transports.last).last)
        XCTAssertEqual(presence["visible"] as? Bool, true)
        XCTAssertEqual(presence["agentId"] as? String, "rvn")
        let suspended = await connection.isSuspended
        XCTAssertFalse(suspended)
        await connection.stop()
    }

    func testResumeWithoutPresenceStaysInvisible() async throws {
        let pool = try snapshotPool()
        let connection = await openConnection(pool)
        await connection.suspend(timeout: 2)
        await connection.resume()
        let reopened = await eventually { pool.transports.count == 2 && pool.transports.last?.sentTypes.contains("presence") == true }
        XCTAssertTrue(reopened)
        XCTAssertEqual(presences(pool.transports.last).map { $0["visible"] as? Bool }, [false])
        await connection.stop()
    }

    func testQueuedSendIsResentAfterResume() async throws {
        let pool = try snapshotPool()
        let connection = await openConnection(pool)
        await connection.suspend(timeout: 2)
        let clientId = await connection.sendText(agentId: "rvn", text: "while away")
        XCTAssertEqual(pool.transports.count, 1)
        await connection.resume()
        let resent = await eventually { pool.transports.count == 2 && (pool.transports.last?.sentTexts.contains { $0.contains(clientId) } ?? false) }
        XCTAssertTrue(resent)
        await connection.stop()
    }

    func testResumeDuringTheWriteKeepsTheSocket() async throws {
        let pool = try snapshotPool(sendDelay: 0.3)
        let connection = await openConnection(pool)
        let transport = try XCTUnwrap(pool.transports.first)
        let suspending = Task { await connection.suspend(timeout: 3) }
        try await Task.sleep(nanoseconds: 50_000_000)
        await connection.setPresence(visible: true, agentId: nil)
        await connection.resume()
        _ = await suspending.value
        XCTAssertFalse(transport.isClosed)
        XCTAssertEqual(pool.transports.count, 1)
        let suspended = await connection.isSuspended
        XCTAssertFalse(suspended)
        let settled = await eventually { self.presences(transport).last?["visible"] as? Bool == true }
        XCTAssertTrue(settled)
        let status = await connection.state.connection
        XCTAssertEqual(status, .open)
        await connection.stop()
    }

    func testCancelledSuspendKeepsTheSocket() async throws {
        let pool = try snapshotPool(sendDelay: 0.3)
        let connection = await openConnection(pool)
        let transport = try XCTUnwrap(pool.transports.first)
        let suspending = Task { await connection.suspend(timeout: 3) }
        try await Task.sleep(nanoseconds: 50_000_000)
        suspending.cancel()
        _ = await suspending.value
        XCTAssertFalse(transport.isClosed)
        let suspended = await connection.isSuspended
        XCTAssertFalse(suspended)
        await connection.stop()
    }

    func testSuspendedBeforeStartWaitsForResume() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: url, settings: fastSettings(), factory: { pool.make($0) })
        let written = await connection.suspend(timeout: 1)
        XCTAssertFalse(written)
        await connection.start()
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(pool.transports.count, 0)
        await connection.resume()
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        XCTAssertEqual(pool.transports.count, 1)
        await connection.stop()
    }

    func testBackgroundActionPolicy() {
        XCTAssertEqual(SocketLifecycle.backgroundAction(callActive: false, ringing: false, handlingNotification: false), .closeAfterPresence)
        XCTAssertEqual(SocketLifecycle.backgroundAction(callActive: true, ringing: false, handlingNotification: false), .keepSocket)
        XCTAssertEqual(SocketLifecycle.backgroundAction(callActive: false, ringing: true, handlingNotification: false), .keepSocket)
        XCTAssertEqual(SocketLifecycle.backgroundAction(callActive: false, ringing: false, handlingNotification: true), .keepSocket)
    }

    func testLifecycleParksOnceInTheBackground() {
        var lifecycle = SocketLifecycle()
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.phaseChanged(active: false, background: false)
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.phaseChanged(active: false, background: true)
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.phaseChanged(active: false, background: false)
        lifecycle.phaseChanged(active: true, background: false)
        XCTAssertFalse(lifecycle.parked)
        lifecycle.phaseChanged(active: false, background: true)
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
    }

    func testLifecycleKeepsTheSocketForACallUntilItEnds() {
        var lifecycle = SocketLifecycle()
        lifecycle.phaseChanged(active: false, background: true)
        XCTAssertFalse(lifecycle.shouldPark(callActive: true, ringing: false))
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: true))
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
    }

    func testLifecycleWaitsForNotificationWork() {
        var lifecycle = SocketLifecycle()
        lifecycle.phaseChanged(active: false, background: true)
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.notificationBegan()
        XCTAssertFalse(lifecycle.parked)
        lifecycle.notificationBegan()
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.notificationEnded(inBackground: true)
        XCTAssertFalse(lifecycle.shouldPark(callActive: false, ringing: false))
        lifecycle.notificationEnded(inBackground: true)
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
    }

    func testLifecycleBackgroundLaunchForANotification() {
        var lifecycle = SocketLifecycle()
        lifecycle.notificationBegan()
        lifecycle.notificationEnded(inBackground: true)
        XCTAssertTrue(lifecycle.shouldPark(callActive: false, ringing: false))
        var foreground = SocketLifecycle()
        foreground.notificationBegan()
        foreground.notificationEnded(inBackground: false)
        XCTAssertFalse(foreground.shouldPark(callActive: false, ringing: false))
    }
}
