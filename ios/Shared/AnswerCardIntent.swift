import AppIntents
import CrewKit

struct AnswerCardIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Answer a Crew question"

    @Parameter(title: "Agent")
    var agentId: String

    @Parameter(title: "Question")
    var questionId: String

    @Parameter(title: "Answer")
    var value: String

    @Parameter(title: "Test card", default: false)
    var test: Bool

    init() {}

    init(answer: CardAnswer) {
        agentId = answer.agentId
        questionId = answer.questionId
        value = answer.value
        test = answer.test
    }

    func perform() async throws -> some IntentResult {
        await CardAnswerHook.run(CardAnswer(agentId: agentId, questionId: questionId, value: value, test: test))
        return .result()
    }
}

@MainActor
enum CardAnswerHook {
    static var handler: ((CardAnswer) async -> Void)?

    static func run(_ answer: CardAnswer) async {
        guard let handler = handler else { return }
        await handler(answer)
    }
}
