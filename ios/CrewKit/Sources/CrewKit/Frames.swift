import Foundation

public struct CallAudioHeader: Hashable, Sendable {
    public var callId: String
    public var seq: Int
    public var mime: String
    public var kind: String?
    public var item: Int?
    public var floorVersion: Int?
    public var speaker: RoomSeat?

    public init(callId: String, seq: Int, mime: String, kind: String? = nil, item: Int? = nil, floorVersion: Int? = nil, speaker: RoomSeat? = nil) {
        self.floorVersion = floorVersion
        self.speaker = speaker
        self.callId = callId
        self.seq = seq
        self.mime = mime
        self.kind = kind
        self.item = item
    }
}

public struct BannerLevel: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let info = BannerLevel(rawValue: "info")
    public static let error = BannerLevel(rawValue: "error")
}

public enum ServerFrame: Hashable, Sendable {
    case snapshot(agents: [AgentView], messages: [String: [Message]], speechRate: Double? = nil, sleep: SleepState? = nil, inbox: [InboxItem]? = nil, archived: [ArchivedAgent]? = nil, newAgent: NewAgentInfo? = nil, usage: [UsageMeter]? = nil, todos: [TodoItem]? = nil)
    indirect case resume(changes: ServerFrame, sums: [String: HistorySum])
    case sleep(SleepState?)
    case inbox([InboxItem])
    case todos([TodoItem])
    case usage([UsageMeter])
    case subscriptionsResult(nonce: String, result: SubscriptionResult)
    case subscriptionsChanged
    case memory(agentId: String, view: MemoryView?)
    case tree(FlockTree)
    case voices([VoiceView])
    case settings(speechRate: Double)
    case agent(AgentView)
    case message(Message)
    case call(CallView)
    case callPhase(callId: String, phase: CallPhase)
    case callAudio(CallAudioHeader)
    case callPresentation(PresentationFrame)
    case callDemo(LocalDemoMessage)
    case callStopAudio(callId: String)
    case callMoved(callId: String)
    case banner(level: BannerLevel, text: String)
    case ack(clientId: String, callId: String?, error: String?)
    case secretResult(nonce: String, messageId: Int?, ok: Bool, error: String?)
    case agentResult(nonce: String, ok: Bool, agentId: String?, error: String?)
    case agentRemoved(agentId: String)
    case archived([ArchivedAgent])
    case ping
    case version(web: String)
    case unknown(type: String)

    public var type: String {
        switch self {
        case .snapshot: return "snapshot"
        case .resume: return "resume"
        case .sleep: return "sleep"
        case .inbox: return "inbox"
        case .todos: return "todos"
        case .usage: return "usage"
        case .subscriptionsResult: return "subscriptions.result"
        case .subscriptionsChanged: return "subscriptions.changed"
        case .memory: return "memory"
        case .tree: return "tree"
        case .voices: return "voices"
        case .settings: return "settings"
        case .agent: return "agent"
        case .message: return "message"
        case .call: return "call"
        case .callPhase: return "call.phase"
        case .callAudio: return "call.audio"
        case .callPresentation: return "call.presentation"
        case .callDemo: return "call.demo"
        case .callStopAudio: return "call.stopAudio"
        case .callMoved: return "call.moved"
        case .banner: return "banner"
        case .ack: return "ack"
        case .secretResult: return "secret.result"
        case .agentResult: return "agent.result"
        case .agentRemoved: return "agent.removed"
        case .archived: return "archived"
        case .ping: return "ping"
        case .version: return "version"
        case .unknown(let type): return type
        }
    }

    public static func decode(_ text: String) -> ServerFrame? {
        decode(Data(text.utf8))
    }

    public static func decode(_ data: Data) -> ServerFrame? {
        timed(data)?.frame
    }

    static func timed(_ data: Data) -> (frame: ServerFrame, at: String?)? {
        guard let raw = try? JSONDecoder().decode(RawFrame.self, from: data) else { return nil }
        return (raw.frame, raw.at)
    }
}

private struct RawFrame: Decodable {
    let frame: ServerFrame
    let at: String?

