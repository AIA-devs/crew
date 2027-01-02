import Foundation

public enum ConnectionStatus: String, Hashable, Sendable {
    case connecting
    case open
    case offline
}

public struct Banner: Hashable, Sendable {
    public var level: BannerLevel
    public var text: String

    public init(level: BannerLevel, text: String) {
        self.level = level
        self.text = text
    }
}

public struct CrewState: Hashable, Sendable {
    public static let maxMessages = 600

    public var connection: ConnectionStatus = .connecting {
        didSet {
            if connection != .open {
                fresh = false
                stalled = false
            }
        }
    }
    public private(set) var fresh: Bool = false
    public var stalled: Bool = false
    public var syncedAt: String?
    public var ready: Bool = false
    public var agents: [AgentView] = []
    public var voices: [VoiceView] = []
    public var messages: [String: [Message]] = [:]
    public var calls: [String: CallView] = [:]
    public var phases: [String: CallPhase] = [:]
    public var banner: Banner?
    public var webVersion: String?
    public var speechRate: Double = SpeechRate.min
    public var sleep: SleepState?
    public var inbox: [InboxItem] = []
    public var todos: [TodoItem] = []
    public var usage: [UsageMeter] = []
    public private(set) var subscriptionsVersion = 0
    public var memory: [String: MemoryView] = [:]
    public var memoryMissing: Set<String> = []
    public var tree: FlockTree?
    public var archived: [ArchivedAgent] = []
    public var newAgent: NewAgentInfo?
    public private(set) var snapshotCount: Int = 0
    public private(set) var historyStart: [String: Int] = [:]

    public init() {}

    public func agent(_ id: String) -> AgentView? {
        agents.first { $0.id == id }
    }

    public func messages(for agentId: String) -> [Message] {
        messages[agentId] ?? []
    }

    public func isAnswered(agentId: String, questionId: String) -> Bool {
        messages(for: agentId).contains { $0.kind == .question && $0.questionId == questionId && $0.question?.isOpen == false }
    }

    public var totalAttention: Int {
        agents.reduce(0) { $0 + $1.attention }
    }

    public mutating func apply(_ frame: ServerFrame) {
        switch frame {
        case .snapshot(let agents, let lists, let rate, let sleep, let inbox, let archived, let newAgent, let usage, let todos):
            var sortedLists: [String: [Message]] = [:]
            var calls: [String: CallView] = [:]
            var starts: [String: Int] = [:]
            for (agentId, list) in lists {
                var seen = Set<Int>()
                var unique: [Message] = []
                for message in list.sorted(by: { $0.id < $1.id }) where !seen.contains(message.id) {
                    seen.insert(message.id)
                    unique.append(message)
                }
                unique = CrewState.keepingEarlier(messages[agentId] ?? [], before: unique)
                if unique.count > CrewState.maxMessages {
                    unique.removeFirst(unique.count - CrewState.maxMessages)
                }
                sortedLists[agentId] = unique
                starts[agentId] = CrewState.start(historyStart[agentId], in: unique)
                for message in unique {
                    if let call = message.call {
                        calls[call.id] = call.keeping(calls[call.id] ?? self.calls[call.id], fromHistory: true)
                    }
                }
            }
            self.agents = AgentOrder.sorted(agents)
            self.messages = sortedLists
            self.historyStart = starts
            self.calls = calls
            self.phases = [:]
            self.ready = true
            snapshotCount += 1
            fresh = true
            if let rate { speechRate = SpeechRate.clamp(rate) }
            self.sleep = sleep
            self.inbox = inbox ?? []
            self.archived = archived ?? []
            self.newAgent = newAgent
            self.usage = usage ?? []
            self.todos = todos ?? []
        case .archived(let list):
            archived = list
        case .agentRemoved(let agentId):
            remove(agentId: agentId)
        case .sleep(let sleep):
            self.sleep = sleep
        case .inbox(let items):
            inbox = items
        case .todos(let items):
            todos = items
        case .subscriptionsChanged:
            subscriptionsVersion += 1
        case .usage(let meters):
            usage = meters
        case .memory(let agentId, let view):
            if let view {
                memory[agentId] = view
                memoryMissing.remove(agentId)
            } else {
                memory[agentId] = nil
                memoryMissing.insert(agentId)
            }
        case .tree(let tree):
            self.tree = tree
        case .voices(let voices):
            self.voices = voices
        case .settings(let rate):
            speechRate = SpeechRate.clamp(rate)
        case .agent(let agent):
            if let index = agents.firstIndex(where: { $0.id == agent.id }) {
                agents[index] = agent
            } else {
                agents.append(agent)
            }
            agents = AgentOrder.sorted(agents)
        case .message(let message):
            upsert(message)
        case .call(let call):
            updateCall(call)
        case .callPhase(let callId, let phase):
            phases[callId] = phase
        case .banner(let level, let text):
            banner = text.isEmpty ? nil : Banner(level: level, text: text)
        case .version(let web):
            webVersion = web
        case .callAudio, .callPresentation, .callDemo, .callStopAudio, .callMoved, .ack, .secretResult, .agentResult, .subscriptionsResult, .ping, .resume, .unknown:
            break
        }
    }

    public mutating func apply(_ frame: ServerFrame, refresh: Bool) {
        guard refresh, case .snapshot = frame else {
            apply(frame)
            return
        }
        let held: [String: CallPhase] = phases
        let previous = calls
        apply(frame)
        phases = held.filter { (entry: (key: String, value: CallPhase)) -> Bool in
            calls[entry.key]?.isLive == true && calls[entry.key]?.floor?.floorVersion == previous[entry.key]?.floor?.floorVersion
        }
    }

    private mutating func updateCall(_ call: CallView, fromHistory: Bool = false) {
        let previous = calls[call.id]
        let current = call.keeping(previous, fromHistory: fromHistory)
        if let version = previous?.floor?.floorVersion, current.floor?.floorVersion != version { phases[call.id] = .listening }
        calls[call.id] = current
    }

    public mutating func awaitFullHistory() {
        fresh = false
        syncedAt = nil
    }

    public mutating func remove(agentId: String) {
        agents.removeAll { $0.id == agentId }
        messages[agentId] = nil
        historyStart[agentId] = nil
        memory[agentId] = nil
        memoryMissing.remove(agentId)
        for (id, call) in calls where call.agentId == agentId {
            calls[id] = nil
            phases[id] = nil
        }
        inbox.removeAll { $0.agentId == agentId }
    }

    static func keepingEarlier(_ held: [Message], before fresh: [Message]) -> [Message] {
        guard let first = fresh.first, held.contains(where: { $0.id == first.id }) else { return fresh }
        return held.filter { $0.id < first.id } + fresh
    }

    private static func start(_ held: Int?, in list: [Message]) -> Int? {
        if let held, list.contains(where: { $0.id == held }) { return held }
        return list.first?.id
    }

    @discardableResult
    public mutating func upsert(_ message: Message) -> Bool {
        var list = messages[message.agentId] ?? []
        var isNew = true
        if let index = list.firstIndex(where: { $0.id == message.id }) {
            list[index] = message
            isNew = false
        } else {
            var position = list.count
            while position > 0 && list[position - 1].id > message.id {
                position -= 1
            }
            list.insert(message, at: position)
            if list.count > CrewState.maxMessages {
                list.removeFirst(list.count - CrewState.maxMessages)
            }
        }
        messages[message.agentId] = list
        historyStart[message.agentId] = CrewState.start(historyStart[message.agentId], in: list)
        if let call = message.call {
            updateCall(call, fromHistory: true)
        }
        return isNew
    }
}
