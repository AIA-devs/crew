import Foundation
import XCTest
@testable import CrewKit

final class OutboxTests: XCTestCase {
    let start = Date(timeIntervalSince1970: 1_800_000_000)

    func fixtureSend(_ outbox: inout Outbox) -> OutboxItem {
        outbox.add(kind: .text, agentId: "rvn", text: "Привет! Как дела с **выгрузкой**?", questionId: nil, frame: .send(agentId: "rvn", text: "Привет! Как дела с **выгрузкой**?", clientId: ""), clientId: "fixture-send-1", now: start)
    }

    func testLifecycleAgainstCapturedFrames() throws {
        var outbox = Outbox()
        let item = fixtureSend(&outbox)
        XCTAssertEqual(item.status, .queued)
        XCTAssertEqual(item.frame.clientId, "fixture-send-1")
        outbox.markSent([item.clientId], now: start)
        XCTAssertEqual(outbox.item(item.clientId)?.status, .sent)

        guard case .ack(let clientId, _, let error) = try Fixture.frame("ack-send.json") else { return XCTFail("not an ack") }
        outbox.ack(clientId: clientId, error: error, answered: false, now: start.addingTimeInterval(1))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .delivered)

        outbox.settle(with: [try Fixture.message("message-andrei-text.json")])
        XCTAssertNil(outbox.item(item.clientId))
    }

    func testDuplicateAckIsHarmless() throws {
        var outbox = Outbox()
        let item = fixtureSend(&outbox)
        outbox.markSent([item.clientId], now: start)
        outbox.ack(clientId: "fixture-send-1", error: nil, answered: false, now: start)
        outbox.ack(clientId: "fixture-send-1", error: nil, answered: false, now: start)
        outbox.ack(clientId: "someone-else", error: nil, answered: false, now: start)
        XCTAssertEqual(outbox.items.count, 1)
        XCTAssertEqual(outbox.items.first?.status, .delivered)
    }

    func testNotDeliveredAfter45Seconds() {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "hi", now: start)
        outbox.tick(now: start.addingTimeInterval(100))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .queued)
        outbox.markSent([item.clientId], now: start)
        outbox.tick(now: start.addingTimeInterval(44))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .sent)
        outbox.tick(now: start.addingTimeInterval(46))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .notDelivered)
        XCTAssertEqual(outbox.item(item.clientId)?.text, "hi")
    }

    func testTextKeepsTheClientIdItWasGiven() {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "hi", clientId: "made-by-the-app", now: start)
        XCTAssertEqual(item.clientId, "made-by-the-app")
        XCTAssertEqual(item.frame, .send(agentId: "rvn", text: "hi", clientId: "made-by-the-app"))
        XCTAssertNotEqual(outbox.addText(agentId: "rvn", text: "hi", now: start).clientId, "made-by-the-app")
    }

    func testResendKeepsUnackedOnly() {
        var outbox = Outbox()
        let a = outbox.addText(agentId: "rvn", text: "a", now: start)
        let b = outbox.addText(agentId: "rvn", text: "b", now: start)
        outbox.markSent([a.clientId, b.clientId], now: start)
        outbox.ack(clientId: a.clientId, error: nil, answered: false, now: start)
        let resend = outbox.prepareResend(now: start.addingTimeInterval(5))
        XCTAssertEqual(resend.map(\.clientId), [b.clientId])
        XCTAssertEqual(resend.first?.frame, .send(agentId: "rvn", text: "b", clientId: b.clientId))
    }

    func testRetryOfTimedOutKeepsClientIdAndRetryOfErrorMakesNewOne() {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "x", now: start)
        outbox.markSent([item.clientId], now: start)
        outbox.tick(now: start.addingTimeInterval(50))
        let again = outbox.retry(clientId: item.clientId, now: start.addingTimeInterval(51))
        XCTAssertEqual(again?.clientId, item.clientId)
        XCTAssertEqual(again?.status, .queued)

        outbox.ack(clientId: item.clientId, error: "Too long", answered: false, now: start)
        XCTAssertEqual(outbox.item(item.clientId)?.status, .notDelivered)
        let fresh = outbox.retry(clientId: item.clientId, now: start.addingTimeInterval(52))
        XCTAssertNotNil(fresh)
        XCTAssertNotEqual(fresh?.clientId, item.clientId)
        XCTAssertEqual(fresh?.frame.clientId, fresh?.clientId)
        XCTAssertNil(outbox.item(item.clientId))
        XCTAssertEqual(outbox.items.count, 1)
    }

    func testAnswerSettledByAnsweredQuestion() throws {
        var outbox = Outbox()
        let questionId = try XCTUnwrap(Fixture.message("message-question-open.json").questionId)
        let item = outbox.add(kind: .answer, agentId: "rvn", text: "yes", questionId: questionId, frame: .answer(agentId: "rvn", questionId: questionId, value: "yes", clientId: ""), clientId: "fixture-answer-1", now: start)
        outbox.markSent([item.clientId], now: start)
        outbox.settle(with: [try Fixture.message("message-question-open.json")])
        XCTAssertNotNil(outbox.item(item.clientId))
        outbox.settle(with: [try Fixture.message("message-question-answered.json")])
        XCTAssertNil(outbox.item(item.clientId))
    }

    func testAckOfAnsweredQuestionDropsItAndAckedAnswersExpire() {
        var outbox = Outbox()
        let first = outbox.addAnswer(agentId: "rvn", questionId: "q4", value: "yes", now: start)
        outbox.ack(clientId: first.clientId, error: nil, answered: true, now: start)
        XCTAssertNil(outbox.item(first.clientId))

        let second = outbox.addAnswer(agentId: "rvn", questionId: "q5", value: "no", now: start)
        outbox.ack(clientId: second.clientId, error: nil, answered: false, now: start)
        outbox.tick(now: start.addingTimeInterval(14))
        XCTAssertNotNil(outbox.item(second.clientId))
        outbox.tick(now: start.addingTimeInterval(16))
        XCTAssertNil(outbox.item(second.clientId))
    }

    func testNewAnswerDropsFailedOnes() {
        var outbox = Outbox()
        let first = outbox.addAnswer(agentId: "rvn", questionId: "q4", value: "yes", now: start)
        outbox.ack(clientId: first.clientId, error: "nope", answered: false, now: start)
        _ = outbox.addAnswer(agentId: "rvn", questionId: "q4", value: "no", now: start)
        XCTAssertNil(outbox.item(first.clientId))
        XCTAssertEqual(outbox.items.count, 1)
    }

    func testVoiceSettledByTranscript() throws {
        var outbox = Outbox()
        let item = outbox.add(kind: .voice, agentId: "rvn", text: "", questionId: nil, frame: .voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "", questionId: nil), binary: Data([1, 2, 3]), clientId: "fixture-voice-1", now: start)
        XCTAssertEqual(item.binary, Data([1, 2, 3]))
        outbox.settle(with: [try Fixture.message("message-andrei-text.json")])
        XCTAssertNotNil(outbox.item(item.clientId))
        outbox.settle(with: [try Fixture.message("message-voice-result.json")])
        XCTAssertNil(outbox.item(item.clientId))
    }

    func testTextWithoutClientIdSettlesByText() {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: " hello ", now: start)
        let other = Message(id: 1, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "different"], createdAt: "")
        let same = Message(id: 2, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "hello"], createdAt: "")
        outbox.settle(with: [other])
        XCTAssertNotNil(outbox.item(item.clientId))
        outbox.settle(with: [same])
        XCTAssertNil(outbox.item(item.clientId))
    }

    func testLiveness() {
        var liveness = Liveness()
        XCTAssertFalse(liveness.isDead(now: start))
        liveness.opened(now: start)
        XCTAssertFalse(liveness.isDead(now: start.addingTimeInterval(59)))
        XCTAssertTrue(liveness.isDead(now: start.addingTimeInterval(61)))
        liveness.received(now: start.addingTimeInterval(30))
        XCTAssertFalse(liveness.isDead(now: start.addingTimeInterval(61)))
        liveness.closed()
        XCTAssertFalse(liveness.isDead(now: start.addingTimeInterval(1000)))
    }

    func testBackoff() {
        var backoff = Backoff()
        let delays = (0..<8).map { _ in backoff.next(jitter: 1) }
        XCTAssertEqual(delays[0], 0.5, accuracy: 0.001)
        XCTAssertEqual(delays[1], 1, accuracy: 0.001)
        XCTAssertEqual(delays[2], 2, accuracy: 0.001)
        XCTAssertEqual(delays.last ?? 0, 10 / 1.2, accuracy: 0.001)
        XCTAssertEqual(backoff.attempt, 8)
        backoff.reset()
        XCTAssertEqual(backoff.next(jitter: 1.2), 0.6, accuracy: 0.001)
    }
}