    enum Keys: String, CodingKey {
        case t, agents, messages, voices, agent, message, call, callId, phase, seq, mime, kind, item, floorVersion, speaker, level, text, clientId, error, web, speechRate, sleep, nonce, messageId, ok, inbox, items, memory, agentId, archived, newAgent, usage, meters, tree, todos, at, sums
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let type = c.lenient(String.self, .t) ?? ""
        at = c.lenient(String.self, .at)
        if type == "subscriptions.result", let nonce = c.lenient(String.self, .nonce), !nonce.isEmpty {
            if c.lenient(Bool.self, .ok) == true, let view = try? Subscriptions(from: decoder) {
                frame = .subscriptionsResult(nonce: nonce, result: .loaded(view))
            } else {
                let error = c.lenient(String.self, .error) ?? "Crew could not confirm the settings. Refresh to check."
                frame = .subscriptionsResult(nonce: nonce, result: .failed(error))
            }
            return
        }
        if type == "call.demo" {
            frame = .callDemo(try LocalDemoMessage(from: decoder))
            return
        }
        if type == "call.presentation" {
            frame = .callPresentation(try PresentationFrame(from: decoder))
            return
        }
        frame = RawFrame.parse(type, c) ?? .unknown(type: type)
    }

    static func parse(_ type: String, _ c: KeyedDecodingContainer<Keys>) -> ServerFrame? {
        switch type {
        case "snapshot":
            let agents = (c.lenient([Lossy<AgentView>].self, .agents) ?? []).compactMap(\.value)
            let lists = c.lenient([String: [Lossy<Message>]].self, .messages) ?? [:]
            var messages: [String: [Message]] = [:]
            for (agentId, list) in lists {
                messages[agentId] = list.compactMap(\.value)
            }
            let inbox = c.lenient([Lossy<InboxItem>].self, .inbox).map { $0.compactMap(\.value) }
            let archived = c.lenient([Lossy<ArchivedAgent>].self, .archived).map { $0.compactMap(\.value) }
            let usage = c.lenient([Lossy<UsageMeter>].self, .usage).map { $0.compactMap(\.value) }
            let todos = c.lenient([Lossy<TodoItem>].self, .todos).map { $0.compactMap(\.value) }
            return .snapshot(agents: agents, messages: messages, speechRate: SpeechRate.clamp(c.lenient(Double.self, .speechRate)), sleep: c.lenient(SleepState.self, .sleep), inbox: inbox, archived: archived, newAgent: c.lenient(NewAgentInfo.self, .newAgent), usage: usage, todos: todos)
        case "resume":
            guard let changes = parse("snapshot", c), let sums = c.lenient([String: HistorySum].self, .sums) else { return nil }
            return .resume(changes: changes, sums: sums)
        case "sleep":
            return .sleep(c.lenient(SleepState.self, .sleep))
        case "inbox":
            return c.lenient([Lossy<InboxItem>].self, .items).map { .inbox($0.compactMap(\.value)) }
        case "todos":
            return c.lenient([Lossy<TodoItem>].self, .items).map { .todos($0.compactMap(\.value)) }
        case "subscriptions.changed":
            return .subscriptionsChanged
        case "usage":
            return c.lenient([Lossy<UsageMeter>].self, .meters).map { .usage($0.compactMap(\.value)) }
        case "memory":
            var view = c.lenient(MemoryView.self, .memory)
            let named = c.lenient(String.self, .agentId) ?? ""
            let agentId = named.isEmpty ? (view?.agentId ?? "") : named
            guard !agentId.isEmpty else { return nil }
            if view?.agentId.isEmpty == true { view?.agentId = agentId }
            return .memory(agentId: agentId, view: view)
        case "tree":
            return c.lenient(FlockTree.self, .tree).map { .tree($0) }
        case "voices":
            return .voices((c.lenient([Lossy<VoiceView>].self, .voices) ?? []).compactMap(\.value))
        case "settings":
            return .settings(speechRate: SpeechRate.clamp(c.lenient(Double.self, .speechRate)))
        case "agent":
            return c.lenient(AgentView.self, .agent).map { .agent($0) }
        case "message":
            return c.lenient(Message.self, .message).map { .message($0) }
        case "call":
            return c.lenient(CallView.self, .call).map { .call($0) }
        case "call.phase":
            guard let callId = c.lenient(String.self, .callId), let phase = c.lenient(CallPhase.self, .phase) else { return nil }
            return .callPhase(callId: callId, phase: phase)
        case "call.audio":
            guard let callId = c.lenient(String.self, .callId) else { return nil }
            let header = CallAudioHeader(
                callId: callId,
                seq: c.lenient(Int.self, .seq) ?? 0,
                mime: c.lenient(String.self, .mime) ?? "audio/mpeg",
                kind: c.lenient(String.self, .kind),
                item: c.lenient(Int.self, .item),
                floorVersion: c.lenient(Int.self, .floorVersion),
                speaker: c.lenient(RoomSeat.self, .speaker)
            )
            return .callAudio(header)
        case "call.stopAudio":
            return c.lenient(String.self, .callId).map { .callStopAudio(callId: $0) }
        case "call.moved":
            return c.lenient(String.self, .callId).map { .callMoved(callId: $0) }
        case "banner":
            return .banner(level: c.lenient(BannerLevel.self, .level) ?? .info, text: c.lenient(String.self, .text) ?? "")
        case "ack":
            guard let clientId = c.lenient(String.self, .clientId) else { return nil }
            let error = c.lenient(String.self, .error)
            return .ack(clientId: clientId, callId: c.lenient(String.self, .callId), error: (error?.isEmpty ?? true) ? nil : error)
        case "secret.result":
            guard let nonce = c.lenient(String.self, .nonce), !nonce.isEmpty else { return nil }
            let error = c.lenient(String.self, .error)
            return .secretResult(nonce: nonce, messageId: c.lenient(Int.self, .messageId), ok: c.lenient(Bool.self, .ok) ?? false, error: (error?.isEmpty ?? true) ? nil : error)
        case "agent.result":
            guard let nonce = c.lenient(String.self, .nonce), !nonce.isEmpty else { return nil }
            let error = c.lenient(String.self, .error)
            let agentId = c.lenient(String.self, .agentId)
            return .agentResult(nonce: nonce, ok: c.lenient(Bool.self, .ok) ?? false, agentId: (agentId?.isEmpty ?? true) ? nil : agentId, error: (error?.isEmpty ?? true) ? nil : error)
        case "agent.removed":
            guard let agentId = c.lenient(String.self, .agentId), !agentId.isEmpty else { return nil }
            return .agentRemoved(agentId: agentId)
        case "archived":
            return c.lenient([Lossy<ArchivedAgent>].self, .archived).map { .archived($0.compactMap(\.value)) }
        case "ping":
            return .ping
        case "version":
            return .version(web: c.lenient(String.self, .web) ?? "")
        default:
            return nil
        }
    }
}

