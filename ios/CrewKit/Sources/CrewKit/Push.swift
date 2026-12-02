import Foundation

public enum PushCategory {
    public static let question = "QUESTION"
    public static let message = "MESSAGE"
}

public enum PushActionID {
    public static let yes = "yes"
    public static let answer = "answer"
    public static let reply = "reply"
    public static let choicePrefix = "choice."

    public static func choice(_ index: Int) -> String {
        choicePrefix + String(index)
    }

    public static func choiceIndex(_ action: String) -> Int? {
        guard action.hasPrefix(choicePrefix) else { return nil }
        let digits: Substring = action.dropFirst(choicePrefix.count)
        guard !digits.isEmpty, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return Int(digits)
    }
}

public struct PushChoiceAction: Hashable, Sendable {
    public var identifier: String
    public var title: String
    public var recommended: Bool

    public init(identifier: String, title: String, recommended: Bool) {
        self.identifier = identifier
        self.title = title
        self.recommended = recommended
    }
}

public enum PushToken {
    public static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

public enum PushIntent: Hashable, Sendable {
    case openChat(agentId: String)
    case answer(agentId: String, questionId: String, value: String)
    case send(agentId: String, text: String)
    case ignore
}

public struct PushPayload: Hashable, Sendable {
    public var agentId: String?
    public var questionId: String?
    public var callId: String?
    public var options: [String]
    public var recommendation: String

    public init(agentId: String? = nil, questionId: String? = nil, callId: String? = nil, options: [String] = [], recommendation: String = "") {
        self.agentId = agentId
        self.questionId = questionId
        self.callId = callId
        self.options = options
        self.recommendation = recommendation
    }

    public init(userInfo: [AnyHashable: Any]) {
        let aps = userInfo["aps"] as? [AnyHashable: Any]
        agentId = PushPayload.string(userInfo["agentId"]) ?? PushPayload.string(aps?["thread-id"])
        questionId = PushPayload.string(userInfo["questionId"])
        callId = PushPayload.string(userInfo["callId"])
        options = (userInfo["options"] as? [Any])?.compactMap { $0 as? String } ?? []
        recommendation = userInfo["recommendation"] as? String ?? ""
    }

    public var choices: [CardChoice] {
        Answers.choices(options: options, recommendation: recommendation)
    }

    public var choiceActions: [PushChoiceAction] {
        let actions: [PushChoiceAction] = choices.enumerated().map { (index: Int, choice: CardChoice) in
            PushChoiceAction(identifier: PushActionID.choice(index), title: choice.label, recommended: choice.recommended)
        }
        return actions.filter { $0.recommended } + actions.filter { !$0.recommended }
    }

    public func intent(action: String, text: String? = nil) -> PushIntent {
        guard let agentId else { return .ignore }
        let typed: String = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if action.hasPrefix(PushActionID.choicePrefix) {
            let list: [CardChoice] = choices
            guard let questionId, let index = PushActionID.choiceIndex(action), list.indices.contains(index) else { return .ignore }
            return .answer(agentId: agentId, questionId: questionId, value: list[index].value)
        }
        switch action {
        case PushActionID.yes:
            guard let questionId else { return .ignore }
            return .answer(agentId: agentId, questionId: questionId, value: "yes")
        case PushActionID.answer:
            guard let questionId, !typed.isEmpty else { return .ignore }
            return .answer(agentId: agentId, questionId: questionId, value: typed)
        case PushActionID.reply:
            guard !typed.isEmpty else { return .ignore }
            return .send(agentId: agentId, text: typed)
        default:
            return .openChat(agentId: agentId)
        }
    }

    public func showsBanner(appActive: Bool, openAgentId: String?) -> Bool {
        guard appActive, let agentId else { return true }
        return openAgentId != agentId
    }

    private static func string(_ value: Any?) -> String? {
        if let text = value as? String {
            return text.isEmpty ? nil : text
        }
        if let number = value as? Int {
            return String(number)
        }
        return nil
    }
}
