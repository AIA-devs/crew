import Foundation

public struct Ringback: Hashable, Sendable {
    public struct PickUp: Hashable, Sendable {
        public var toneEnd: TimeInterval
        public var cut: Bool
        public var stopAt: TimeInterval
        public var clickAt: TimeInterval
        public var resumeAt: TimeInterval
    }

    public static let cycleSeconds: Double = Tones.ringbackSeconds + Tones.ringbackPauseSeconds
    public static let gapSeconds: Double = Tones.pickupAt - Tones.ringbackSeconds
    public static let cutSeconds: Double = 0.05
    public static let fadeSeconds: Double = 0.04
    public static let renderMargin: Double = 0.03
    public static let resumeSeconds: Double = 0.1
    public static let maxSeconds: TimeInterval = 150

    public let startedAt: TimeInterval

    public init(startedAt: TimeInterval) {
        self.startedAt = startedAt
    }

    public func sounding(at time: TimeInterval) -> Bool {
        guard time >= startedAt else { return false }
        return (time - startedAt).truncatingRemainder(dividingBy: Ringback.cycleSeconds) < Tones.ringbackSeconds
    }

    public func pickUp(now: TimeInterval) -> PickUp {
        let firstEnd: TimeInterval = startedAt + Tones.ringbackSeconds
        let toneEnd: TimeInterval
        let cut: Bool
        let stopAt: TimeInterval
        if now < firstEnd {
            toneEnd = firstEnd
            cut = false
            stopAt = firstEnd + Ringback.renderMargin
        } else if sounding(at: now) {
            toneEnd = now + Ringback.cutSeconds
            cut = true
            stopAt = toneEnd
        } else {
            toneEnd = now
            cut = false
            stopAt = now
        }
        let clickAt: TimeInterval = toneEnd + Ringback.gapSeconds
        return PickUp(toneEnd: toneEnd, cut: cut, stopAt: stopAt, clickAt: clickAt, resumeAt: clickAt + Tones.clickSeconds + Ringback.resumeSeconds)
    }
}