public struct DeviceRegistration: Hashable, Sendable {
    public var deviceId: String
    public var platform: String
    public var env: String
    public var bundleId: String
    public var apnsToken: String?
    public var voipToken: String?
    public var appVersion: String?
    public var liveActivityToken: String?
    public var liveActivities: Bool?

    public init(deviceId: String, env: String, bundleId: String, apnsToken: String? = nil, voipToken: String? = nil, appVersion: String? = nil, liveActivityToken: String? = nil, liveActivities: Bool? = nil, platform: String = "ios") {
        self.deviceId = deviceId
        self.platform = platform
        self.env = env
        self.bundleId = bundleId
        self.apnsToken = apnsToken
        self.voipToken = voipToken
        self.appVersion = appVersion
        self.liveActivityToken = liveActivityToken
        self.liveActivities = liveActivities
    }
}

public struct SecretValue: Hashable, Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    let text: String

    public init(_ text: String) {
        self.text = text
    }

    public var description: String { "<hidden>" }
    public var debugDescription: String { "<hidden>" }
    public var customMirror: Mirror { Mirror(self, children: [:]) }
}

public enum SecretAnswer: Hashable, Sendable {
    case save(SecretValue)
    case decline

    public var wire: String {
        switch self {
        case .save: return "save"
        case .decline: return "decline"
        }
    }
}

