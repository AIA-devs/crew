import Foundation

public struct HistorySum: Codable, Hashable, Sendable {
    public var count: Int
    public var sum: String

    public init(count: Int, sum: String) {
        self.count = count
        self.sum = sum
    }

    public init(_ messages: some Collection<Message>) {
        var hash: UInt32 = 0x811c_9dc5
        for message in messages {
            for byte in "\(message.id):\(message.changedAt);".utf8 {
                hash = (hash ^ UInt32(byte)) &* 0x0100_0193
            }
        }
        let hex = String(hash, radix: 16)
        self.init(count: messages.count, sum: String(repeating: "0", count: 8 - hex.count) + hex)
    }
}

public enum LinkStatus: String, Hashable, Sendable {
    case live
    case updating
    case connecting
    case offline
}

extension CrewState {
    public var link: LinkStatus {
        switch connection {
        case .open: return fresh && !stalled ? .live : .updating
        case .connecting: return .connecting
        case .offline: return .offline
        }
    }

    public var isLive: Bool { link == .live }

    public func caughtUp(_ changes: ServerFrame, sums: [String: HistorySum]) -> (frame: ServerFrame, wrong: [String]) {
        guard case .snapshot(let agents, let lists, let rate, let sleep, let inbox, let archived, let newAgent, let usage, let todos) = changes else { return (changes, []) }
        var merged: [String: [Message]] = [:]
        var wrong: [String] = []
        for (agentId, changed) in lists {
            var byId: [Int: Message] = [:]
            for message in messages(for: agentId) + changed { byId[message.id] = message }
            let list = byId.values.sorted { $0.id < $1.id }
            merged[agentId] = list
            if let sum = sums[agentId], HistorySum(list.suffix(sum.count)) != sum { wrong.append(agentId) }
        }
        return (.snapshot(agents: agents, messages: merged, speechRate: rate, sleep: sleep, inbox: inbox, archived: archived, newAgent: newAgent, usage: usage, todos: todos), wrong.sorted())
    }
}
