import Foundation
import XCTest
@testable import CrewKit

final class QuestionCardTests: XCTestCase {
    func testYesThroughAckAndTheServerUpdate() throws {
        let open = try XCTUnwrap(try Fixture.message("message-question-open.json").question)
        var outbox = Outbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)

        let idle = QuestionCardModel(card: open, pending: nil, online: true)
        XCTAssertFalse(idle.answered)
        XCTAssertFalse(idle.busy)
        XCTAssertFalse(idle.locked)
        XCTAssertEqual(idle.tag, "Question")
        XCTAssertNil(idle.picked(choice: nil))
        XCTAssertNil(idle.sendingText(slow: true))

        let item = outbox.addAnswer(agentId: "rvn", questionId: open.questionId, value: "yes", now: start)
        let pending = QuestionCardModel.pending(in: outbox.items, agentId: "rvn", questionId: open.questionId)
        XCTAssertEqual(pending?.clientId, item.clientId)
        let sending = QuestionCardModel(card: open, pending: pending, online: true)
        XCTAssertTrue(sending.busy)
        XCTAssertTrue(sending.locked)
        XCTAssertEqual(sending.picked(choice: "yes"), "yes")
        XCTAssertNil(sending.sendingText(slow: false))
        XCTAssertEqual(sending.sendingText(slow: true), "Sending answer “Yes”…")
        XCTAssertEqual(QuestionCardModel(card: open, pending: pending, online: false).sendingText(slow: false), "Answer “Yes” will be sent when the connection is back")

        outbox.markSent([item.clientId], now: start)
        outbox.ack(clientId: item.clientId, error: nil, answered: false, now: start)
        let acked = QuestionCardModel(card: open, pending: QuestionCardModel.pending(in: outbox.items, agentId: "rvn", questionId: open.questionId), online: true)
        XCTAssertTrue(acked.busy)
        XCTAssertEqual(acked.sendingText(slow: true), "Answer “Yes” delivered…")

