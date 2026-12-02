import Foundation

public enum Answers {
    public static let yes = "yes"

    public static func isYes(_ answer: String?) -> Bool {
        let a = (answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if a.isEmpty || a.lowercased() == "yes" { return true }
        if matches(a, #"^да\s*[—-]\s*принимаю рекомендацию"#) { return true }
        return matches(a, #"^yes\s*[—-]\s*(i )?accept"#)
    }

    public static func chosen(_ value: String) -> String {
        let t = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.lowercased() == "yes" ? "Yes" : t
    }

    static func norm(_ value: String) -> String {
        var s = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while let last = s.last, last == "." || last == "!" || last == "…" {
            s.removeLast()
        }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func duplicatesYes(_ option: String, recommendation: String) -> Bool {
        let o = norm(option)
        return o == "да" || o == "yes" || (!recommendation.isEmpty && o == norm(recommendation))
    }

    public static func visible(_ options: [String], recommendation: String) -> [String] {
        options.filter { option in
            let t = option.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return false }
            return recommendation.isEmpty || !duplicatesYes(t, recommendation: recommendation)
        }
    }

    public static func choices(options: [String], recommendation: String) -> [CardChoice] {
        let advice: String = recommendation.trimmingCharacters(in: .whitespacesAndNewlines)
        var seen: Set<String> = []
        var found: Bool = false
        var result: [CardChoice] = []
        for option in options {
            let text: String = option.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, seen.insert(norm(text)).inserted else { continue }
            let agrees: Bool = !found && !advice.isEmpty && duplicatesYes(text, recommendation: advice)
            found = found || agrees
            result.append(CardChoice(label: text, value: text, recommended: agrees))
        }
        if !found && !advice.isEmpty {
            result.insert(CardChoice(label: advice, value: yes, recommended: true), at: 0)
        }
        if result.isEmpty {
            return [CardChoice(label: "Yes", value: yes, recommended: true)]
        }
        return result
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }
}

public struct CardChoice: Hashable, Sendable {
    public var label: String
    public var value: String
    public var recommended: Bool

    public init(label: String, value: String, recommended: Bool = false) {
        self.label = label
        self.value = value
        self.recommended = recommended
    }
}

public struct QuestionCardModel: Hashable, Sendable {
    public var card: QuestionCard
    public var pending: OutboxItem?
    public var online: Bool

    public init(card: QuestionCard, pending: OutboxItem?, online: Bool) {
        self.card = card
        self.pending = pending
        self.online = online
    }

    public static func pending(in outbox: [OutboxItem], agentId: String, questionId: String) -> OutboxItem? {
        outbox.last { $0.agentId == agentId && $0.questionId == questionId }
    }

    public var answered: Bool { !card.isOpen }
    public var failed: Bool { (pending?.failed ?? false) && !answered }
    public var busy: Bool {
        guard let pending else { return false }
        return !pending.failed && !answered
    }
    public var locked: Bool { busy || answered }
    public var showsRecommendation: Bool { !card.recommendation.isEmpty }

    public var options: [String] {
        Answers.visible(card.options, recommendation: card.recommendation)
    }

    public func picked(choice: String?) -> String? {
        if failed { return nil }
        if let choice { return choice }
        guard answered else { return nil }
        return Answers.isYes(card.answer) ? Answers.yes : (card.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var answerLabel: String {
        Answers.isYes(card.answer) ? "Yes" : (card.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var note: String {
        Answers.isYes(card.answer) && !card.recommendation.isEmpty ? PlainText.from(markdown: card.recommendation) : ""
    }

    public var questionPlain: String {
        PlainText.from(markdown: card.question)
    }

    public var tag: String { card.urgent ? "Urgent" : "Question" }

    public func sendingText(slow: Bool) -> String? {
        guard busy, let pending else { return nil }
        guard pending.kind == .voice || !online || slow else { return nil }
        if pending.kind == .voice {
            if pending.ackedAt != nil { return "Recognizing the voice answer…" }
            return online ? "Sending the voice answer…" : "The voice answer will be sent when the connection is back"
        }
        let label = "“\(PlainText.truncate(Answers.chosen(pending.text), to: 60))”"
        if pending.ackedAt != nil { return "Answer \(label) delivered…" }
        return online ? "Sending answer \(label)…" : "Answer \(label) will be sent when the connection is back"
    }

    public var failedText: String? {
        guard failed, let pending else { return nil }
        let head = pending.kind == .voice ? "The voice answer wasn’t delivered" : "Answer “\(PlainText.truncate(Answers.chosen(pending.text), to: 60))” wasn’t delivered"
        if let error = pending.error, !error.isEmpty { return "\(head): \(error)" }
        return head
    }
}
