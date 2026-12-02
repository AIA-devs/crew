import Foundation

public enum AudioTrigger: Hashable, Sendable {
    case configuration
    case route(Int)
    case mediaReset
    case foreground
    case stopped

    public var label: String {
        switch self {
        case .configuration: return "config"
        case .route(let reason): return "route:\(reason)"
        case .mediaReset: return "media-reset"
        case .foreground: return "active"
        case .stopped: return "stopped"
        }
    }
}

public enum AudioRecoveryAction: Hashable, Sendable {
    case keep
    case restart
    case rebuild(voiceProcessing: Bool)
    case giveUp

    public var label: String {
        switch self {
        case .keep: return "keep"
        case .restart: return "restart"
        case .rebuild(let voiceProcessing): return voiceProcessing ? "rebuild" : "rebuild-novp"
        case .giveUp: return "give-up"
        }
    }
}

public struct AudioRecovery: Hashable, Sendable {
    public static let settleSeconds: TimeInterval = 0.35
    public static let maxSettleSeconds: TimeInterval = 1.5
    public static let windowSeconds: TimeInterval = 10
    public static let restartsPerStep: Int = 3
    public static let lastStep: Int = 2
    public static let maxPending: Int = 16

    public private(set) var pending: [AudioTrigger] = []
    public private(set) var step: Int = 0
    public private(set) var total: Int = 0
    public private(set) var voiceProcessing: Bool = true
    private var firstAt: TimeInterval?
    private var lastAt: TimeInterval?
    private var restarts: [TimeInterval] = []
    private var rebuildNext: Bool = false

    public init() {}

    public var waiting: Bool { !pending.isEmpty }

    public var dueAt: TimeInterval? {
        guard let firstAt, let lastAt else { return nil }
        return min(lastAt + AudioRecovery.settleSeconds, firstAt + AudioRecovery.maxSettleSeconds)
    }

    public var reasons: String {
        var counts: [String: Int] = [:]
        var order: [String] = []
        for trigger in pending {
            let label = trigger.label
            if counts[label] == nil { order.append(label) }
            counts[label, default: 0] += 1
        }
        let parts: [String] = order.map { label in
            let count = counts[label] ?? 1
            return count > 1 ? "\(label)x\(count)" : label
        }
        return parts.isEmpty ? "-" : parts.joined(separator: ",")
    }

    public func recent(now: TimeInterval) -> Int {
        restarts.filter { now - $0 < AudioRecovery.windowSeconds }.count
    }

    @discardableResult
    public mutating func note(_ trigger: AudioTrigger, now: TimeInterval) -> TimeInterval {
        if pending.isEmpty { firstAt = now }
        if pending.count < AudioRecovery.maxPending { pending.append(trigger) }
        lastAt = now
        return dueAt ?? now
    }

    public func isDue(now: TimeInterval) -> Bool {
        guard let dueAt else { return false }
        return now >= dueAt
    }

    public mutating func clear() {
        pending = []
        firstAt = nil
        lastAt = nil
    }

    public mutating func check(running: Bool, formatChanged: Bool, now: TimeInterval) -> AudioRecoveryAction {
        let reset = pending.contains(.mediaReset)
        clear()
        if running && !formatChanged && !reset { return .keep }
        restarts = restarts.filter { now - $0 < AudioRecovery.windowSeconds }
        if restarts.isEmpty && step <= AudioRecovery.lastStep {
            step = 0
            rebuildNext = false
        }
        if restarts.count >= AudioRecovery.restartsPerStep { escalate() }
        return next(now: now, reset: reset)
    }

    public mutating func failed(now: TimeInterval) -> AudioRecoveryAction {
        escalate()
        return next(now: now, reset: false)
    }

    private mutating func escalate() {
        step += 1
        restarts = []
        rebuildNext = true
        if step >= AudioRecovery.lastStep { voiceProcessing = false }
    }

    private mutating func next(now: TimeInterval, reset: Bool) -> AudioRecoveryAction {
        guard step <= AudioRecovery.lastStep else { return .giveUp }
        restarts.append(now)
        total += 1
        if rebuildNext || reset {
            rebuildNext = false
            return .rebuild(voiceProcessing: voiceProcessing)
        }
        return .restart
    }
}

public struct AudioInterruption: Hashable, Sendable {
    public enum Resume: String, Hashable, Sendable {
        case now
        case whenActive
        case ignore
    }

    public static let graceSeconds: TimeInterval = 3

    public private(set) var since: TimeInterval?
    public private(set) var reason: Int?
    public private(set) var shown: Bool = false
    public private(set) var endedAt: TimeInterval?

    public init() {}

    public var interrupted: Bool { since != nil }

    public mutating func began(reason: Int?, now: TimeInterval) -> TimeInterval? {
        guard since == nil else { return nil }
        since = now
        self.reason = reason
        shown = false
        endedAt = nil
        return now + AudioInterruption.graceSeconds
    }

    public func cardDue(now: TimeInterval) -> Bool {
        guard let since, !shown, endedAt == nil else { return false }
        return now - since >= AudioInterruption.graceSeconds
    }

    public mutating func showCard() {
        guard since != nil else { return }
        shown = true
    }

    public mutating func ended(shouldResume: Bool, appActive: Bool, now: TimeInterval) -> Resume {
        guard since != nil else { return .ignore }
        endedAt = now
        if appActive || shouldResume { return .now }
        return .whenActive
    }

    public func becameActive() -> Resume {
        since == nil ? .ignore : .now
    }

    public mutating func resumeFailed(now: TimeInterval) -> Bool {
        guard let since else { return false }
        endedAt = nil
        guard !shown, now - since >= AudioInterruption.graceSeconds else { return false }
        shown = true
        return true
    }

    public func ms(now: TimeInterval) -> Int {
        guard let since else { return 0 }
        return Int(((now - since) * 1000).rounded())
    }

    public mutating func resumed() -> Bool {
        let wasShown = shown
        since = nil
        reason = nil
        shown = false
        endedAt = nil
        return wasShown
    }
}

public enum AudioFailure {
    public static let othersHoldAudio: Set<Int> = [561_017_449, 560_557_684, 561_145_187, 1_936_290_409]

    public static func problem(code: Int) -> MicProblem {
        othersHoldAudio.contains(code) ? .interrupted : .unavailable
    }

    public static func retriesWithoutVoiceProcessing(code: Int) -> Bool {
        !othersHoldAudio.contains(code)
    }

    public static func fourCC(_ code: Int) -> String? {
        guard code > 0, code <= 0x7E7E_7E7E else { return nil }
        let shifts: [Int] = [24, 16, 8, 0]
        let bytes: [UInt8] = shifts.map { UInt8((code >> $0) & 0xFF) }
        guard bytes.allSatisfy({ $0 >= 0x20 && $0 < 0x7F }) else { return nil }
        return String(decoding: bytes, as: UTF8.self)
    }

    public static func describe(domain: String, code: Int) -> String {
        guard let text = fourCC(code) else { return "\(domain):\(code)" }
        return "\(domain):\(code)'\(text)'"
    }
}
