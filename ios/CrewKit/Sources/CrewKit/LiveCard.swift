import Foundation

public struct CardQuestion: Codable, Hashable, Sendable {
    public var agentId: String
    public var agentName: String
    public var questionId: String
    public var messageId: Int
    public var task: String
    public var question: String
    public var recommendation: String
    public var options: [String]
    public var urgent: Bool
    public var askedAt: Int
    public var test: Bool?

    public init(agentId: String, agentName: String, questionId: String, messageId: Int, task: String = "", question: String, recommendation: String = "", options: [String] = [], urgent: Bool = false, askedAt: Int = 0, test: Bool? = nil) {
        self.agentId = agentId
        self.agentName = agentName
        self.questionId = questionId
        self.messageId = messageId
        self.task = task
        self.question = question
        self.recommendation = recommendation
        self.options = options
        self.urgent = urgent
        self.askedAt = askedAt
        self.test = test
    }

    enum CodingKeys: String, CodingKey {
        case agentId, agentName, questionId, messageId, task, question, recommendation, options, urgent, askedAt, test
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = try c.decode(String.self, forKey: .agentId)
        questionId = try c.decode(String.self, forKey: .questionId)
        agentName = c.lenient(String.self, .agentName) ?? agentId
        messageId = c.lenient(Int.self, .messageId) ?? 0
        task = c.lenient(String.self, .task) ?? ""
        question = c.lenient(String.self, .question) ?? ""
        recommendation = c.lenient(String.self, .recommendation) ?? ""
        options = c.lenient([String].self, .options) ?? []
        urgent = c.lenient(Bool.self, .urgent) ?? false
        askedAt = c.lenient(Int.self, .askedAt) ?? c.lenient(Double.self, .askedAt).map { Int($0) } ?? 0
        test = c.lenient(Bool.self, .test)
    }

    public var isTest: Bool { test == true }

    public var tag: String { urgent ? "Urgent" : "Question" }

    public var visibleOptions: [String] {
        Answers.visible(options, recommendation: recommendation).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    public var recommendationLine: String? {
        let text: String = recommendation.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : "Recommended: " + text
    }

    public var link: CardLink {
        CardLink(agentId: agentId, questionId: questionId)
    }

    public func answer(_ value: String) -> CardAnswer {
        CardAnswer(agentId: agentId, questionId: questionId, value: value.trimmingCharacters(in: .whitespacesAndNewlines), test: isTest)
    }

    static func precedes(_ a: CardQuestion, _ b: CardQuestion) -> Bool {
        if a.urgent != b.urgent { return a.urgent }
        return a.messageId < b.messageId
    }
}

public struct CardDeck: Codable, Hashable, Sendable {
    public var total: Int
    public var questions: [CardQuestion]

    public static let empty = CardDeck(total: 0, questions: [])

    public init(total: Int, questions: [CardQuestion]) {
        self.total = total
        self.questions = questions
    }

    enum CodingKeys: String, CodingKey {
        case total, questions
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        questions = c.lenient([CardQuestion].self, .questions) ?? []
        total = c.lenient(Int.self, .total) ?? questions.count
    }

    public var current: CardQuestion? { questions.first }

    public var counter: String? {
        total > 1 ? "1 / \(total)" : nil
    }

    public var isOver: Bool { questions.isEmpty && total <= 0 }

    public var waitingText: String {
        if total <= 0 { return "All answered" }
        return total == 1 ? "1 question waits for you" : "\(total) questions wait for you"
    }

    public func question(agentId: String, questionId: String) -> CardQuestion? {
        questions.first { $0.agentId == agentId && $0.questionId == questionId }
    }

    public func answering(agentId: String, questionId: String) -> CardDeck {
        guard let index = questions.firstIndex(where: { $0.agentId == agentId && $0.questionId == questionId }) else { return self }
        var next = self
        next.questions.remove(at: index)
        next.total = max(next.questions.count, total - 1)
        return next
    }

    public func restoring(_ question: CardQuestion) -> CardDeck {
        guard self.question(agentId: question.agentId, questionId: question.questionId) == nil else { return self }
        var next = self
        let index: Int = next.questions.firstIndex { CardQuestion.precedes(question, $0) } ?? next.questions.count
        next.questions.insert(question, at: index)
        next.total = max(total + 1, next.questions.count)
        return next
    }
}

public struct CardAnswer: Hashable, Sendable {
    public var agentId: String
    public var questionId: String
    public var value: String
    public var test: Bool

    public init(agentId: String, questionId: String, value: String, test: Bool = false) {
        self.agentId = agentId
        self.questionId = questionId
        self.value = value
        self.test = test
    }
}

public struct CardLink: Hashable, Sendable {
    public static let scheme = "crew"
    public static let host = "question"

    public var agentId: String
    public var questionId: String

    public init(agentId: String, questionId: String) {
        self.agentId = agentId
        self.questionId = questionId
    }

    public init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == CardLink.scheme,
              components.host?.lowercased() == CardLink.host else { return nil }
        let items: [URLQueryItem] = components.queryItems ?? []
        let agent: String = items.first { $0.name == "agent" }?.value ?? ""
        let id: String = items.first { $0.name == "id" }?.value ?? ""
        guard !agent.isEmpty, !id.isEmpty else { return nil }
        agentId = agent
        questionId = id
    }

    public var url: URL? {
        var components = URLComponents()
        components.scheme = CardLink.scheme
        components.host = CardLink.host
        components.queryItems = [URLQueryItem(name: "agent", value: agentId), URLQueryItem(name: "id", value: questionId)]
        return components.url
    }
}

public struct CardSweep: Hashable, Sendable {
    private var fresh: Bool = false
    private var swept: Bool = false

    public init() {}

    public mutating func note(_ frame: ServerFrame) {
        if case .snapshot = frame {
            fresh = true
        }
    }

    public mutating func shouldEnd(_ state: CrewState) -> Bool {
        guard state.connection == .open else {
            fresh = false
            swept = false
            return false
        }
        guard fresh else { return false }
        if state.hasOpenQuestions {
            swept = false
            return false
        }
        guard !swept else { return false }
        swept = true
        return true
    }
}

extension CrewState {
    public var hasOpenQuestions: Bool {
        agents.contains { $0.openQuestions > 0 } || messages.values.contains { list in list.contains { $0.question?.isOpen == true } }
    }

    public func openQuestion(agentId: String, questionId: String) -> Message? {
        messages(for: agentId).last { $0.questionId == questionId && $0.question?.isOpen == true }
    }
}

extension AckResult {
    public var reachedServer: Bool {
        switch self {
        case .delivered, .rejected: return true
        case .notDelivered, .timedOut: return false
        }
    }
}