extension PhraseSound {
    var json: JSONValue {
        let rounded = { (value: Double) in JSONValue.number((value * 100).rounded() / 100) }
        var object: [String: JSONValue] = ["background": rounded(background), "voices": rounded(voices), "voiced": .bool(voiced)]
        if let level { object["level"] = rounded(level) }
        if let usual { object["usual"] = rounded(usual) }
        return .object(object)
    }
}

public enum SwitchTarget: Hashable, Sendable {
    case agent(String)
    case server(String, agentId: String?)
    case thread(String)

    public var json: JSONValue {
        switch self {
        case .agent(let agentId):
            return ["agentId": .string(agentId)]
        case .server(let environment, let agentId):
            guard let agentId else { return ["environment": .string(environment)] }
            return ["environment": .string(environment), "agentId": .string(agentId)]
        case .thread(let threadId):
            return ["threadId": .string(threadId)]
        }
    }
}

public enum ClientFrame: Hashable, Sendable {
    case send(agentId: String, text: String, clientId: String, replyTo: Int? = nil, attachments: [String] = [])
    case answer(agentId: String, questionId: String, value: String, clientId: String)
    case voiceMessage(agentId: String, mime: String, clientId: String, questionId: String?, replyTo: Int? = nil, attachments: [String] = [])
    case callStart(agentId: String, clientId: String?, ticket: String? = nil, participants: [SwitchTarget] = [])
    case callAccept(callId: String)
    case callDecline(callId: String)
    case callEnd(callId: String)
    case callUtterance(callId: String, mime: String, stream: String? = nil, sound: PhraseSound? = nil)
    case callStream(callId: String, stream: String, floorVersion: Int? = nil)
    case callBargeIn(callId: String)
    case callHearing(callId: String)
    case callMuted(callId: String)
    case callQuiet(callId: String, stream: String?)
    case meetingSpeech(callId: String, stream: String, bargeIn: Bool)
    case meetingUtterance(callId: String, stream: String, floorVersion: Int, sound: PhraseSound? = nil)
    case callDiag(agentId: String, callId: String, event: String, detail: String)
    case callSwitch(callId: String, to: SwitchTarget, clientId: String)
    case callDrawingSelection(callId: String, floorVersion: Int, id: String, rev: Int, selection: LiveDrawing.Selection?)
    case callPresent(callId: String, floorVersion: Int, id: String?, action: PresentationAction)
    case localDemo(callId: String, floorVersion: Int, id: String, data: LocalDemoData)
    case demoInput(callId: String, floorVersion: Int, id: String, epoch: Int, input: DemoInput)
    case read(agentId: String)
    case pong
    case alive
    case snapshotGet(why: String)
    case agentVoice(agentId: String, voiceId: String)
    case deviceRegister(DeviceRegistration)
    case presence(visible: Bool, agentId: String?, why: String? = nil)
    case diag(agentId: String?, event: String, detail: String)
    case appDiag(AppDiagEvent)
    case settingsSpeechRate(rate: Double)
    case agentProfile(agentId: String, alias: String?, persona: String?)
    case agendaDone(agentId: String, itemId: String)
    case scheduleCancel(agentId: String, itemId: String)
    case agentPin(agentId: String, pinned: Bool)
    case sleepSet(on: Bool)
    case secretAnswer(agentId: String, messageId: Int, answer: SecretAnswer, nonce: String)
    case memoryGet(agentId: String?)
    case treeWatch(on: Bool)
    case inboxRefresh
    case usageRefresh
    case subscriptions(nonce: String, request: SubscriptionRequest)
    case todoAdd(title: String, clientId: String? = nil)
    case todoSet(id: String, done: Bool?, title: String?)
    case todoRemove(id: String)
    case memoryFix(agentId: String, itemId: String, action: MemoryFixAction, text: String?, clientId: String)
    case agentCreate(nonce: String, name: String, look: Look, area: String, persona: String?, threadUrl: String? = nil)
    case agentLook(nonce: String, agentId: String, look: Look)
    case agentArchive(nonce: String, agentId: String)
    case agentRestore(nonce: String, agentId: String)

