import Foundation
import XCTest
@testable import CrewKit

final class LiveReplyTests: XCTestCase {
    func testReplyRoundTripThroughTheServer() async throws {
        guard let raw = ProcessInfo.processInfo.environment["CREW_LIVE_URL"], let url = URL(string: raw) else {
            throw XCTSkip("set CREW_LIVE_URL=ws://127.0.0.1:<port>/ws of a fake-mode Crew server")
        }
        let connection = CrewConnection(url: url)
        await connection.start()
        let ready = await eventually(timeout: 15) { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        let firstAgent = await connection.state.agents.first?.id
        let agentId = try XCTUnwrap(firstAgent)
        let question = "reply target \(ClientID.make())"
        _ = await connection.sendText(agentId: agentId, text: question)
        let answered = await eventually(timeout: 20) {
            await connection.state.messages(for: agentId).contains { $0.role == .agent && $0.kind == .text && ($0.text ?? "").contains(question) }
        }
        XCTAssertTrue(answered)
        let messages = await connection.state.messages(for: agentId)
        let target = try XCTUnwrap(messages.last { $0.role == .agent && $0.kind == .text && ($0.text ?? "").contains(question) })
        let expected = try XCTUnwrap(ReplyRef.of(target))
        let clientId = await connection.sendText(agentId: agentId, text: "**да**, так и делай", replyTo: target.id)
        let pendingQuote = await connection.outbox.item(clientId)?.replyTo
        XCTAssertEqual(pendingQuote, expected)
        let stored = await eventually(timeout: 15) {
            await connection.state.messages(for: agentId).contains { $0.clientId == clientId && $0.replyTo == expected }
        }
        XCTAssertTrue(stored)
        let settled = await eventually(timeout: 5) { await connection.outbox.item(clientId) == nil }
        XCTAssertTrue(settled)
        await connection.stop()
    }
}
