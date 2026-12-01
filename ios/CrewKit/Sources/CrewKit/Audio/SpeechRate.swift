import Foundation

public enum SpeechRate {
    public static let min: Double = 1
    public static let max: Double = 2
    public static let step: Double = 0.1
    public static let sendDelay: TimeInterval = 0.15

    public static func clamp(_ rate: Double?) -> Double {
        guard let rate, rate.isFinite else { return min }
        return Swift.min(max, Swift.max(min, rate))
    }

    public static func snapped(_ rate: Double) -> Double {
        let tenths: Double = (clamp(rate) * 10).rounded() / 10
        return clamp(tenths)
    }

    public static func label(_ rate: Double) -> String {
        let tenths: Double = (rate * 10).rounded() / 10
        if abs(tenths - rate) < 0.001 {
            return String(format: "%.1f×", tenths)
        }
        let hundredths: Double = (rate * 100).rounded() / 100
        return "\(hundredths)×"
    }
}