    public var clientId: String? {
        switch self {
        case .send(_, _, let clientId, _, _): return clientId
        case .answer(_, _, _, let clientId): return clientId
        case .voiceMessage(_, _, let clientId, _, _, _): return clientId
        case .callStart(_, let clientId, _, _): return clientId
        case .callSwitch(_, _, let clientId): return clientId
        case .memoryFix(_, _, _, _, let clientId): return clientId
        case .todoAdd(_, let clientId): return clientId
        default: return nil
        }
    }

    public var replyTo: Int? {
        switch self {
        case .send(_, _, _, let replyTo, _): return replyTo
        case .voiceMessage(_, _, _, let questionId, let replyTo, _): return questionId == nil ? replyTo : nil
        default: return nil
        }
    }

    public var attachments: [String] {
        switch self {
        case .send(_, _, _, _, let attachments): return attachments
        case .voiceMessage(_, _, _, let questionId, _, let attachments): return questionId == nil ? attachments : []
        default: return []
        }
    }

    public func with(clientId: String) -> ClientFrame {
        switch self {
        case .send(let agentId, let text, _, let replyTo, let attachments): return .send(agentId: agentId, text: text, clientId: clientId, replyTo: replyTo, attachments: attachments)
        case .answer(let agentId, let questionId, let value, _): return .answer(agentId: agentId, questionId: questionId, value: value, clientId: clientId)
        case .voiceMessage(let agentId, let mime, _, let questionId, let replyTo, let attachments): return .voiceMessage(agentId: agentId, mime: mime, clientId: clientId, questionId: questionId, replyTo: replyTo, attachments: attachments)
        case .callStart(let agentId, _, let ticket, let participants): return .callStart(agentId: agentId, clientId: clientId, ticket: ticket, participants: participants)
        case .callSwitch(let callId, let to, _): return .callSwitch(callId: callId, to: to, clientId: clientId)
        case .memoryFix(let agentId, let itemId, let action, let text, _): return .memoryFix(agentId: agentId, itemId: itemId, action: action, text: text, clientId: clientId)
        case .todoAdd(let title, _): return .todoAdd(title: title, clientId: clientId)
        default: return self
        }
    }

