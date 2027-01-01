import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import CrewKit

final class LiveTests: XCTestCase {
    func liveURL() throws -> URL {
        guard let raw = ProcessInfo.processInfo.environment["CREW_LIVE_URL"], let url = URL(string: raw) else {
            throw XCTSkip("set CREW_LIVE_URL=ws://127.0.0.1:<port>/ws of a fake-mode Crew server")
        }
        return url
    }

    func testURLSessionTransportRoundTrip() async throws {
        let url = try liveURL()
        let transport = URLSessionWebSocketTransport(url: url, openTimeout: 10)
        try await transport.connect()
        let first = try await transport.receive()
        guard case .text(let text) = first, case .snapshot(let agents, _, _, _, _, _, _, _, _) = ServerFrame.decode(text) else {
            return XCTFail("first frame is not a snapshot")
        }
        XCTAssertFalse(agents.isEmpty)
        transport.close()
    }

    func testConnectionSendsAndGetsAckAndMessage() async throws {
        let url = try liveURL()
        let connection = CrewConnection(url: url)
        await connection.start()
        let ready = await eventually(timeout: 15) { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        let firstAgent = await connection.state.agents.first?.id
        let agentId = try XCTUnwrap(firstAgent)
        await connection.register(DeviceRegistration(deviceId: "live-test", env: "sandbox", bundleId: "dev.aiadevs.crew", appVersion: "test"))
        await connection.setPresence(visible: true, agentId: agentId)
        let text = "live round trip \(ClientID.make())"
        let clientId = await connection.sendText(agentId: agentId, text: text)
        let settled = await eventually(timeout: 15) {
            let state = await connection.state
            return state.messages(for: agentId).contains { $0.clientId == clientId && $0.text == text }
        }
        XCTAssertTrue(settled)
        let gone = await eventually(timeout: 5) { await connection.outbox.item(clientId) == nil }
        XCTAssertTrue(gone)
        let replied = await eventually(timeout: 20) {
            await connection.state.messages(for: agentId).contains { $0.role == .agent && ($0.text ?? "").contains(text) }
        }
        XCTAssertTrue(replied)
        await connection.markRead(agentId: agentId)
        let read = await eventually(timeout: 10) { await connection.state.agent(agentId)?.unread == 0 }
        XCTAssertTrue(read)
        await connection.stop()
    }

    @MainActor
    func testMeetingSurvivesAChatDisconnectAndRedialsTheConfirmedGroup() async throws {
        let socket = try liveURL()
        guard socket.host == "127.0.0.1", let base = FileEndpoint.httpBase(socket: socket) else {
            throw XCTSkip("Use a loopback fake server for call tests")
        }
        let (data, _) = try await URLSession.shared.data(from: base.appending(path: "api/meetings"))
        let directory = try MeetingDirectory(data: data, socket: socket)
        let local = directory.contacts.filter { $0.id.origin == base }
        guard local.count >= 2 else { throw XCTSkip("Configure two fake local birds") }
        let chat = CrewConnection(url: socket)
        let call = MeetingLine(socket: socket, servers: directory.servers)
        await chat.start()
        await call.connection.start()
        let connected = await eventually { await chat.state.isLive }
        XCTAssertTrue(connected)
        let plan = try XCTUnwrap(directory.plan(Array(local.prefix(2))))
        XCTAssertTrue(call.startMeeting(plan))
        let first = await eventually { await call.history.recent.count == 1 }
        XCTAssertTrue(first)
        let group = try XCTUnwrap(call.history.recent.first)
        XCTAssertEqual(group.birds.map(\.id), local.prefix(2).map(\.id))
        await chat.stop()
        call.submit(call.machine.setMuted(true))
        XCTAssertEqual(call.machine.session?.callId, group.room)
        XCTAssertEqual(call.machine.session?.muted, true)
        call.submit(call.machine.hangUp(now: Date()))
        let ended = await eventually { await call.state.calls[group.room]?.status == .ended }
        XCTAssertTrue(ended)
        XCTAssertTrue(call.startMeeting(try XCTUnwrap(directory.plan(group.birds))))
        let again = await eventually { await call.history.recent.count == 2 }
        XCTAssertTrue(again)
        XCTAssertNotEqual(call.machine.session?.callId, group.room)
        XCTAssertEqual(call.history.recent.first?.birds, group.birds)
        call.submit(call.machine.hangUp(now: Date()))
        let idle = await eventually { await call.state.calls.values.allSatisfy { !$0.isLive } }
        XCTAssertTrue(idle)
        await call.connection.stop()
    }
}
