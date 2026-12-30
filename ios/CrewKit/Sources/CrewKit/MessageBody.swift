import Foundation

public struct QuestionCard: Hashable, Sendable {
    public var questionId: String
    public var task: String
    public var context: String
    public var question: String
    public var options: [String]
    public var recommendation: String
    public var ifNoAnswer: String
    public var urgent: Bool
    public var isOpen: Bool
    public var answer: String?
    public var answeredAt: String?
}

public struct T3Request: Hashable, Sendable {
    public var kind: String
    public var link: String?
}

extension Message {
    public var text: String? { body["text"]?.stringValue }
    public var via: String? { body["via"]?.stringValue }
    public var clientId: String? { body["clientId"]?.stringValue }
    public var language: String? { body["language"]?.stringValue }
    public var questionId: String? { body["questionId"]?.stringValue }
    public var callId: String? { body["callId"]?.stringValue }

    public var isCallText: Bool { kind == .text && via == "call" }
    public var isVoice: Bool { kind == .text && via == "voice" }

    public var question: QuestionCard? {
        guard kind == .question, let questionId = body["questionId"]?.stringValue else { return nil }
        return QuestionCard(
            questionId: questionId,
            task: body["task"]?.stringValue ?? "",
            context: body["context"]?.stringValue ?? "",
            question: body["question"]?.stringValue ?? "",
            options: (body["options"]?.arrayValue ?? []).compactMap(\.stringValue),
            recommendation: body["recommendation"]?.stringValue ?? "",
            ifNoAnswer: body["ifNoAnswer"]?.stringValue ?? "",
            urgent: body["urgent"]?.boolValue ?? false,
            isOpen: body["status"]?.stringValue != "answered",
            answer: body["answer"]?.stringValue,
            answeredAt: body["answeredAt"]?.stringValue
        )
    }

    public var call: CallView? {
        guard kind == .call, let callId = body["callId"]?.stringValue else { return nil }
        let transcript: [TranscriptLine] = (body["transcript"]?.arrayValue ?? []).compactMap { line in
            guard let text = line["text"]?.stringValue else { return nil }
            return TranscriptLine(who: line["who"]?.stringValue ?? "agent", text: text, at: line["at"]?.stringValue ?? "", speaker: RoomSeat(line["speaker"]), floorVersion: line["floorVersion"]?.intValue, utteranceId: line["utteranceId"]?.stringValue)
        }
        return CallView(
            id: callId,
            agentId: agentId,
            direction: CallDirection(rawValue: body["direction"]?.stringValue ?? "out"),
            status: CallStatus(rawValue: body["status"]?.stringValue ?? "ended"),
            reason: body["reason"]?.stringValue,
            startedAt: body["startedAt"]?.stringValue ?? createdAt,
            endedAt: body["endedAt"]?.stringValue,
            transcript: transcript,
            from: CallPeer(body["from"]).map { CallOrigin($0, note: body["from"]?["note"]?.stringValue) },
            to: CallPeer(body["to"]),
            room: RoomSeat.room(body["room"]),
            firstAt: body["firstAt"]?.stringValue,
            floor: MeetingFloor(body["floor"])
        )
    }

    public var t3Request: T3Request? {
        guard kind == .notice, let request = body["t3Request"], request.objectValue != nil else { return nil }
        return T3Request(kind: request["kind"]?.stringValue ?? "", link: request["link"]?.stringValue)
    }

    public var createdDate: Date? { CrewDate.parse(createdAt) }
}

extension CallPeer {
    init?(_ value: JSONValue?) {
        guard let value, let agentId = value["agentId"]?.stringValue else { return nil }
        var environment: CallEnvironment?
        if let name = value["environment"]?["name"]?.stringValue, let url = value["environment"]?["url"]?.stringValue {
            environment = CallEnvironment(name: name, url: url)
        }
        self.init(agentId: agentId, name: value["name"]?.stringValue ?? "", callId: value["callId"]?.stringValue, environment: environment, ticket: value["ticket"]?.stringValue, look: value["look"]?.stringValue.flatMap(Look.from(key:)))
    }
}

public enum CrewDate {
    public static func parse(_ text: String) -> Date? {
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
        return try? Date.ISO8601FormatStyle().parse(text)
    }

    public static func format(_ date: Date) -> String {
        Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(date)
    }
}

public enum PlainText {
    public static func from(markdown: String) -> String {
        var s = markdown
        s = s.replacingOccurrences(of: "```[\\s\\S]*?```", with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: "`([^`]*)`", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\[([^\\]]+)\\]\\([^)]*\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "~~|[*_#>]+", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
