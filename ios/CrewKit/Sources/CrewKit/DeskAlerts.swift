import Foundation

public enum PushText {
    public static let previewMax = 180
    public static let optionsMax = 6
    public static let optionMax = 64
    public static let recommendationMax = 120

    public static func plain(_ markdown: String) -> String {
        var s = markdown
        s = s.replacingOccurrences(of: "```[\\s\\S]*?```", with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: "`([^`]*)`", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "!?\\[([^\\]]+)\\]\\([^)]*\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^\\s{0,3}[-+*]\\s+", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^\\s{0,3}\\d+[.)]\\s+", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "~~|[*_#>|]+", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func preview(_ text: String, max: Int = previewMax) -> String {
        let flat: String = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        guard flat.utf16.count > max else { return flat }
        var kept = ""
        var units = 0
        for character in flat {
            let size: Int = character.utf16.count
            if units + size > max - 1 { break }
            kept.append(character)
            units += size
        }
        while let last = kept.last, last.isWhitespace {
            kept.removeLast()
        }
        return kept + "…"
    }

    public static func missedCall(_ reason: String) -> String {
        reason.isEmpty ? "Missed call." : "Missed call. Reason: \(reason)"
    }

    static func string(_ value: JSONValue) -> String {
        switch value {
        case .null: return "null"
        case .bool(let flag): return flag ? "true" : "false"
        case .number(let number):
            if number.rounded() == number, abs(number) < 9_007_199_254_740_992 { return String(Int64(number)) }
            return String(number)
        case .string(let text): return text
        case .array(let items): return items.map { $0.isNull ? "" : string($0) }.joined(separator: ",")
        case .object: return "[object Object]"
        }
    }

    static func field(_ value: JSONValue?) -> String {
        guard let value, !value.isNull else { return "" }
        return string(value)
    }
}

public struct DeskAlert: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case message
        case question
        case secret
        case t3
        case ring
        case missedCall
    }

    public static let sound = "chirp.wav"

    public var kind: Kind
    public var identifier: String
    public var agentId: String
    public var title: String
    public var subtitle: String?
    public var body: String
    public var category: String?
    public var messageId: Int?
    public var questionId: String?
    public var options: [String]?
    public var recommendation: String?
    public var callId: String?

    public init(kind: Kind, identifier: String, agentId: String, title: String, subtitle: String? = nil, body: String, category: String? = nil, messageId: Int? = nil, questionId: String? = nil, options: [String]? = nil, recommendation: String? = nil, callId: String? = nil) {
        self.kind = kind
        self.identifier = identifier
        self.agentId = agentId
        self.title = title
        self.subtitle = subtitle
        self.body = body
        self.category = category
        self.messageId = messageId
        self.questionId = questionId
        self.options = options
        self.recommendation = recommendation
        self.callId = callId
    }

    public static func messageIdentifier(_ id: Int) -> String {
        "crew.message.\(id)"
    }

    public static func callIdentifier(_ id: String) -> String {
        "crew.call.\(id)"
    }

    public func silent(asleep: Bool) -> Bool {
        guard asleep else { return false }
        switch kind {
        case .message, .question, .secret, .t3: return true
        case .ring, .missedCall: return false
        }
    }

    public func shows(appActive: Bool, openAgentId: String?) -> Bool {
        guard appActive else { return true }
        if kind == .ring { return false }
        return openAgentId != agentId
    }

    public func payload(asleep: Bool) -> JSONValue {
        var alert: [String: JSONValue] = ["title": .string(title), "body": .string(body)]
        if let subtitle { alert["subtitle"] = .string(subtitle) }
        var aps: [String: JSONValue] = ["alert": .object(alert), "thread-id": .string(agentId)]
        if silent(asleep: asleep) {
            aps["interruption-level"] = "passive"
        } else {
            aps["sound"] = .string(DeskAlert.sound)
        }
        if let category { aps["category"] = .string(category) }
        var object: [String: JSONValue] = ["aps": .object(aps), "agentId": .string(agentId)]
        if let messageId { object["messageId"] = .number(Double(messageId)) }
        if let questionId { object["questionId"] = .string(questionId) }
        if let options { object["options"] = .array(options.map { .string($0) }) }
        if let recommendation { object["recommendation"] = .string(recommendation) }
        if let callId { object["callId"] = .string(callId) }
        return .object(object)
    }

    public func userInfo(asleep: Bool) -> [AnyHashable: Any] {
        guard let data = try? JSONEncoder().encode(payload(asleep: asleep)),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
        var info: [AnyHashable: Any] = [:]
        for (key, value) in object {
            info[AnyHashable(key)] = value
        }
        return info
    }

    public static func notifiable(_ message: Message) -> Bool {
        guard message.role == .agent else { return false }
        let status: String? = message.body["status"]?.stringValue
        switch message.kind {
        case .question: return status != "answered"
        case .secret: return status == "pending"
        case .text:
            if message.via == "call" || message.via == "event" { return false }
            guard let text = message.text else { return false }
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        default: return false
        }
    }

    public static func message(_ message: Message, agentName: String) -> DeskAlert? {
        let identifier: String = messageIdentifier(message.id)
        if message.t3Request != nil {
            let text: String = PushText.preview(message.text ?? "", max: 200)
            return DeskAlert(kind: .t3, identifier: identifier, agentId: message.agentId, title: "\(agentName) · needs T3", body: text, messageId: message.id)
        }
        guard notifiable(message) else { return nil }
        let body: JSONValue = message.body
        switch message.kind {
        case .question:
            let question: String = PushText.preview(PushText.field(body["question"]))
            let task: String = PushText.preview(PushText.field(body["task"]), max: 60)
            let text: String = question.isEmpty ? PushText.preview(PushText.field(body["task"])) : question
            let tag: String = body["urgent"]?.boolValue == true ? "Urgent" : "Question"
            let options: [String] = Array((body["options"]?.arrayValue ?? [])
                .map { PushText.preview(PushText.plain(PushText.string($0)), max: PushText.optionMax) }
                .filter { !$0.isEmpty }
                .prefix(PushText.optionsMax))
            let recommendation: String = PushText.preview(PushText.plain(PushText.field(body["recommendation"])), max: PushText.recommendationMax)
            return DeskAlert(kind: .question, identifier: identifier, agentId: message.agentId, title: agentName, subtitle: task.isEmpty ? tag : "\(tag) · \(task)", body: text, category: PushCategory.question, messageId: message.id, questionId: PushText.field(body["questionId"]), options: options, recommendation: recommendation)
        case .secret:
            let found: String = PushText.preview(PushText.field(body["label"]), max: 120)
            let label: String = found.isEmpty ? "a secret" : found
            let from: String? = body["from"]?["kind"]?.stringValue
            let text: String
            if from == "sub-agent" || from == "linked" {
                text = "“\(PushText.preview(PushText.field(body["from"]?["title"]), max: 60))” needs a secret: \(label)"
            } else {
                text = "Needs a secret: \(label)"
            }
            return DeskAlert(kind: .secret, identifier: identifier, agentId: message.agentId, title: agentName, body: PushText.preview(text), messageId: message.id)
        default:
            let found: String = PushText.preview(PushText.plain(message.text ?? ""))
            return DeskAlert(kind: .message, identifier: identifier, agentId: message.agentId, title: agentName, body: found.isEmpty ? "New message" : found, category: PushCategory.message, messageId: message.id)
        }
    }

    public static func ring(_ call: CallView, agentName: String, messageId: Int?) -> DeskAlert {
        let reason: String = (call.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return DeskAlert(kind: .ring, identifier: callIdentifier(call.id), agentId: call.agentId, title: "\(agentName) is calling", body: reason.isEmpty ? "Incoming call" : PushText.preview(reason), messageId: messageId, callId: call.id)
    }

    public static func missed(_ call: CallView, agentName: String, messageId: Int?) -> DeskAlert {
        let reason: String = (call.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return DeskAlert(kind: .missedCall, identifier: callIdentifier(call.id), agentId: call.agentId, title: agentName, body: PushText.preview(PushText.missedCall(reason)), messageId: messageId, callId: call.id)
    }
}

public enum DeskAlertEvent: Hashable, Sendable {
    case post(DeskAlert)
    case withdraw(String)
}

public struct DeskAlerts: Hashable, Sendable {
    public private(set) var ready: Bool = false
    public private(set) var newest: Int = 0
    private var names: [String: String] = [:]
    private var calls: [String: CallStatus] = [:]
    private var callMessages: [String: Int] = [:]
    private var waiting: Set<Int> = []

    public init() {}

    public func name(_ agentId: String) -> String {
        names[agentId] ?? agentId
    }

    public mutating func note(_ frame: ServerFrame) -> [DeskAlertEvent] {
        switch frame {
        case .snapshot(let agents, let lists, _, _, _, _, _, _, _):
            names = [:]
            for agent in agents {
                names[agent.id] = agent.name
            }
            let all: [Message] = lists.values.joined().sorted { $0.id < $1.id }
            let first: Bool = !ready
            newest = all.last?.id ?? 0
            ready = true
            var events: [DeskAlertEvent] = []
            for message in all {
                if first || waiting.contains(message.id), closes(message) {
                    waiting.remove(message.id)
                    events.append(.withdraw(DeskAlert.messageIdentifier(message.id)))
                }
                if let call = message.call {
                    callMessages[call.id] = message.id
                    events += changed(call, fromSnapshot: true)
                }
            }
            return events
        case .agent(let agent):
            names[agent.id] = agent.name
            return []
        case .message(let message):
            var events: [DeskAlertEvent] = []
            if message.id > newest {
                newest = message.id
                if ready, let alert = DeskAlert.message(message, agentName: name(message.agentId)) {
                    if alert.kind == .question || alert.kind == .secret { waiting.insert(message.id) }
                    events.append(.post(alert))
                }
            } else if waiting.contains(message.id), closes(message) {
                waiting.remove(message.id)
                events.append(.withdraw(DeskAlert.messageIdentifier(message.id)))
            }
            if let call = message.call {
                callMessages[call.id] = message.id
                events += changed(call, fromSnapshot: false)
            }
            return ready ? events : []
        case .call(let call):
            let events: [DeskAlertEvent] = changed(call, fromSnapshot: false)
            return ready ? events : []
        default:
            return []
        }
    }

    private func closes(_ message: Message) -> Bool {
        let status: String? = message.body["status"]?.stringValue
        switch message.kind {
        case .question: return status == "answered"
        case .secret: return status != "pending"
        default: return false
        }
    }

    private mutating func changed(_ call: CallView, fromSnapshot: Bool) -> [DeskAlertEvent] {
        let before: CallStatus? = calls[call.id]
        calls[call.id] = call.status
        guard before != call.status else { return [] }
        var events: [DeskAlertEvent] = []
        if before == .ringing {
            events.append(.withdraw(DeskAlert.callIdentifier(call.id)))
        }
        guard call.direction == .outgoing else { return events }
        let messageId: Int? = callMessages[call.id]
        if call.status == .ringing {
            events.append(.post(DeskAlert.ring(call, agentName: name(call.agentId), messageId: messageId)))
        } else if call.status == .missed, before != nil || !fromSnapshot {
            events.append(.post(DeskAlert.missed(call, agentName: name(call.agentId), messageId: messageId)))
        }
        return events
    }
}
