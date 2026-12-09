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

    func testQuestionAlertCarriesOptionsAndRecommendation() {
        let userInfo: [AnyHashable: Any] = jsonObject(#"{"aps":{"alert":{"title":"RVN","subtitle":"Question · Аудит прав доступа","body":"Отозвать доступ прямо сейчас?"},"thread-id":"rvn","category":"QUESTION"},"agentId":"rvn","messageId":345,"questionId":"q12","options":["Отложить на неделю",7,"Оставить"],"recommendation":"Отозвать сейчас"}"#)
        let payload = PushPayload(userInfo: userInfo)
        XCTAssertEqual(payload, PushPayload(agentId: "rvn", questionId: "q12", options: ["Отложить на неделю", "Оставить"], recommendation: "Отозвать сейчас"))
        XCTAssertEqual(payload.choices.map(\.label), ["Отозвать сейчас", "Отложить на неделю", "Оставить"])
        let bare = PushPayload(userInfo: jsonObject(#"{"agentId":"rvn","questionId":"q12","options":"Оставить","recommendation":5}"#))
        XCTAssertEqual(bare, PushPayload(agentId: "rvn", questionId: "q12"))
        XCTAssertEqual(bare.choices, [CardChoice(label: "Yes", value: "yes", recommended: true)])
    }

    func testChoiceActionsPutTheRecommendedFirst() {
        let payload = PushPayload(agentId: "rvn", questionId: "q12", options: ["Отложить на неделю", "Отозвать сейчас", "Оставить"], recommendation: "Отозвать сейчас")
        XCTAssertEqual(payload.choiceActions, [
            PushChoiceAction(identifier: "choice.1", title: "Отозвать сейчас", recommended: true),
            PushChoiceAction(identifier: "choice.0", title: "Отложить на неделю", recommended: false),
            PushChoiceAction(identifier: "choice.2", title: "Оставить", recommended: false),
        ])
        XCTAssertEqual(PushPayload(agentId: "rvn", questionId: "q12").choiceActions, [PushChoiceAction(identifier: "choice.0", title: "Yes", recommended: true)])
    }

    func testChoiceActionsAnswerWithTheChoiceValue() {
        let payload = PushPayload(agentId: "rvn", questionId: "q12", options: ["Отложить на неделю", "Оставить"], recommendation: "Отозвать сейчас")
        XCTAssertEqual(payload.intent(action: "choice.0"), .answer(agentId: "rvn", questionId: "q12", value: "yes"))
        XCTAssertEqual(payload.intent(action: "choice.1"), .answer(agentId: "rvn", questionId: "q12", value: "Отложить на неделю"))
        XCTAssertEqual(payload.intent(action: PushActionID.choice(2)), .answer(agentId: "rvn", questionId: "q12", value: "Оставить"))
        for action in ["choice.3", "choice.-1", "choice.x", "choice.", "choice.+1", "choice.1.0"] {
            XCTAssertEqual(payload.intent(action: action), .ignore, action)
        }
        XCTAssertEqual(PushPayload(agentId: "rvn", options: ["Оставить"]).intent(action: "choice.0"), .ignore)
        XCTAssertEqual(PushPayload(agentId: "rvn", questionId: "q12").intent(action: "choice.0"), .answer(agentId: "rvn", questionId: "q12", value: "yes"))
        XCTAssertEqual(payload.intent(action: PushActionID.yes), .answer(agentId: "rvn", questionId: "q12", value: "yes"))
        XCTAssertEqual(PushActionID.choiceIndex("choice.12"), 12)
        XCTAssertNil(PushActionID.choiceIndex("yes"))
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

    func testVoIPTokenRegistersNowAndOnEveryReconnectNextToTheAPNsToken() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.setVoIPToken("C0FFEE0123456789")
        await connection.register(DeviceRegistration(deviceId: "d1", env: "production", bundleId: "dev.aiadevs.crew"))
        await connection.start()
        let first = await eventually { self.registrations(pool.transports.first).count == 1 }
        XCTAssertTrue(first)
        XCTAssertEqual(registrations(pool.transports.first).first?["voipToken"] as? String, "c0ffee0123456789")
        XCTAssertNil(registrations(pool.transports.first).first?["apnsToken"])

        await connection.setAPNsToken("abcdef0123456789")
        await connection.setVoIPToken("C0FFEE0123456789")
        let updated = await eventually { self.registrations(pool.transports.first).count == 2 }
        XCTAssertTrue(updated)
        let frame = try XCTUnwrap(registrations(pool.transports.first).last)
        XCTAssertEqual(frame["apnsToken"] as? String, "abcdef0123456789")
        XCTAssertEqual(frame["voipToken"] as? String, "c0ffee0123456789")

        await connection.setVoIPToken("ba5eba11ba5eba11")
        let changed = await eventually { self.registrations(pool.transports.first).count == 3 }
        XCTAssertTrue(changed)
        XCTAssertEqual(registrations(pool.transports.first).last?["voipToken"] as? String, "ba5eba11ba5eba11")

        pool.transports.first?.close()
        let replayed = await eventually { pool.transports.count >= 2 && self.registrations(pool.transports.last).count == 1 }
        XCTAssertTrue(replayed)
        XCTAssertEqual(registrations(pool.transports.last).first?["voipToken"] as? String, "ba5eba11ba5eba11")
        await connection.stop()
    }

    func testADiagBeforeTheSocketOpensIsSentOnceItOpens() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        for index in 0..<(CrewConnection.heldDiagLimit + 2) {
            await connection.diag(event: "voip-push", detail: "n=\(index)")
        }
        await connection.start()
        let sent = await eventually { (pool.transports.first?.sentTexts.filter { $0.contains("voip-push") }.count ?? 0) == CrewConnection.heldDiagLimit }
        XCTAssertTrue(sent)
        let details = (pool.transports.first?.sentTexts ?? []).map { jsonObject($0) }.filter { $0["t"] as? String == "diag" }.compactMap { $0["detail"] as? String }
        XCTAssertEqual(details.first, "n=2")
        XCTAssertEqual(details.last, "n=\(CrewConnection.heldDiagLimit + 1)")
        await connection.diag(event: "voip-push", detail: "open")
        let direct = await eventually { pool.transports.first?.sentTexts.contains { $0.contains("\"open\"") } ?? false }
        XCTAssertTrue(direct)
        pool.transports.first?.close()
        let reopened = await eventually { await connection.state.connection == .open && pool.transports.count >= 2 }
        XCTAssertTrue(reopened)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertFalse(pool.transports.dropFirst().contains { $0.sentTexts.contains { $0.contains("voip-push") } })
        await connection.stop()
    }

    func testAppDiagnosticsWaitForTheSocketAndGoOutOnceInOrder() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let outbox = AppDiagOutbox(app: "mac", build: "44", launch: "l")
        outbox.add("launch", "first")
        outbox.add("previous-run", "second")
        await connection.attachAppDiags(outbox)
        XCTAssertEqual(outbox.pending.count, 2)
        await connection.start()
        let sent = await eventually { (pool.transports.first?.sentTexts.filter { $0.contains("app.diag") }.count ?? 0) == 2 }
        XCTAssertTrue(sent)
        XCTAssertTrue(outbox.pending.isEmpty)
        outbox.add("hang", "third")
        await connection.flushAppDiags()
        let third = await eventually { (pool.transports.first?.sentTexts.filter { $0.contains("app.diag") }.count ?? 0) == 3 }
        XCTAssertTrue(third)
        let details: [String] = (pool.transports.first?.sentTexts ?? []).map { jsonObject($0) }.filter { $0["t"] as? String == "app.diag" }.compactMap { $0["detail"] as? String }
        XCTAssertEqual(details, ["first", "second", "third"])
        pool.transports.first?.close()
        let reopened = await eventually { await connection.state.connection == .open && pool.transports.count >= 2 }
        XCTAssertTrue(reopened)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertFalse(pool.transports.dropFirst().contains { $0.sentTexts.contains { $0.contains("app.diag") } })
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

    func cardQuestion(_ agentId: String, _ questionId: String, messageId: Int, urgent: Bool = false) -> CardQuestion {
        CardQuestion(agentId: agentId, agentName: agentId.uppercased(), questionId: questionId, messageId: messageId, task: "Task", question: "Question \(questionId)?", recommendation: "Do it", urgent: urgent, askedAt: 1_764_673_000 + messageId)
    }

    func testCardStartPayloadCarriesTheDeck() throws {
        let payload = jsonObject(try Fixture.text("card-start.json"))
        let aps = try XCTUnwrap(payload["aps"] as? [String: Any])
        XCTAssertEqual(aps["attributes-type"] as? String, "CrewCardAttributes")
        XCTAssertEqual((aps["attributes"] as? [String: Any])?["kind"] as? String, "questions")
        let state = try JSONSerialization.data(withJSONObject: try XCTUnwrap(aps["content-state"]))
        let deck = try JSONDecoder().decode(CardDeck.self, from: state)
        let expected = CardDeck(total: 2, questions: [
            CardQuestion(agentId: "rvn", agentName: "RVN", questionId: "q12", messageId: 345, task: "Аудит прав доступа", question: "Отозвать доступ прямо сейчас?", recommendation: "Отозвать сейчас", options: ["Отложить на неделю", "Оставить"], urgent: false, askedAt: 1_764_673_224, test: true),
        ])
        XCTAssertEqual(deck, expected)
        XCTAssertTrue(deck.current?.isTest ?? false)
        XCTAssertEqual(deck.counter, "1 / 2")
    }

    func testCardDeckKeepsTheContractKeys() throws {
        let plain = #"{"total":1,"questions":[{"agentId":"neo","agentName":"Neo","questionId":"q3","messageId":7,"task":"Release","question":"Ship?","recommendation":"Ship now","options":[],"urgent":true,"askedAt":1764673300}]}"#
        let deck = try JSONDecoder().decode(CardDeck.self, from: Data(plain.utf8))
        let question = try XCTUnwrap(deck.current)
        XCTAssertNil(question.test)
        XCTAssertFalse(question.isTest)
        XCTAssertTrue(question.urgent)
        XCTAssertEqual(question.tag, "Urgent")
        XCTAssertNil(deck.counter)

        let encoded = jsonObject(String(decoding: try JSONEncoder().encode(deck), as: UTF8.self))
        XCTAssertEqual(Set(encoded.keys), ["total", "questions"])
        let first = try XCTUnwrap((encoded["questions"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(first.keys), ["agentId", "agentName", "questionId", "messageId", "task", "question", "recommendation", "options", "urgent", "askedAt"])
        XCTAssertEqual(first["askedAt"] as? Int, 1_764_673_300)

        let test = CardDeck(total: 1, questions: [CardQuestion(agentId: "crew", agentName: "Crew", questionId: "test", messageId: 0, question: "Works?", recommendation: "Looks good", options: ["Not now"], test: true)])
        let again = try JSONDecoder().decode(CardDeck.self, from: JSONEncoder().encode(test))
        XCTAssertEqual(again, test)
        XCTAssertEqual(CardDeck.empty, try JSONDecoder().decode(CardDeck.self, from: Data(#"{"total":0,"questions":[]}"#.utf8)))
    }

    func testCardButtonsAreTheChoices() {
        var question = cardQuestion("rvn", "q12", messageId: 345)
        question.recommendation = "Отозвать сейчас"
        question.options = ["Отложить на неделю", "  Оставить ", "", "Отложить на неделю."]
        XCTAssertEqual(question.choices, [
            CardChoice(label: "Отозвать сейчас", value: "yes", recommended: true),
            CardChoice(label: "Отложить на неделю", value: "Отложить на неделю"),
            CardChoice(label: "Оставить", value: "Оставить"),
        ])
        XCTAssertEqual(question.tag, "Question")
        question.options = ["Отложить на неделю", "Отозвать сейчас"]
        XCTAssertEqual(question.choices.map(\.value), ["Отложить на неделю", "Отозвать сейчас"])
        XCTAssertEqual(question.choices.map(\.recommended), [false, true])
        question.recommendation = " "
        question.options = []
        XCTAssertEqual(question.choices, [CardChoice(label: "Yes", value: "yes", recommended: true)])
        XCTAssertEqual(question.answer(" Оставить "), CardAnswer(agentId: "rvn", questionId: "q12", value: "Оставить", test: false))
        question.test = true
        XCTAssertEqual(question.answer("yes"), CardAnswer(agentId: "rvn", questionId: "q12", value: "yes", test: true))
    }

    func choice(_ label: String, recommended: Bool = false) -> CardChoice {
        CardChoice(label: label, value: label, recommended: recommended)
    }

    func testCardLayoutTriesEveryChoiceFirstThenFewer() {
        let three = CardLayout.candidates(for: 3)
        XCTAssertEqual(three.count, 23)
        XCTAssertEqual(Array(three.prefix(10)), [
            CardLayout(style: .row, shown: 3, questionLines: 2),
            CardLayout(style: .grid, shown: 3, questionLines: 2),
            CardLayout(style: .grid, shown: 3, questionLines: 1),
            CardLayout(style: .tight, shown: 3, questionLines: 2),
            CardLayout(style: .tight, shown: 3, questionLines: 1),
            CardLayout(style: .stack, shown: 3, questionLines: 2),
            CardLayout(style: .stack, shown: 3, questionLines: 1),
            CardLayout(style: .grid, shown: 3, questionLines: 1, chip: false),
            CardLayout(style: .tight, shown: 3, questionLines: 1, chip: false),
            CardLayout(style: .row, shown: 2, questionLines: 2),
        ])
        XCTAssertFalse(three.dropFirst(9).contains { !$0.chip })
        XCTAssertEqual(three.last, CardLayout(style: .stack, shown: 1, questionLines: 1))
        XCTAssertEqual(CardLayout.candidates(for: 0), CardLayout.candidates(for: 1))
        XCTAssertEqual(CardLayout.candidates(for: 1).map(\.shown), [1, 1, 1, 1, 1, 1, 1])
        XCTAssertTrue(CardLayout.candidates(for: 1).allSatisfy(\.chip))
    }

    func testCardLayoutRowsEndWithTheChip() {
        let choices: [CardChoice] = [choice("Looks good", recommended: true), choice("Not now"), choice("Let me think it over and ask me again tomorrow morning")]
        let more: CardCell = .chip("More…")
        let other: CardCell = .chip("Other answer…")
        let cells: [CardCell] = choices.map { CardCell.choice($0) }

        XCTAssertEqual(CardLayout(style: .row, shown: 3, questionLines: 2).rows(choices), [cells + [other]])
        XCTAssertEqual(CardLayout(style: .grid, shown: 3, questionLines: 1).rows(choices), [[cells[0], cells[1]], [cells[2], other]])
        XCTAssertEqual(CardLayout(style: .grid, shown: 2, questionLines: 1).rows(choices), [[cells[0], cells[1]], [more]])
        XCTAssertEqual(CardLayout(style: .stack, shown: 2, questionLines: 1).rows(choices), [[cells[0]], [cells[1], more]])
        XCTAssertEqual(CardLayout(style: .stack, shown: 3, questionLines: 2).rows(choices), [[cells[0]], [cells[1]], [cells[2], other]])
        XCTAssertEqual(CardLayout(style: .row, shown: 1, questionLines: 2).rows(choices), [[cells[0], more]])
        XCTAssertEqual(CardLayout(style: .tight, shown: 3, questionLines: 1).rows(choices), [[cells[0], cells[1]], [cells[2], other]])
        XCTAssertEqual(CardLayout(style: .tight, shown: 3, questionLines: 1, chip: false).rows(choices), [[cells[0], cells[1]], [cells[2]]])
        XCTAssertEqual(CardLayout(style: .grid, shown: 2, questionLines: 1, chip: false).rows(choices), [[cells[0], cells[1]], [more]])
        XCTAssertEqual(CardLayout(style: .stack, shown: 3, questionLines: 1, chip: false).rows(choices), [[cells[0]], [cells[1]], [cells[2]]])
        XCTAssertEqual(CardLayout.Style.grid.labelLines, 2)
        XCTAssertEqual(CardLayout.Style.tight.labelLines, 1)
        XCTAssertTrue(CardLayout.Style.tight.isGrid)
        XCTAssertFalse(CardLayout.Style.stack.isGrid)
    }

    func testCardLayoutKeepsTheRecommendedChoiceWhenSomeAreHidden() {
        let choices: [CardChoice] = [choice("A"), choice("B"), choice("C"), choice("D"), choice("E", recommended: true), choice("F")]
        XCTAssertEqual(CardLayout.pick(choices, count: 3).map(\.label), ["A", "B", "E"])
        XCTAssertEqual(CardLayout.pick(choices, count: 1).map(\.label), ["E"])
        XCTAssertEqual(CardLayout.pick(choices, count: 6).map(\.label), ["A", "B", "C", "D", "E", "F"])
        XCTAssertEqual(CardLayout.pick(choices, count: 9).count, 6)
        XCTAssertEqual(CardLayout.pick(choices, count: 0), [])
        let first: [CardChoice] = [choice("A", recommended: true), choice("B"), choice("C")]
        XCTAssertEqual(CardLayout.pick(first, count: 2).map(\.label), ["A", "B"])
        XCTAssertEqual(CardLayout(style: .grid, shown: 2, questionLines: 1).rows(choices), [[.choice(choices[0]), .choice(choices[4])], [.chip("More…")]])
    }

    func testCardCounter() {
        let one = cardQuestion("rvn", "q1", messageId: 1)
        XCTAssertEqual(CardDeck(total: 2, questions: [one, cardQuestion("rvn", "q2", messageId: 2)]).counter, "1 / 2")
        XCTAssertEqual(CardDeck(total: 5, questions: [one]).counter, "1 / 5")
        XCTAssertNil(CardDeck(total: 1, questions: [one]).counter)
        XCTAssertNil(CardDeck.empty.counter)
    }

    func testCardAnsweredLocallyShowsTheNextOne() {
        let rvn = cardQuestion("rvn", "q12", messageId: 345)
        let neo = cardQuestion("neo", "q12", messageId: 350)
        let deck = CardDeck(total: 3, questions: [rvn, neo])

        let next = deck.answering(agentId: "rvn", questionId: "q12")
        XCTAssertEqual(next, CardDeck(total: 2, questions: [neo]))
        XCTAssertEqual(next.current, neo)
        XCTAssertEqual(next.counter, "1 / 2")
        XCTAssertFalse(next.isOver)
        XCTAssertEqual(deck.answering(agentId: "rvn", questionId: "q99"), deck)

        let waiting = next.answering(agentId: "neo", questionId: "q12")
        XCTAssertEqual(waiting, CardDeck(total: 1, questions: []))
        XCTAssertFalse(waiting.isOver)
        XCTAssertEqual(waiting.waitingText, "1 question waits for you")
        XCTAssertEqual(CardDeck(total: 3, questions: []).waitingText, "3 questions wait for you")

        let last = CardDeck(total: 1, questions: [rvn]).answering(agentId: "rvn", questionId: "q12")
        XCTAssertTrue(last.isOver)
        XCTAssertEqual(last.waitingText, "All answered")
    }

    func testCardPutsAQuestionBackInItsPlace() {
        let old = cardQuestion("rvn", "q1", messageId: 10)
        let newer = cardQuestion("neo", "q2", messageId: 20)
        let urgent = cardQuestion("neo", "q3", messageId: 30, urgent: true)
        let deck = CardDeck(total: 2, questions: [urgent, newer])

        XCTAssertEqual(deck.restoring(old), CardDeck(total: 3, questions: [urgent, old, newer]))
        XCTAssertEqual(CardDeck(total: 1, questions: [newer]).restoring(urgent), CardDeck(total: 2, questions: [urgent, newer]))
        XCTAssertEqual(CardDeck.empty.restoring(old), CardDeck(total: 1, questions: [old]))
        XCTAssertEqual(deck.restoring(newer), deck)
        XCTAssertEqual(deck.answering(agentId: "neo", questionId: "q2").restoring(newer), deck)
    }

    func testCardDeepLinkRoundTrip() throws {
        let link = CardLink(agentId: "rvn", questionId: "q12")
        let url = try XCTUnwrap(link.url)
        XCTAssertEqual(url.absoluteString, "crew://question?agent=rvn&id=q12")
        XCTAssertEqual(CardLink(url: url), link)
        XCTAssertEqual(cardQuestion("rvn", "q12", messageId: 1).link, link)

        let odd = CardLink(agentId: "claude-workers", questionId: "q 1&2")
        XCTAssertEqual(odd.url.flatMap { CardLink(url: $0) }, odd)

        XCTAssertEqual(CardLink(url: try XCTUnwrap(URL(string: "CREW://question?id=q4&agent=neo"))), CardLink(agentId: "neo", questionId: "q4"))
        for text in ["https://question?agent=rvn&id=q1", "crew://chat?agent=rvn&id=q1", "crew://question?agent=rvn", "crew://question?agent=&id=q1", "crew://question"] {
            XCTAssertNil(CardLink(url: try XCTUnwrap(URL(string: text))), text)
        }
    }

    func testCardAnswerRestoresOnlyWhenTheServerNeverGotIt() {
        XCTAssertTrue(AckResult.delivered.reachedServer)
        XCTAssertTrue(AckResult.rejected("no question q12").reachedServer)
        XCTAssertFalse(AckResult.timedOut.reachedServer)
        XCTAssertFalse(AckResult.notDelivered.reachedServer)
    }

    func testCardsEndOnlyAfterAFreshSnapshotWithoutOpenQuestions() throws {
        let snapshot = try Fixture.frame("snapshot-empty.json")
        let open = try Fixture.message("message-question-open.json")
        let answered = try Fixture.message("message-question-answered.json")
        var state = CrewState()
        state.ready = true
        var sweep = CardSweep()

        XCTAssertFalse(sweep.shouldEnd(state))
        state.connection = .open
        XCTAssertFalse(sweep.shouldEnd(state))
        sweep.note(snapshot)
        XCTAssertTrue(sweep.shouldEnd(state))
        XCTAssertFalse(sweep.shouldEnd(state))

        state.messages["rvn"] = [open]
        XCTAssertTrue(state.hasOpenQuestions)
        XCTAssertFalse(sweep.shouldEnd(state))
        state.messages["rvn"] = [answered]
        state.agents = [AgentView(id: "rvn", name: "RVN", openQuestions: 1)]
        XCTAssertTrue(state.hasOpenQuestions)
        XCTAssertFalse(sweep.shouldEnd(state))
        state.agents = [AgentView(id: "rvn", name: "RVN")]
        XCTAssertFalse(state.hasOpenQuestions)
        XCTAssertTrue(sweep.shouldEnd(state))

        state.connection = .offline
        XCTAssertFalse(sweep.shouldEnd(state))
        state.connection = .open
        XCTAssertFalse(sweep.shouldEnd(state))
        sweep.note(.ping)
        XCTAssertFalse(sweep.shouldEnd(state))
        sweep.note(snapshot)
        XCTAssertTrue(sweep.shouldEnd(state))
    }

    func testOpenQuestionForTheAnswerSheet() throws {
        let open = try Fixture.message("message-question-open.json")
        var state = CrewState()
        state.messages["rvn"] = [open]
        XCTAssertEqual(state.openQuestion(agentId: "rvn", questionId: "q4")?.id, open.id)
        XCTAssertNil(state.openQuestion(agentId: "rvn", questionId: "q5"))
        XCTAssertNil(state.openQuestion(agentId: "neo", questionId: "q4"))
        state.messages["rvn"] = [try Fixture.message("message-question-answered.json")]
        XCTAssertNil(state.openQuestion(agentId: "rvn", questionId: "q4"))
    }

    func testLiveActivityTokenAndSwitchRegisterNowAndOnEveryReconnect() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.register(DeviceRegistration(deviceId: "d1", env: "sandbox", bundleId: "dev.aiadevs.crew"))
        await connection.start()
        let first = await eventually { self.registrations(pool.transports.first).count == 1 }
        XCTAssertTrue(first)
        XCTAssertNil(registrations(pool.transports.first).first?["liveActivityToken"])
        XCTAssertNil(registrations(pool.transports.first).first?["liveActivities"])

        await connection.setLiveActivities(true)
        let enabled = await eventually { self.registrations(pool.transports.first).count == 2 }
        XCTAssertTrue(enabled)
        XCTAssertEqual(registrations(pool.transports.first).last?["liveActivities"] as? Bool, true)

        await connection.setLiveActivityToken("80FF00AA")
        let tokened = await eventually { self.registrations(pool.transports.first).count == 3 }
        XCTAssertTrue(tokened)
        let frame = try XCTUnwrap(registrations(pool.transports.first).last)
        XCTAssertEqual(frame["liveActivityToken"] as? String, "80ff00aa")
        XCTAssertEqual(frame["liveActivities"] as? Bool, true)
        XCTAssertEqual(frame["deviceId"] as? String, "d1")

        await connection.setLiveActivityToken("80ff00aa")
        await connection.setLiveActivities(true)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(registrations(pool.transports.first).count, 3)

        await connection.setLiveActivities(false)
        let disabled = await eventually { self.registrations(pool.transports.first).count == 4 }
        XCTAssertTrue(disabled)
        XCTAssertEqual(registrations(pool.transports.first).last?["liveActivities"] as? Bool, false)

        pool.transports.first?.close()
        let replayed = await eventually { pool.transports.count >= 2 && self.registrations(pool.transports.last).count == 1 }
        XCTAssertTrue(replayed)
        XCTAssertEqual(registrations(pool.transports.last).first?["liveActivityToken"] as? String, "80ff00aa")
        XCTAssertEqual(registrations(pool.transports.last).first?["liveActivities"] as? Bool, false)
        await connection.stop()
    }

    func testLiveActivityStateBeforeRegistrationIsSentWithIt() async throws {
        let pool = try snapshotPool()
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.setLiveActivities(true)
        await connection.setLiveActivityToken("0a0b")
        await connection.register(DeviceRegistration(deviceId: "d1", env: "production", bundleId: "dev.aiadevs.crew"))
        await connection.start()
        let sent = await eventually { self.registrations(pool.transports.first).count == 1 }
        XCTAssertTrue(sent)
        XCTAssertEqual(registrations(pool.transports.first).first?["liveActivityToken"] as? String, "0a0b")
        XCTAssertEqual(registrations(pool.transports.first).first?["liveActivities"] as? Bool, true)
        await connection.stop()
    }

    func deskSnapshot(_ messages: [Message] = []) -> ServerFrame {
        .snapshot(agents: [AgentView(id: "rvn", name: "RVN"), AgentView(id: "neo", name: "Neo")], messages: Dictionary(grouping: messages, by: \.agentId))
    }

    func deskMessage(_ id: Int, agent agentId: String = "rvn", role: MessageRole = .agent, kind: MessageKind = .text, _ body: JSONValue) -> Message {
        Message(id: id, agentId: agentId, role: role, kind: kind, body: body, createdAt: "2026-12-03T10:00:00.000Z")
    }

    func deskCall(_ id: String, _ status: CallStatus, direction: CallDirection = .outgoing, reason: String? = "Нужно решение по выгрузке") -> CallView {
        CallView(id: id, agentId: "rvn", direction: direction, status: status, reason: reason, startedAt: "2026-12-03T10:00:00.000Z")
    }

    func serverPayload(_ json: String) -> JSONValue? {
        try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    }

    func posted(_ events: [DeskAlertEvent]) -> [DeskAlert] {
        events.compactMap { event in
            if case .post(let alert) = event { return alert }
            return nil
        }
    }

    func testDeskAlertsCarryTheServerPushContent() throws {
        var alerts = DeskAlerts()
        XCTAssertEqual(alerts.note(deskSnapshot([deskMessage(2, ["text": "earlier"])])), [])
        let cases: [(Message, String)] = [
            (try Fixture.message("message-agent-text.json"), #"{"aps":{"alert":{"title":"RVN","body":"Понял: «Привет! Как дела с выгрузкой?». Сейчас разберусь и вернусь с планом. (получено: [Andrei · text])"},"sound":"chirp.wav","thread-id":"rvn","category":"MESSAGE"},"agentId":"rvn","messageId":3}"#),
            (try Fixture.message("message-question-open.json"), #"{"aps":{"alert":{"title":"RVN","subtitle":"Question · Миграция отчётов","body":"Выкатывать сегодня вечером?"},"sound":"chirp.wav","thread-id":"rvn","category":"QUESTION"},"agentId":"rvn","messageId":4,"questionId":"q4","options":["Подождать сверки","Только для меня"],"recommendation":"Выкатить в 19:00"}"#),
            (try Fixture.message("message-agent-markdown.json"), #"{"aps":{"alert":{"title":"RVN","body":"Готово. Что сделал: перенёс exports на новый API сверил ноябрь кроме двух строк с НДС выкатить проверить Подробности: отчёт и завтра сегодня."},"sound":"chirp.wav","thread-id":"rvn","category":"MESSAGE"},"agentId":"rvn","messageId":9}"#),
            (try Fixture.message("message-secret.json"), #"{"aps":{"alert":{"title":"RVN","body":"“vw-311 · Fix the login form” needs a secret: GitHub token"},"sound":"chirp.wav","thread-id":"rvn"},"agentId":"rvn","messageId":20}"#),
            (deskMessage(40, ["text": .string("Проверил   выгрузку за ноябрь:\n\n" + String(repeating: "все строки сходятся, кроме двух с НДС. ", count: 6) + "Жду решения.")]), #"{"aps":{"alert":{"title":"RVN","body":"Проверил выгрузку за ноябрь: все строки сходятся, кроме двух с НДС. все строки сходятся, кроме двух с НДС. все строки сходятся, кроме двух с НДС. все строки сходятся, кроме двух с…"},"sound":"chirp.wav","thread-id":"rvn","category":"MESSAGE"},"agentId":"rvn","messageId":40}"#),
            (deskMessage(41, agent: "neo", kind: .question, ["questionId": "q9", "task": "Очень длинное название задачи, которое точно не влезет в шестьдесят символов подзаголовка", "question": "  ", "options": ["**Да**, выкатить", 7, nil, "", "`dry-run` сначала", "a", "b", "c", "d"], "recommendation": "[Выкатить](https://x.y) _сейчас_", "urgent": true, "status": "open"]), #"{"aps":{"alert":{"title":"Neo","subtitle":"Urgent · Очень длинное название задачи, которое точно не влезет в ше…","body":"Очень длинное название задачи, которое точно не влезет в шестьдесят символов подзаголовка"},"sound":"chirp.wav","thread-id":"neo","category":"QUESTION"},"agentId":"neo","messageId":41,"questionId":"q9","options":["Да, выкатить","7","null","dry-run сначала","a","b"],"recommendation":"Выкатить сейчас"}"#),
            (deskMessage(42, kind: .secret, ["status": "pending"]), #"{"aps":{"alert":{"title":"RVN","body":"Needs a secret: a secret"},"sound":"chirp.wav","thread-id":"rvn"},"agentId":"rvn","messageId":42}"#),
        ]
        for (message, server) in cases {
            let alert = try XCTUnwrap(posted(alerts.note(.message(message))).first, "message \(message.id)")
            XCTAssertEqual(alert.payload(asleep: false), serverPayload(server), "message \(message.id)")
            XCTAssertEqual(alert.identifier, "crew.message.\(message.id)")
        }
    }

    func testDeskAlertsComeOnlyForNewMessages() throws {
        var alerts = DeskAlerts()
        XCTAssertEqual(alerts.note(.message(deskMessage(5, ["text": "before the snapshot"]))), [])
        XCTAssertEqual(alerts.note(deskSnapshot([deskMessage(2, ["text": "old"]), deskMessage(3, ["text": "older reply"])])), [])
        XCTAssertEqual(alerts.note(.message(deskMessage(3, ["text": "older reply, edited"]))), [])
        let question = try Fixture.message("message-question-open.json")
        XCTAssertEqual(posted(alerts.note(.message(question))).map(\.kind), [.question])
        XCTAssertEqual(alerts.note(.message(question)), [])
        let answered = try Fixture.message("message-question-answered.json")
        XCTAssertEqual(alerts.note(.message(answered)), [.withdraw("crew.message.4")])
        XCTAssertEqual(alerts.note(.message(answered)), [])

        let open: JSONValue = ["questionId": "q31", "question": "Ship?", "status": "open"]
        XCTAssertEqual(alerts.note(deskSnapshot([deskMessage(30, ["text": "came while offline"]), deskMessage(31, kind: .question, open)])), [])
        XCTAssertEqual(alerts.note(.message(deskMessage(31, kind: .question, open))), [])
        XCTAssertEqual(posted(alerts.note(.message(deskMessage(32, ["text": "back online"])))).map(\.messageId), [32])

        XCTAssertEqual(posted(alerts.note(.message(deskMessage(33, kind: .secret, ["label": "Token", "status": "pending"])))).map(\.kind), [.secret])
        XCTAssertEqual(alerts.note(deskSnapshot([deskMessage(33, kind: .secret, ["label": "Token", "status": "saved"])])), [.withdraw("crew.message.33")])
    }

    func testDeskAlertsClearAnsweredCardsLeftFromTheLastRun() throws {
        var alerts = DeskAlerts()
        let answered = try Fixture.message("message-question-answered.json")
        let saved = deskMessage(20, kind: .secret, ["label": "Token", "status": "saved"])
        let open = deskMessage(21, kind: .question, ["questionId": "q21", "question": "Ship?", "status": "open"])
        XCTAssertEqual(alerts.note(deskSnapshot([answered, saved, open])), [.withdraw("crew.message.4"), .withdraw("crew.message.20")])
        XCTAssertEqual(alerts.note(deskSnapshot([answered, saved, open])), [])
    }

    func testDeskAlertsSkipWhatTheServerDoesNotPush() {
        var alerts = DeskAlerts()
        _ = alerts.note(deskSnapshot())
        let quiet: [Message] = [
            deskMessage(1, ["text": "call transcript", "via": "call"]),
            deskMessage(2, ["text": "Missed call reason", "via": "event"]),
            deskMessage(3, ["text": "   "]),
            deskMessage(4, role: .andrei, ["text": "from Andrei"]),
            deskMessage(5, role: .system, kind: .notice, ["text": "Context refreshed from memory"]),
            deskMessage(6, kind: .secret, ["label": "Token", "status": "saved"]),
            deskMessage(7, kind: .question, ["questionId": "q7", "question": "Done?", "status": "answered"]),
            deskMessage(8, kind: .call, ["callId": "c8", "direction": "in", "status": "ended"]),
        ]
        for message in quiet {
            XCTAssertEqual(alerts.note(.message(message)), [], "message \(message.id)")
        }
        let t3 = deskMessage(9, role: .system, kind: .notice, ["text": "RVN is blocked:  approve the command in T3", "t3Request": ["kind": "approval", "link": "https://t3.example/threads/t1"]])
        XCTAssertEqual(alerts.note(.message(t3)), [.post(DeskAlert(kind: .t3, identifier: "crew.message.9", agentId: "rvn", title: "RVN · needs T3", body: "RVN is blocked: approve the command in T3", messageId: 9))])
    }

    func testDeskAlertsRingAndMissedCalls() throws {
        var alerts = DeskAlerts()
        let ringing = try Fixture.message("message-call.json")
        XCTAssertEqual(alerts.note(deskSnapshot([ringing])), [.post(DeskAlert(kind: .ring, identifier: "crew.call.cmx4zyrzd2b2e83", agentId: "rvn", title: "RVN is calling", body: "Нужно решение по выгрузке", messageId: 6, callId: "cmx4zyrzd2b2e83"))])
        XCTAssertEqual(alerts.note(try Fixture.frame("call-ringing.json")), [])
        XCTAssertEqual(alerts.note(try Fixture.frame("call-declined.json")), [.withdraw("crew.call.cmx4zyrzd2b2e83")])

        let second = deskMessage(60, kind: .call, ["callId": "c2", "direction": "out", "status": "ringing", "reason": "  Нужно решение\nпо выгрузке "])
        XCTAssertEqual(posted(alerts.note(.message(second))).map(\.title), ["RVN is calling"])
        let missed = alerts.note(.call(deskCall("c2", .missed, reason: "  Нужно решение\nпо выгрузке ")))
        XCTAssertEqual(missed.first, .withdraw("crew.call.c2"))
        let alert = try XCTUnwrap(posted(missed).first)
        XCTAssertEqual(alert.payload(asleep: false), serverPayload(#"{"aps":{"alert":{"title":"RVN","body":"Missed call. Reason: Нужно решение по выгрузке"},"sound":"chirp.wav","thread-id":"rvn"},"agentId":"rvn","messageId":60,"callId":"c2"}"#))
        XCTAssertEqual(alert.identifier, "crew.call.c2")
        XCTAssertEqual(alerts.note(.message(deskMessage(60, kind: .call, ["callId": "c2", "direction": "out", "status": "missed"]))), [])

        XCTAssertEqual(posted(alerts.note(.call(deskCall("c3", .missed, reason: nil)))).map(\.body), ["Missed call."])
        XCTAssertEqual(alerts.note(.call(deskCall("c4", .ringing, direction: .incoming))), [])
        XCTAssertEqual(alerts.note(deskSnapshot([deskMessage(70, kind: .call, ["callId": "c5", "direction": "out", "status": "missed"])])), [])
    }

    func testDeskAlertsWorkWithTheNotificationActions() throws {
        var alerts = DeskAlerts()
        _ = alerts.note(deskSnapshot())
        let question = try XCTUnwrap(posted(alerts.note(.message(try Fixture.message("message-question-open.json")))).first)
        let card = PushPayload(userInfo: question.userInfo(asleep: false))
        XCTAssertEqual(card, PushPayload(agentId: "rvn", questionId: "q4", options: ["Подождать сверки", "Только для меня"], recommendation: "Выкатить в 19:00"))
        XCTAssertEqual(card.intent(action: PushActionID.yes), .answer(agentId: "rvn", questionId: "q4", value: "yes"))
        XCTAssertEqual(card.intent(action: PushActionID.answer, text: "позже"), .answer(agentId: "rvn", questionId: "q4", value: "позже"))
        XCTAssertEqual(question.category, PushCategory.question)

        let message = try XCTUnwrap(posted(alerts.note(.message(try Fixture.message("message-agent-markdown.json")))).first)
        let reply = PushPayload(userInfo: message.userInfo(asleep: true))
        XCTAssertEqual(reply.intent(action: PushActionID.reply, text: "ок"), .send(agentId: "rvn", text: "ок"))
        XCTAssertEqual(reply.intent(action: "com.apple.UNNotificationDefaultActionIdentifier"), .openChat(agentId: "rvn"))
        XCTAssertEqual(message.category, PushCategory.message)

        let ring = try XCTUnwrap(posted(alerts.note(.call(deskCall("c9", .ringing)))).first)
        let tapped = PushPayload(userInfo: ring.userInfo(asleep: false))
        XCTAssertEqual(tapped, PushPayload(agentId: "rvn", callId: "c9"))
        XCTAssertEqual(tapped.intent(action: "com.apple.UNNotificationDefaultActionIdentifier"), .openChat(agentId: "rvn"))
        XCTAssertFalse(ring.userInfo(asleep: false).values.contains { $0 is NSNull })
    }

    func testDeskAlertsAreQuietInSleepModeExceptCalls() {
        let message = DeskAlert(kind: .message, identifier: "crew.message.1", agentId: "rvn", title: "RVN", body: "hi", category: PushCategory.message, messageId: 1)
        XCTAssertEqual(message.payload(asleep: false)["aps"]?["sound"], "chirp.wav")
        XCTAssertNil(message.payload(asleep: true)["aps"]?["sound"])
        XCTAssertEqual(message.payload(asleep: true)["aps"]?["interruption-level"], "passive")
        for kind in [DeskAlert.Kind.message, .question, .secret, .t3] {
            XCTAssertTrue(DeskAlert(kind: kind, identifier: "x", agentId: "rvn", title: "RVN", body: "b").silent(asleep: true))
            XCTAssertFalse(DeskAlert(kind: kind, identifier: "x", agentId: "rvn", title: "RVN", body: "b").silent(asleep: false))
        }
        for kind in [DeskAlert.Kind.ring, .missedCall] {
            let call = DeskAlert(kind: kind, identifier: "crew.call.c1", agentId: "rvn", title: "RVN", body: "b", callId: "c1")
            XCTAssertFalse(call.silent(asleep: true))
            XCTAssertEqual(call.payload(asleep: true)["aps"]?["sound"], "chirp.wav")
        }
    }

    func testDeskAlertIsHeldBackOnlyInTheOpenChatOfTheActiveApp() {
        let message = DeskAlert(kind: .message, identifier: "crew.message.1", agentId: "rvn", title: "RVN", body: "hi", messageId: 1)
        XCTAssertFalse(message.shows(appActive: true, openAgentId: "rvn"))
        XCTAssertTrue(message.shows(appActive: true, openAgentId: "neo"))
        XCTAssertTrue(message.shows(appActive: true, openAgentId: nil))
        XCTAssertTrue(message.shows(appActive: false, openAgentId: "rvn"))
        let missed = DeskAlert(kind: .missedCall, identifier: "crew.call.c1", agentId: "rvn", title: "RVN", body: "Missed call.", callId: "c1")
        XCTAssertFalse(missed.shows(appActive: true, openAgentId: "rvn"))
        XCTAssertTrue(missed.shows(appActive: true, openAgentId: "neo"))
        let ring = DeskAlert(kind: .ring, identifier: "crew.call.c1", agentId: "rvn", title: "RVN is calling", body: "Incoming call", callId: "c1")
        XCTAssertFalse(ring.shows(appActive: true, openAgentId: "neo"))
        XCTAssertFalse(ring.shows(appActive: true, openAgentId: nil))
        XCTAssertTrue(ring.shows(appActive: false, openAgentId: "rvn"))
    }

    func testDeskBadgeIsTheServerPushBadge() {
        var state = CrewState()
        state.agents = [
            AgentView(id: "a", name: "A", unread: 3, attention: 2, readMessageId: 10),
            AgentView(id: "b", name: "B", unread: 0, attention: 1),
            AgentView(id: "c", name: "C", unread: 4, attention: 0, readMessageId: 1),
            AgentView(id: "d", name: "D", unread: 1, attention: 3, readMessageId: 5),
        ]
        state.messages = [
            "a": [
                deskMessage(9, agent: "a", kind: .question, ["questionId": "q9", "status": "open"]),
                deskMessage(11, agent: "a", kind: .question, ["questionId": "q11", "status": "open"]),
                deskMessage(12, agent: "a", ["text": "Missed call. Reason: x", "via": "event"]),
                deskMessage(13, agent: "a", ["text": "plain"]),
                deskMessage(14, agent: "a", kind: .question, ["questionId": "q14", "status": "answered"]),
                deskMessage(15, agent: "a", role: .andrei, ["text": "mine"]),
            ],
            "b": [deskMessage(1, agent: "b", kind: .secret, ["label": "Token", "status": "pending"])],
            "c": [deskMessage(2, agent: "c", ["text": "one"]), deskMessage(3, agent: "c", kind: .call, ["callId": "c3", "direction": "out", "status": "ended"])],
            "d": [deskMessage(6, agent: "d", kind: .call, ["callId": "c6", "direction": "out", "status": "missed"])],
        ]
        XCTAssertEqual(state.agents.map { DeskBadge.agent($0, messages: state.messages(for: $0.id)) }, [3, 1, 4, 3])
        XCTAssertEqual(DeskBadge.count(state), 11)
        XCTAssertEqual(DeskBadge.count(CrewState()), 0)
    }
}