    public var json: JSONValue {
        switch self {
        case .send(let agentId, let text, let clientId, let replyTo, let attachments):
            var object: [String: JSONValue] = ["t": "send", "agentId": .string(agentId), "text": .string(text), "clientId": .string(clientId)]
            if let replyTo { object["replyTo"] = .number(Double(replyTo)) }
            if !attachments.isEmpty { object["attachments"] = .array(attachments.map { .string($0) }) }
            return .object(object)
        case .answer(let agentId, let questionId, let value, let clientId):
            return ["t": "answer", "agentId": .string(agentId), "questionId": .string(questionId), "value": .string(value), "clientId": .string(clientId)]
        case .voiceMessage(let agentId, let mime, let clientId, let questionId, let replyTo, let attachments):
            var object: [String: JSONValue] = ["t": "voice.message", "agentId": .string(agentId), "mime": .string(mime), "clientId": .string(clientId)]
            if let questionId { object["questionId"] = .string(questionId) }
            if let replyTo, questionId == nil { object["replyTo"] = .number(Double(replyTo)) }
            if !attachments.isEmpty, questionId == nil { object["attachments"] = .array(attachments.map { .string($0) }) }
            return .object(object)
        case .callStart(let agentId, let clientId, let ticket, let participants):
            var object: [String: JSONValue] = ["t": "call.start", "agentId": .string(agentId), "meeting": .bool(true)]
            if let clientId { object["clientId"] = .string(clientId) }
            if let ticket { object["ticket"] = .string(ticket) }
            if !participants.isEmpty { object["participants"] = .array(participants.map(\.json)) }
            return .object(object)
        case .callAccept(let callId):
            return ["t": "call.accept", "callId": .string(callId), "meeting": .bool(true)]
        case .callDecline(let callId):
            return ["t": "call.decline", "callId": .string(callId)]
        case .callEnd(let callId):
            return ["t": "call.end", "callId": .string(callId)]
        case .callUtterance(let callId, let mime, let stream, let sound):
            var object: [String: JSONValue] = ["t": "call.utterance", "callId": .string(callId), "mime": .string(mime)]
            if let stream { object["stream"] = .string(stream) }
            if let sound { object["sound"] = sound.json }
            return .object(object)
        case .callStream(let callId, let stream, let version):
            var object: [String: JSONValue] = ["t": "call.stream", "callId": .string(callId), "stream": .string(stream)]
            if let version { object["floorVersion"] = .number(Double(version)) }
            return .object(object)
        case .callBargeIn(let callId):
            return ["t": "call.bargein", "callId": .string(callId)]
        case .meetingUtterance(let callId, let stream, let version, let sound):
            var object: [String: JSONValue] = ["t": "call.utterance", "callId": .string(callId), "stream": .string(stream), "mime": "audio/wav", "floorVersion": .number(Double(version))]
            if let sound { object["sound"] = sound.json }
            return .object(object)
        case .meetingSpeech(let callId, let stream, let bargeIn):
            return ["t": .string(bargeIn ? "call.bargein" : "call.hearing"), "callId": .string(callId), "stream": .string(stream)]
        case .callQuiet(let callId, let stream):
            var object: [String: JSONValue] = ["t": "call.quiet", "callId": .string(callId)]
            if let stream { object["stream"] = .string(stream) }
            return .object(object)
        case .callHearing(let callId):
            return ["t": "call.hearing", "callId": .string(callId)]
        case .callMuted(let callId):
            return ["t": "call.muted", "callId": .string(callId)]
        case .callDiag(let agentId, let callId, let event, let detail):
            return ["t": "call.diag", "agentId": .string(agentId), "callId": .string(callId), "event": .string(event), "detail": .string(detail)]
        case .callSwitch(let callId, let to, let clientId):
            return ["t": "call.switch", "callId": .string(callId), "to": to.json, "clientId": .string(clientId)]
        case .callDrawingSelection(let callId, let floorVersion, let id, let rev, let selection):
            return ["t": "call.present", "action": "select", "callId": .string(callId),
                    "floorVersion": .number(Double(floorVersion)), "id": .string(id), "rev": .number(Double(rev)),
                    "layer": JSONValue(selection?.layer), "object": selection.map { .number(Double($0.object)) } ?? .null]
        case .callPresent(let callId, let floorVersion, let id, let action):
            var object: [String: JSONValue] = ["t": "call.present", "callId": .string(callId), "floorVersion": .number(Double(floorVersion)), "action": .string(action.rawValue)]
            if let id { object["id"] = .string(id) }
            if action == .sync { object["localDemo"] = 1 }
            if action == .resume { object["interactive"] = true }
            return .object(object)
        case .localDemo(let callId, let floorVersion, let id, let data):
            return ["t": "call.present", "callId": .string(callId), "floorVersion": .number(Double(floorVersion)),
                    "id": .string(id), "action": "local", "data": data.value]
        case .demoInput(let callId, let floorVersion, let id, let epoch, let input):
            return ["t": "call.present", "callId": .string(callId), "floorVersion": .number(Double(floorVersion)),
                    "id": .string(id), "action": "demo", "input": input.json(epoch: epoch)]
        case .read(let agentId):
            return ["t": "read", "agentId": .string(agentId)]
        case .pong:
            return ["t": "pong"]
        case .alive:
            return ["t": "alive"]
        case .snapshotGet(let why):
            return ["t": "snapshot.get", "why": .string(why)]
        case .agentVoice(let agentId, let voiceId):
            return ["t": "agent.voice", "agentId": .string(agentId), "voiceId": .string(voiceId)]
        case .deviceRegister(let device):
            var object: [String: JSONValue] = [
                "t": "device.register",
                "deviceId": .string(device.deviceId),
                "platform": .string(device.platform),
                "env": .string(device.env),
                "bundleId": .string(device.bundleId),
            ]
            if let token = device.apnsToken { object["apnsToken"] = .string(token) }
            if let token = device.voipToken { object["voipToken"] = .string(token) }
            if let version = device.appVersion { object["appVersion"] = .string(version) }
            if let token = device.liveActivityToken { object["liveActivityToken"] = .string(token) }
            if let enabled = device.liveActivities { object["liveActivities"] = .bool(enabled) }
            return .object(object)
        case .presence(let visible, let agentId, let why):
            var object: [String: JSONValue] = ["t": "presence", "visible": .bool(visible), "agentId": JSONValue(agentId)]
            if !visible, let why { object["why"] = .string(why) }
            return .object(object)
        case .diag(let agentId, let event, let detail):
            return ["t": "diag", "agentId": JSONValue(agentId), "event": .string(event), "detail": .string(detail)]
        case .appDiag(let event):
            return ["t": "app.diag", "app": .string(event.app), "build": .string(event.build), "launch": .string(event.launch), "seq": .number(Double(event.seq)), "at": .number(event.at), "event": .string(event.event), "detail": .string(event.detail)]
        case .settingsSpeechRate(let rate):
            return ["t": "settings.speechRate", "rate": .number(rate)]
        case .agentProfile(let agentId, let alias, let persona):
            return ["t": "agent.profile", "agentId": .string(agentId), "alias": JSONValue(alias), "persona": JSONValue(persona)]
        case .agendaDone(let agentId, let itemId):
            return ["t": "agenda.done", "agentId": .string(agentId), "itemId": .string(itemId)]
        case .scheduleCancel(let agentId, let itemId):
            return ["t": "schedule.cancel", "agentId": .string(agentId), "itemId": .string(itemId)]
        case .agentPin(let agentId, let pinned):
            return ["t": "agent.pin", "agentId": .string(agentId), "pinned": .bool(pinned)]
        case .sleepSet(let on):
            return ["t": "sleep.set", "on": .bool(on)]
        case .secretAnswer(let agentId, let messageId, let answer, let nonce):
            var object: [String: JSONValue] = ["t": "secret.answer", "agentId": .string(agentId), "messageId": .number(Double(messageId)), "answer": .string(answer.wire), "nonce": .string(nonce)]
            if case .save(let secret) = answer { object["secret"] = .string(secret.text) }
            return .object(object)
        case .memoryGet(let agentId):
            return ["t": "memory.get", "agentId": JSONValue(agentId)]
        case .treeWatch(let on):
            return ["t": "tree.watch", "on": .bool(on)]
        case .inboxRefresh:
            return ["t": "inbox.refresh"]
        case .subscriptions(let nonce, let request):
            return request.json(nonce: nonce)
        case .usageRefresh:
            return ["t": "usage.refresh"]
        case .todoAdd(let title, let clientId):
            var object: [String: JSONValue] = ["t": "todo.add", "title": .string(title)]
            if let clientId { object["clientId"] = .string(clientId) }
            return .object(object)
        case .todoSet(let id, let done, let title):
            var object: [String: JSONValue] = ["t": "todo.set", "id": .string(id)]
            if let done { object["done"] = .bool(done) }
            if let title { object["title"] = .string(title) }
            return .object(object)
        case .todoRemove(let id):
            return ["t": "todo.remove", "id": .string(id)]
        case .memoryFix(let agentId, let itemId, let action, let text, let clientId):
            var object: [String: JSONValue] = ["t": "memory.fix", "clientId": .string(clientId), "agentId": .string(agentId), "itemId": .string(itemId), "action": .string(action.rawValue)]
            if action == .correct, let text { object["text"] = .string(text) }
            return .object(object)
        case .agentCreate(let nonce, let name, let look, let area, let persona, let threadUrl):
            var object: [String: JSONValue] = ["t": "agent.create", "nonce": .string(nonce), "name": .string(name), "look": look.json, "area": .string(area), "persona": JSONValue(persona)]
            if let threadUrl { object["threadUrl"] = .string(threadUrl) }
            return .object(object)
        case .agentLook(let nonce, let agentId, let look):
            return ["t": "agent.look", "nonce": .string(nonce), "agentId": .string(agentId), "look": look.json]
        case .agentArchive(let nonce, let agentId):
            return ["t": "agent.archive", "nonce": .string(nonce), "agentId": .string(agentId)]
        case .agentRestore(let nonce, let agentId):
            return ["t": "agent.restore", "nonce": .string(nonce), "agentId": .string(agentId)]
        }
    }

    public func encoded() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(json), let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }
}
