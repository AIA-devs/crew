import Foundation

public struct AnimationPlan: Hashable, Sendable {
    public var maxPixel: Int
    public var kept: [Int]

    public init(maxPixel: Int, kept: [Int]) {
        self.maxPixel = maxPixel
        self.kept = kept
    }
}

public struct AnimationTrack: Hashable, Sendable {
    public var slots: [Int]
    public var duration: Double

    public init(slots: [Int], duration: Double) {
        self.slots = slots
        self.duration = duration
    }
}

public enum AnimatedPicture {
    public static let animatedTypes: Set<String> = ["com.compuserve.gif", "public.png", "org.webmproject.webp"]
    public static let bubbleBudget: Int = 40 * 1024 * 1024
    public static let viewerBudget: Int = 120 * 1024 * 1024
    public static let tileBudget: Int = 8 * 1024 * 1024
    public static let cacheBudget: Int = 200 * 1024 * 1024
    public static let minPixel: Int = 160
    public static let shortestDelay: Double = 0.011
    public static let defaultDelay: Double = 0.1
    public static let tick: Double = 0.01
    public static let maxSlots: Int = 3000

    public static func isAnimated(type: String?, frames: Int) -> Bool {
        guard let type, frames > 1 else { return false }
        return animatedTypes.contains(type)
    }

    public static func delay(unclamped: Double?, clamped: Double?) -> Double {
        let raw: Double = [unclamped, clamped].compactMap { $0 }.first { $0.isFinite && $0 > 0 } ?? 0
        return raw < shortestDelay ? defaultDelay : raw
    }

    public static func frameBytes(width: Int, height: Int, maxPixel: Int) -> Int {
        let side: Int = max(width, height)
        guard side > 0, width > 0, height > 0 else { return 0 }
        let scale: Double = min(1, Double(maxPixel) / Double(side))
        let w: Int = max(1, Int((Double(width) * scale).rounded(.up)))
        let h: Int = max(1, Int((Double(height) * scale).rounded(.up)))
        return w * h * 4
    }

    public static func plan(frames: Int, width: Int, height: Int, maxPixel: Int, budget: Int) -> AnimationPlan {
        let side: Int = max(width, height)
        guard frames > 0, width > 0, height > 0, maxPixel > 0 else { return AnimationPlan(maxPixel: max(1, maxPixel), kept: frames > 0 ? [0] : []) }
        let target: Int = min(maxPixel, side)
        var pixel: Int = target
        if frames * frameBytes(width: width, height: height, maxPixel: pixel) > budget {
            let fit: Double = Double(side) * (Double(budget) / (Double(frames) * Double(width) * Double(height) * 4)).squareRoot()
            pixel = max(min(target, minPixel), min(target, Int(fit.rounded(.down))))
            while pixel > min(target, minPixel), frames * frameBytes(width: width, height: height, maxPixel: pixel) > budget {
                pixel -= 1
            }
        }
        let each: Int = max(1, frameBytes(width: width, height: height, maxPixel: pixel))
        let fits: Int = max(1, budget / each)
        let step: Int = frames <= fits ? 1 : Int((Double(frames) / Double(fits)).rounded(.up))
        return AnimationPlan(maxPixel: pixel, kept: Array(stride(from: 0, to: frames, by: step)))
    }

    public static func merged(delays: [Double], kept: [Int]) -> [Double] {
        kept.enumerated().map { (offset: Int, start: Int) -> Double in
            let end: Int = offset + 1 < kept.count ? kept[offset + 1] : delays.count
            guard start < end, start < delays.count else { return 0 }
            return delays[start..<min(end, delays.count)].reduce(0, +)
        }
    }

    public static func track(delays: [Double]) -> AnimationTrack {
        guard !delays.isEmpty else { return AnimationTrack(slots: [], duration: 0) }
        let ticks: [Int] = delays.map { max(1, Int(($0 / tick).rounded())) }
        let unit: Int = ticks.reduce(0) { gcd($0, $1) }
        let total: Int = ticks.reduce(0, +)
        if total / unit > maxSlots {
            return AnimationTrack(slots: Array(delays.indices), duration: Double(total) * tick)
        }
        var slots: [Int] = []
        slots.reserveCapacity(total / unit)
        for (index, count) in ticks.enumerated() {
            slots.append(contentsOf: repeatElement(index, count: count / unit))
        }
        return AnimationTrack(slots: slots, duration: Double(total) * tick)
    }

    static func gcd(_ a: Int, _ b: Int) -> Int {
        var x: Int = a
        var y: Int = b
        while y != 0 {
            (x, y) = (y, x % y)
        }
        return x
    }
}
