import Foundation
import XCTest
@testable import CrewKit

final class PushTests: XCTestCase {
    func fastSettings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    func snapshotPool() throws -> TransportPool {
        let snapshot = try Fixture.text("snapshot-empty.json")
        return TransportPool { transport in
            transport.deliver(text: snapshot)
        }
    }

    func registrations(_ transport: FakeTransport?) -> [[String: Any]] {
        (transport?.sentTexts ?? []).map(jsonObject).filter { $0["t"] as? String == "device.register" }
    }

    func testTokenIsLowerCaseHex() {
        XCTAssertEqual(PushToken.hex(Data([0x00, 0x0f, 0xab, 0xff, 0x10])), "000fabff10")
        XCTAssertEqual(PushToken.hex(Data()), "")
    }

    func testQuestionAlertPayload() {
        let userInfo: [AnyHashable: Any] = jsonObject(#"{"aps":{"alert":{"title":"RVN","body":"Merge it?"},"badge":2,"sound":"default","thread-id":"rvn","category":"QUESTION"},"agentId":"rvn","messageId":41,"questionId":"q7"}"#)
        let payload = PushPayload(userInfo: userInfo)
        XCTAssertEqual(payload, PushPayload(agentId: "rvn", questionId: "q7"))
    }

    func testMissedCallPayloadAndThreadFallback() {
        let missed = PushPayload(userInfo: jsonObject(#"{"aps":{"alert":{"title":"RVN","body":"Missed call."},"thread-id":"rvn"},"agentId":"rvn","messageId":12,"callId":"c12"}"#))
        XCTAssertEqual(missed, PushPayload(agentId: "rvn", callId: "c12"))
        let threadOnly = PushPayload(userInfo: jsonObject(#"{"aps":{"alert":"hi","thread-id":"neo"}}"#))
        XCTAssertEqual(threadOnly.agentId, "neo")
        let badge = PushPayload(userInfo: jsonObject(#"{"aps":{"badge":3}}"#))
        XCTAssertEqual(badge, PushPayload())
        let swift: [AnyHashable: Any] = ["agentId": "rvn", "questionId": "q1", "aps": ["category": "QUESTION"] as [String: Any]]
        XCTAssertEqual(PushPayload(userInfo: swift), PushPayload(agentId: "rvn", questionId: "q1"))
    }

    func testActionsBecomeIntents() {
        let card = PushPayload(agentId: "rvn", questionId: "q7")
        XCTAssertEqual(card.intent(action: PushActionID.yes), .answer(agentId: "rvn", questionId: "q7", value: "yes"))
        XCTAssertEqual(card.intent(action: PushActionID.answer, text: "  later, after the release \n"), .answer(agentId: "rvn", questionId: "q7", value: "later, after the release"))
        XCTAssertEqual(card.intent(action: PushActionID.answer, text: "   "), .ignore)
        XCTAssertEqual(card.intent(action: PushActionID.answer), .ignore)
        XCTAssertEqual(card.intent(action: "com.apple.UNNotificationDefaultActionIdentifier"), .openChat(agentId: "rvn"))

        let message = PushPayload(agentId: "rvn")
        XCTAssertEqual(message.intent(action: PushActionID.reply, text: "on it"), .send(agentId: "rvn", text: "on it"))
        XCTAssertEqual(message.intent(action: PushActionID.reply, text: ""), .ignore)
        XCTAssertEqual(message.intent(action: PushActionID.yes), .ignore)
        XCTAssertEqual(PushPayload(agentId: "rvn", callId: "c3").intent(action: "com.apple.UNNotificationDefaultActionIdentifier"), .openChat(agentId: "rvn"))
        XCTAssertEqual(PushPayload().intent(action: PushActionID.reply, text: "hi"), .ignore)
        XCTAssertEqual(PushPayload().intent(action: "com.apple.UNNotificationDefaultActionIdentifier"), .ignore)
    }

    func testBannerIsHiddenOnlyInTheOpenChatOfTheActiveApp() {
        let payload = PushPayload(agentId: "rvn")
        XCTAssertFalse(payload.showsBanner(appActive: true, openAgentId: "rvn"))
        XCTAssertTrue(payload.showsBanner(appActive: true, openAgentId: "neo"))
        XCTAssertTrue(payload.showsBanner(appActive: true, openAgentId: nil))
        XCTAssertTrue(payload.showsBanner(appActive: false, openAgentId: "rvn"))
        XCTAssertTrue(PushPayload().showsBanner(appActive: true, openAgentId: "rvn"))
    }

    func testDiagFrame() {
        let frame = jsonObject(ClientFrame.diag(agentId: nil, event: "apns-register-failed", detail: "no entitlement").encoded())
        XCTAssertEqual(frame["t"] as? String, "diag")
        XCTAssertTrue(frame["agentId"] is NSNull)
        XCTAssertEqual(frame["event"] as? String, "apns-register-failed")
        XCTAssertEqual(frame["detail"] as? String, "no entitlement")
    }

    func testTokenUpdateRegistersNowAndOnEveryReconnect() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.register(DeviceRegistration(deviceId: "d1", env: "sandbox", bundleId: "dev.aiadevs.crew", appVersion: "0.1.0"))
        await connection.start()
        let first = await eventually { self.registrations(pool.transports.first).count == 1 }
        XCTAssertTrue(first)
        XCTAssertNil(registrations(pool.transports.first).first?["apnsToken"])

        await connection.setAPNsToken("ABCDEF0123456789")
        let updated = await eventually { self.registrations(pool.transports.first).count == 2 }
        XCTAssertTrue(updated)
        let frame = try XCTUnwrap(registrations(pool.transports.first).last)
        XCTAssertEqual(frame["apnsToken"] as? String, "abcdef0123456789")
        XCTAssertEqual(frame["deviceId"] as? String, "d1")
        XCTAssertEqual(frame["appVersion"] as? String, "0.1.0")

        await connection.setAPNsToken("abcdef0123456789")
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(registrations(pool.transports.first).count, 2)

        pool.transports.first?.close()
        let replayed = await eventually { pool.transports.count >= 2 && self.registrations(pool.transports.last).count == 1 }
        XCTAssertTrue(replayed)
        XCTAssertEqual(registrations(pool.transports.last).first?["apnsToken"] as? String, "abcdef0123456789")
        await connection.stop()
    }

    func testTokenBeforeRegistrationIsSentWithIt() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.setAPNsToken("00ff")
        await connection.register(DeviceRegistration(deviceId: "d1", env: "production", bundleId: "dev.aiadevs.crew"))
        await connection.start()
        let sent = await eventually { self.registrations(pool.transports.first).count == 1 }
        XCTAssertTrue(sent)
        XCTAssertEqual(registrations(pool.transports.first).first?["apnsToken"] as? String, "00ff")
        XCTAssertEqual(registrations(pool.transports.first).first?["env"] as? String, "production")
        await connection.stop()
    }

    func testWaitForAckReturnsWhenTheServerAcks() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.answer(agentId: "rvn", questionId: "q7", value: "yes")
        let waiter = Task { await connection.waitForAck(clientId: clientId, timeout: 5) }
        let transport = try XCTUnwrap(pool.transports.first)
        _ = await eventually { transport.sentTexts.contains { $0.contains(clientId) } }
        let started = Date()
        transport.deliver(text: #"{"t":"ack","clientId":"\#(clientId)"}"#)
        let result = await waiter.value
        XCTAssertEqual(result, .delivered)
        XCTAssertLessThan(Date().timeIntervalSince(started), 2)
        let again = await connection.waitForAck(clientId: clientId, timeout: 5)
        XCTAssertEqual(again, .delivered)
        await connection.stop()
    }

    func testWaitForAckReportsAnError() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "ghost", text: "hello")
        let waiter = Task { await connection.waitForAck(clientId: clientId, timeout: 5) }
        let transport = try XCTUnwrap(pool.transports.first)
        _ = await eventually { transport.sentTexts.contains { $0.contains(clientId) } }
        transport.deliver(text: #"{"t":"ack","clientId":"\#(clientId)","error":"Unknown agent."}"#)
        let result = await waiter.value
        XCTAssertEqual(result, .rejected("Unknown agent."))
        await connection.stop()
    }

    func testWaitForAckTimesOut() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "rvn", text: "into the void")
        let started = Date()
        let result = await connection.waitForAck(clientId: clientId, timeout: 0.3)
        XCTAssertEqual(result, .timedOut)
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(started), 0.25)
        let status = await connection.outbox.item(clientId)?.status
        XCTAssertEqual(status, .sent)
        await connection.stop()
    }

    func testWaitForAckEndsWhenTheMessageSettlesTheItem() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "rvn", text: "hello")
        let waiter = Task { await connection.waitForAck(clientId: clientId, timeout: 5) }
        let transport = try XCTUnwrap(pool.transports.first)
        _ = await eventually { transport.sentTexts.contains { $0.contains(clientId) } }
        transport.deliver(text: #"{"t":"message","message":{"id":50,"agentId":"rvn","role":"andrei","kind":"text","body":{"text":"hello","via":"text","clientId":"\#(clientId)"},"createdAt":"2026-12-01T10:00:00.000Z"}}"#)
        let result = await waiter.value
        XCTAssertEqual(result, .delivered)
        await connection.stop()
    }

    func testFrameQueuedBeforeTheConnectionStartsIsAckedAfterConnect() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let clientId = await connection.answer(agentId: "rvn", questionId: "q7", value: "later")
        let waiter = Task { await connection.waitForAck(clientId: clientId, timeout: 5) }
        await connection.start()
        let sent = await eventually { pool.transports.first?.sentTexts.contains { $0.contains(clientId) } ?? false }
        XCTAssertTrue(sent)
        pool.transports.first?.deliver(text: #"{"t":"ack","clientId":"\#(clientId)"}"#)
        let result = await waiter.value
        XCTAssertEqual(result, .delivered)
        await connection.stop()
    }

    func testSeveralWaitersForTheSameFrame() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let clientId = await connection.sendText(agentId: "rvn", text: "twice")
        let short = Task { await connection.waitForAck(clientId: clientId, timeout: 0.1) }
        let long = Task { await connection.waitForAck(clientId: clientId, timeout: 5) }
        let shortResult = await short.value
        XCTAssertEqual(shortResult, .timedOut)
        pool.transports.first?.deliver(text: #"{"t":"ack","clientId":"\#(clientId)"}"#)
        let longResult = await long.value
        XCTAssertEqual(longResult, .delivered)
        await connection.stop()
    }
}
