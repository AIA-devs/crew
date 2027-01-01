import Foundation
import XCTest
@testable import CrewKit

final class ConnectionTests: XCTestCase {
    func fastSettings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    func snapshotPool(failures: Int = 0) throws -> TransportPool {
        let snapshot = try Fixture.text("snapshot-empty.json")
        return TransportPool(failures: failures) { transport in
            transport.deliver(text: snapshot)
        }
    }

    func testConnectsAppliesSnapshotAndAnswersPing() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        let transport = try XCTUnwrap(pool.transports.first)
        transport.deliver(text: try Fixture.text("ping.json"))
        let ponged = await eventually { transport.sentTypes.contains("pong") }
        XCTAssertTrue(ponged)
        await connection.stop()
    }

    func testSendAckSettleThroughTheConnection() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "rvn", text: "hello")
        let transport = try XCTUnwrap(pool.transports.first)
        let sent = await eventually { transport.sentTexts.contains { jsonObject($0)["clientId"] as? String == clientId } }
        XCTAssertTrue(sent)
        let status = await connection.outbox.item(clientId)?.status
        XCTAssertEqual(status, .sent)
        transport.deliver(text: #"{"t":"ack","clientId":"\#(clientId)"}"#)
        let acked = await eventually { await connection.outbox.item(clientId)?.status == .delivered }
        XCTAssertTrue(acked)
        transport.deliver(text: #"{"t":"message","message":{"id":50,"agentId":"rvn","role":"andrei","kind":"text","body":{"text":"hello","via":"text","clientId":"\#(clientId)"},"createdAt":"2026-12-01T10:00:00.000Z"}}"#)
        let settled = await eventually { await connection.outbox.item(clientId) == nil }
        XCTAssertTrue(settled)
        let messages = await connection.state.messages(for: "rvn")
        XCTAssertEqual(messages.map(\.id), [50])
        await connection.stop()
    }

    func testQueuedWhileOfflineAndResentAfterReconnect() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let clientId = await connection.sendText(agentId: "rvn", text: "before connect")
        let queued = await connection.outbox.item(clientId)?.status
        XCTAssertEqual(queued, .queued)
        await connection.start()
        let first = await eventually { pool.transports.first?.sentTexts.contains { $0.contains(clientId) } ?? false }
        XCTAssertTrue(first)
        pool.transports.first?.close()
        let reconnected = await eventually { pool.transports.count >= 2 && (pool.transports.last?.sentTexts.contains { $0.contains(clientId) } ?? false) }
        XCTAssertTrue(reconnected)
        await connection.stop()
    }

    func testReconnectsAfterFailedConnects() async throws {
        let pool = try snapshotPool(failures: 3)
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        XCTAssertEqual(pool.transports.count, 4)
        await connection.stop()
        let stopped = await connection.state.connection
        XCTAssertEqual(stopped, .offline)
    }

    func testSilenceForcesReconnect() async throws {
        let clock = Clock()
        let pool = try snapshotPool()
        var settings = fastSettings()
        settings.silenceLimit = 60
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, now: { clock.now }, factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        XCTAssertEqual(pool.transports.count, 1)
        clock.advance(61)
        let reconnected = await eventually { pool.transports.count >= 2 && pool.transports[0].isClosed }
        XCTAssertTrue(reconnected)
        await connection.stop()
    }

    func testNotDeliveredAfterAckTimeout() async throws {
        let clock = Clock()
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), now: { clock.now }, factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.isLive }
        let clientId = await connection.sendText(agentId: "rvn", text: "lost")
        clock.advance(30)
        pool.transports.last?.deliver(text: #"{"t":"ping"}"#)
        clock.advance(16)
        let failed = await eventually { await connection.outbox.item(clientId)?.status == .notDelivered }
        XCTAssertTrue(failed)
        await connection.stop()
    }

    func testPresenceAndRegistrationAreReplayedOnReconnect() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.register(DeviceRegistration(deviceId: "d1", env: "sandbox", bundleId: "dev.aiadevs.crew"))
        await connection.setPresence(visible: true, agentId: "rvn")
        await connection.start()
        let first = await eventually { Set(pool.transports.first?.sentTypes ?? []).isSuperset(of: ["device.register", "presence"]) }
        XCTAssertTrue(first)
        pool.transports.first?.close()
        let second = await eventually { pool.transports.count >= 2 && Set(pool.transports.last?.sentTypes ?? []).isSuperset(of: ["device.register", "presence"]) }
        XCTAssertTrue(second)
        await connection.stop()
    }

    func testAudioHeaderPairsWithNextBinaryFrame() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let collector = Task { () -> (CallAudioHeader, Data)? in
            for await event in connection.events {
                if case .audio(let header, let data) = event { return (header, data) }
            }
            return nil
        }
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let transport = try XCTUnwrap(pool.transports.first)
        transport.deliver(.data(Data([9])))
        transport.deliver(text: #"{"t":"call.audio","callId":"c1","seq":1,"mime":"audio/wav"}"#)
        transport.deliver(.data(Data([1, 2, 3])))
        let result = await collector.value
        XCTAssertEqual(result?.0, CallAudioHeader(callId: "c1", seq: 1, mime: "audio/wav"))
        XCTAssertEqual(result?.1, Data([1, 2, 3]))
        await connection.stop()
    }

    func testACallTransferNeverReplaysTheOldServersVoiceOrAnswersToAnotherServer() async throws {
        let home = URL(string: "ws://test/ws")!
        let remote = URL(string: "ws://mac/ws")!
        let pool = try snapshotPool()
        let connection = CrewConnection(url: home, settings: fastSettings(), factory: { pool.make($0) })
        let voice = await connection.sendVoice(agentId: "rvn", mime: "audio/mp4", data: Data([1]))
        let answer = await connection.answer(agentId: "rvn", questionId: "q", value: "private")
        await connection.setURL(remote, pending: [], forCall: true)
        await connection.start()
        let opened = await eventually { await connection.state.isLive }
        XCTAssertTrue(opened)
        let other = try XCTUnwrap(pool.transports.first)
        XCTAssertFalse(other.sentTypes.contains("voice.message"))
        XCTAssertFalse(other.sentTypes.contains("answer"))
        let parked = await connection.outbox.items
        XCTAssertTrue(parked.isEmpty)
        await connection.setURL(home, pending: [], forCall: true)
        let restored = await eventually {
            guard let socket = pool.transports.last, socket !== other else { return false }
            return [voice, answer].allSatisfy { id in
                socket.sentTexts.contains { jsonObject($0)["clientId"] as? String == id }
            }
        }
        XCTAssertTrue(restored)
        await connection.stop()
    }

    func testChangingTheServerIsSaidBetweenTheOldSocketAndTheNewOne() async throws {
        let pool = try snapshotPool()
        let home = URL(string: "ws://test/ws")!
        let mac = URL(string: "ws://mac/ws")!
        let connection = CrewConnection(url: home, settings: fastSettings(), factory: { pool.make($0) })
        let collector = Task { () -> [String] in
            var seen: [String] = []
            for await event in connection.events {
                switch event {
                case .changed(let snapshot):
                    if seen.last != snapshot.state.connection.rawValue { seen.append(snapshot.state.connection.rawValue) }
                case .frame(.snapshot):
                    seen.append("snapshot")
                case .server(let url):
                    seen.append(url.absoluteString)
                default:
                    break
                }
                if seen.filter({ $0 == "snapshot" }).count == 2 { break }
            }
            return seen
        }
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        await connection.setURL(home)
        await connection.setURL(mac)
        let seen = await collector.value
        XCTAssertEqual(seen.filter { $0.hasPrefix("ws://") }, [mac.absoluteString])
        let at = try XCTUnwrap(seen.firstIndex(of: mac.absoluteString))
        XCTAssertEqual(seen[..<at].filter { $0 == "snapshot" }.count, 1)
        XCTAssertEqual(seen[..<at].last, "offline")
        XCTAssertEqual(seen[(at + 1)...].filter { $0 == "snapshot" }.count, 1)
        XCTAssertEqual(seen.last, "snapshot")
        XCTAssertEqual(pool.transports.count, 2)
        await connection.stop()
    }

    func testReplayingTheCapturedSessionThroughTheConnection() async throws {
        let lines = try Fixture.session()
        let pool = TransportPool { transport in
            for line in lines {
                if let count = (jsonObject(line)["binary"] as? Int) {
                    transport.deliver(.data(Data(count: count)))
                } else {
                    transport.deliver(text: line)
                }
            }
        }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        let done = await eventually { await connection.state.messages(for: "rvn").count == 8 }
        XCTAssertTrue(done)
        let ponged = await eventually { pool.transports.first?.sentTypes.contains("pong") ?? false }
        XCTAssertTrue(ponged)
        await connection.stop()
    }
}
