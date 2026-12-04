public enum SheetKind: Sendable {
    case form
    case document
    case compact
}

public struct SheetSize: Equatable, Sendable {
    public let width: Double
    public let height: Double

    public init(width: Double, height: Double) {
        self.width = width
        self.height = height
    }

    struct Rule {
        let widthShare: Double
        let widthFloor: Double
        let widthCap: Double
        let heightShare: Double
        let heightFloor: Double
        let heightCap: Double
    }

    static let sideMargin: Double = 40
    static let topMargin: Double = 24

    static func rule(_ kind: SheetKind) -> Rule {
        switch kind {
        case .form:
            return Rule(widthShare: 0.58, widthFloor: 800, widthCap: 1120, heightShare: 0.88, heightFloor: 640, heightCap: 1200)
        case .document:
            return Rule(widthShare: 0.72, widthFloor: 880, widthCap: 1500, heightShare: 0.9, heightFloor: 640, heightCap: 1400)
        case .compact:
            return Rule(widthShare: 0.46, widthFloor: 640, widthCap: 900, heightShare: 0.64, heightFloor: 520, heightCap: 840)
        }
    }

    public static func fitting(_ kind: SheetKind, windowWidth: Double, windowHeight: Double) -> SheetSize? {
        guard windowWidth > 0, windowHeight > 0 else { return nil }
        let rule: Rule = rule(kind)
        let width: Double = side(windowWidth, share: rule.widthShare, floor: rule.widthFloor, cap: rule.widthCap, margin: sideMargin)
        let height: Double = side(windowHeight, share: rule.heightShare, floor: rule.heightFloor, cap: rule.heightCap, margin: topMargin)
        return SheetSize(width: width, height: height)
    }

    static func side(_ window: Double, share: Double, floor: Double, cap: Double, margin: Double) -> Double {
        let wanted: Double = min(max(window * share, floor), cap)
        return max(0, min(wanted, window - 2 * margin)).rounded()
    }
}
