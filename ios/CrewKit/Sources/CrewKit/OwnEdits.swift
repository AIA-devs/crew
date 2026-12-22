import Foundation

public struct OwnEdits: Hashable, Sendable {
    public static let confirmWindow: TimeInterval = PendingRemovals.confirmWindow

    private struct Edit: Hashable, Sendable {
        var on: Bool
        var at: Date
    }

    private var pins: [String: Edit] = [:]
    private var sleep: Edit?

    public init() {}

    public var isEmpty: Bool { pins.isEmpty && sleep == nil }

    public mutating func pin(_ agentId: String, _ on: Bool, at now: Date) {
        pins[agentId] = Edit(on: on, at: now)
    }

    public mutating func sleep(_ on: Bool, at now: Date) {
        sleep = Edit(on: on, at: now)
    }

    public mutating func confirm(_ state: CrewState) {
        pins = pins.filter { (id: String, edit: Edit) -> Bool in state.agent(id).map { $0.isPinned != edit.on } ?? false }
        if sleep?.on == state.isAsleep { sleep = nil }
    }

    public mutating func restart(at now: Date) {
        pins = pins.mapValues { Edit(on: $0.on, at: now) }
        if let edit = sleep { sleep = Edit(on: edit.on, at: now) }
    }

    public mutating func expire(now: Date) {
        pins = pins.filter { now.timeIntervalSince($0.value.at) < OwnEdits.confirmWindow }
        if let edit = sleep, now.timeIntervalSince(edit.at) >= OwnEdits.confirmWindow { sleep = nil }
    }

    public func applied(to state: CrewState) -> CrewState {
        guard !isEmpty else { return state }
        var shown = state
        for index in shown.agents.indices {
            guard let edit = pins[shown.agents[index].id], shown.agents[index].isPinned != edit.on else { continue }
            shown.agents[index].pinnedAt = edit.on ? CrewDate.format(edit.at) : nil
        }
        shown.agents = AgentOrder.sorted(shown.agents)
        if let edit = sleep, edit.on != state.isAsleep {
            shown.sleep = edit.on ? SleepState(since: CrewDate.format(edit.at)) : nil
        }
        return shown
    }
}