        let answered = try XCTUnwrap(try Fixture.message("message-question-answered.json").question)
        let done = QuestionCardModel(card: answered, pending: QuestionCardModel.pending(in: outbox.items, agentId: "rvn", questionId: open.questionId), online: true)
        XCTAssertTrue(done.answered)
        XCTAssertFalse(done.busy)
        XCTAssertTrue(done.locked)
        XCTAssertEqual(done.picked(choice: nil), "yes")
        XCTAssertEqual(done.answerLabel, "Yes")
        XCTAssertEqual(done.note, "Выкатить в 19:00")
        XCTAssertEqual(done.questionPlain, "Выкатывать сегодня вечером?")
    }

    func testOptionsDropDuplicatesOfYes() throws {
        var card = try XCTUnwrap(try Fixture.message("message-question-open.json").question)
        XCTAssertEqual(QuestionCardModel(card: card, pending: nil, online: true).options, ["Подождать сверки", "Только для меня"])
        card.options = ["Да", "Yes.", "выкатить в 19:00!", "  ", "Подождать"]
        XCTAssertEqual(QuestionCardModel(card: card, pending: nil, online: true).options, ["Подождать"])
        card.recommendation = ""
        XCTAssertEqual(QuestionCardModel(card: card, pending: nil, online: true).options, ["Да", "Yes.", "выкатить в 19:00!", "Подождать"])
    }

    func testFailedAnswerUnlocksWithRetryText() throws {
        let open = try XCTUnwrap(try Fixture.message("message-question-open.json").question)
        var outbox = Outbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let item = outbox.addAnswer(agentId: "rvn", questionId: open.questionId, value: "Подождать сверки", now: start)
        outbox.markSent([item.clientId], now: start)
        outbox.tick(now: start.addingTimeInterval(60))
        let failed = QuestionCardModel(card: open, pending: QuestionCardModel.pending(in: outbox.items, agentId: "rvn", questionId: open.questionId), online: true)
        XCTAssertTrue(failed.failed)
        XCTAssertFalse(failed.busy)
        XCTAssertFalse(failed.locked)
        XCTAssertNil(failed.picked(choice: "Подождать сверки"))
        XCTAssertEqual(failed.failedText, "Answer “Подождать сверки” wasn’t delivered")
        outbox.ack(clientId: item.clientId, error: "no such question", answered: false, now: start)
        let rejected = QuestionCardModel(card: open, pending: outbox.item(item.clientId), online: true)
        XCTAssertEqual(rejected.failedText, "Answer “Подождать сверки” wasn’t delivered: no such question")
    }

    func testVoiceAnswerAndFreeText() throws {
        var card = try XCTUnwrap(try Fixture.message("message-question-open.json").question)
        var outbox = Outbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let voice = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: card.questionId, now: start)
        let model = QuestionCardModel(card: card, pending: outbox.item(voice.clientId), online: true)
        XCTAssertEqual(model.sendingText(slow: false), "Sending the voice answer…")
        outbox.markSent([voice.clientId], now: start)
        outbox.ack(clientId: voice.clientId, error: nil, answered: false, now: start)
        XCTAssertEqual(QuestionCardModel(card: card, pending: outbox.item(voice.clientId), online: true).sendingText(slow: false), "Recognizing the voice answer…")
        XCTAssertNil(QuestionCardModel.pending(in: outbox.items, agentId: "heartbit", questionId: card.questionId))

        card.isOpen = false
        card.answer = "Подожди до завтра"
        let done = QuestionCardModel(card: card, pending: nil, online: true)
        XCTAssertEqual(done.answerLabel, "Подожди до завтра")
        XCTAssertEqual(done.note, "")
        XCTAssertEqual(done.picked(choice: nil), "Подожди до завтра")
        card.urgent = true
        XCTAssertEqual(QuestionCardModel(card: card, pending: nil, online: true).tag, "Urgent")
    }

    func testChoicesHighlightTheRecommendedOption() {
        XCTAssertEqual(Answers.choices(options: [" Отложить на неделю ", "Отозвать сейчас.", "Оставить"], recommendation: "Отозвать сейчас"), [
            CardChoice(label: "Отложить на неделю", value: "Отложить на неделю"),
            CardChoice(label: "Отозвать сейчас.", value: "Отозвать сейчас.", recommended: true),
            CardChoice(label: "Оставить", value: "Оставить"),
        ])
        XCTAssertEqual(Answers.choices(options: ["Looks good", "Not now", "looks good!"], recommendation: "Looks good"), [
            CardChoice(label: "Looks good", value: "Looks good", recommended: true),
            CardChoice(label: "Not now", value: "Not now"),
        ])
    }

    func testChoicesPrependTheRecommendationAsYes() {
        XCTAssertEqual(Answers.choices(options: ["Отложить на неделю", "Оставить"], recommendation: " Отозвать сейчас "), [
            CardChoice(label: "Отозвать сейчас", value: "yes", recommended: true),
            CardChoice(label: "Отложить на неделю", value: "Отложить на неделю"),
            CardChoice(label: "Оставить", value: "Оставить"),
        ])
        XCTAssertEqual(Answers.choices(options: [], recommendation: "Ship now"), [CardChoice(label: "Ship now", value: "yes", recommended: true)])
    }

    func testChoicesWithoutOptionsOrRecommendation() {
        let yes = [CardChoice(label: "Yes", value: "yes", recommended: true)]
        XCTAssertEqual(Answers.choices(options: [], recommendation: ""), yes)
        XCTAssertEqual(Answers.choices(options: ["", "  "], recommendation: " "), yes)
        XCTAssertEqual(Answers.choices(options: ["Merge", "Wait"], recommendation: ""), [
            CardChoice(label: "Merge", value: "Merge"),
            CardChoice(label: "Wait", value: "Wait"),
        ])
    }

    func testChoicesTakeYesOptionsAsTheRecommendationAndDropDuplicates() {
        XCTAssertEqual(Answers.choices(options: ["Подождать", "Да", "да.", "Подождать!", "Yes"], recommendation: "Выкатить в 19:00"), [
            CardChoice(label: "Подождать", value: "Подождать"),
            CardChoice(label: "Да", value: "Да", recommended: true),
            CardChoice(label: "Yes", value: "Yes"),
        ])
        XCTAssertEqual(Answers.choices(options: ["Yes.", "Выкатить в 19:00"], recommendation: "Выкатить в 19:00").filter(\.recommended), [
            CardChoice(label: "Yes.", value: "Yes.", recommended: true),
        ])
    }

    func testYesRecognition() {
        XCTAssertTrue(Answers.isYes("yes"))
        XCTAssertTrue(Answers.isYes(" YES "))
        XCTAssertTrue(Answers.isYes(nil))
        XCTAssertTrue(Answers.isYes("Да — принимаю рекомендацию: Выкатить"))
        XCTAssertTrue(Answers.isYes("Yes - I accept the recommendation"))
        XCTAssertFalse(Answers.isYes("Да, но позже"))
        XCTAssertEqual(Answers.chosen(" yes "), "Yes")
        XCTAssertEqual(Answers.chosen(" Подождать "), "Подождать")
    }
}
