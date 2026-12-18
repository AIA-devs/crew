import Foundation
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
}
