import Foundation

public enum UsageSeverity: String, Codable, Hashable, Sendable {
    case normal
    case warning
    case critical

    public init(lenient raw: String?) {
        self = raw.flatMap(UsageSeverity.init(rawValue:)) ?? .normal
    }
}

public struct UsageLimit: Codable, Hashable, Sendable {
    public var label: String
    public var usedPercent: Double
    public var resetsAt: String?
    public var severity: UsageSeverity

    public init(label: String, usedPercent: Double, resetsAt: String? = nil, severity: UsageSeverity = .normal) {
        self.label = label
        self.usedPercent = usedPercent
        self.resetsAt = resetsAt
        self.severity = severity
    }

    enum CodingKeys: String, CodingKey {
        case label, usedPercent, resetsAt, severity
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let used = c.lenient(Double.self, .usedPercent) else {
            throw DecodingError.dataCorruptedError(forKey: .usedPercent, in: c, debugDescription: "a limit without usedPercent")
        }
        label = c.lenient(String.self, .label) ?? ""
        usedPercent = UsageMeter.percent(used)
        resetsAt = UsageMeter.text(c.lenient(String.self, .resetsAt))
        severity = UsageSeverity(lenient: c.lenient(String.self, .severity))
    }
}

public struct UsageMeter: Codable, Hashable, Sendable, Identifiable {
    public static let claude: String = "claude"
    public static let elevenlabs: String = "elevenlabs"

    public var id: String
    public var name: String
    public var leftPercent: Double
    public var severity: UsageSeverity
    public var resetsAt: String?
    public var spent24h: Double?
    public var spentSince: String?
    public var pace: Bool
    public var limits: [UsageLimit]
    public var detail: String?
    public var checkedAt: String
    public var error: String?

    public init(id: String, name: String, leftPercent: Double, severity: UsageSeverity = .normal, resetsAt: String? = nil, spent24h: Double? = nil, spentSince: String? = nil, pace: Bool = false, limits: [UsageLimit] = [], detail: String? = nil, checkedAt: String = "", error: String? = nil) {
        self.id = id
        self.name = name
        self.leftPercent = leftPercent
        self.severity = severity
        self.resetsAt = resetsAt
        self.spent24h = spent24h
        self.spentSince = spentSince
        self.pace = pace
        self.limits = limits
        self.detail = detail
        self.checkedAt = checkedAt
        self.error = error
    }

    enum CodingKeys: String, CodingKey {
        case id, name, leftPercent, severity, resetsAt, spent24h, spentSince, pace, limits, detail, checkedAt, error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = UsageMeter.text(c.lenient(String.self, .id)) else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "a meter without an id")
        }
        guard let left = c.lenient(Double.self, .leftPercent) else {
            throw DecodingError.dataCorruptedError(forKey: .leftPercent, in: c, debugDescription: "a meter without leftPercent")
        }
        self.id = id
        name = UsageMeter.text(c.lenient(String.self, .name)) ?? id
        leftPercent = UsageMeter.percent(left)
        severity = UsageSeverity(lenient: c.lenient(String.self, .severity))
        resetsAt = UsageMeter.text(c.lenient(String.self, .resetsAt))
        spent24h = c.lenient(Double.self, .spent24h).map { max(0, $0) }
        spentSince = UsageMeter.text(c.lenient(String.self, .spentSince))
        pace = c.lenient(Bool.self, .pace) ?? false
        limits = (c.lenient([Lossy<UsageLimit>].self, .limits) ?? []).compactMap(\.value)
        detail = UsageMeter.text(c.lenient(String.self, .detail))
        checkedAt = c.lenient(String.self, .checkedAt) ?? ""
        error = UsageMeter.text(c.lenient(String.self, .error))
    }

    static func percent(_ value: Double) -> Double {
        min(100, max(0, value))
    }

    static func text(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }
}

public struct UsageLimitLine: Hashable, Sendable, Identifiable {
    public var id: Int
    public var label: String
    public var used: String
    public var resets: String?
    public var severity: UsageSeverity

    public init(id: Int, label: String, used: String, resets: String?, severity: UsageSeverity) {
        self.id = id
        self.label = label
        self.used = used
        self.resets = resets
        self.severity = severity
    }

    public var text: String {
        let usage: String = resets.map { "\(used) · \($0)" } ?? used
        return label.isEmpty ? usage : "\(label): \(usage)"
    }
}

public struct UsageDetails: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var left: String
    public var severity: UsageSeverity
    public var limits: [UsageLimitLine]
    public var spent: String
    public var pace: String?
    public var detail: String?
    public var error: String?
    public var checked: String?

    public init(id: String, name: String, left: String, severity: UsageSeverity, limits: [UsageLimitLine], spent: String, pace: String?, detail: String?, error: String?, checked: String?) {
        self.id = id
        self.name = name
        self.left = left
        self.severity = severity
        self.limits = limits
        self.spent = spent
        self.pace = pace
        self.detail = detail
        self.error = error
        self.checked = checked
    }

    public var lines: [String] {
        var lines: [String] = ["\(name): \(left)"]
        lines += limits.map(\.text)
        lines.append(spent)
        if let pace { lines.append(pace) }
        if let detail { lines.append(detail) }
        if let error { lines.append(error) }
        if let checked { lines.append(checked) }
        return lines
    }
}

public enum UsageText {
    public static let minus: String = "\u{2212}"
    public static let pace: String = "At this pace it runs out before the reset"
    public static let notKnown: String = "not known yet"
    public static let hint: String = "Shows usage details"

    public static func whole(_ value: Double) -> Int {
        Int(UsageMeter.percent(value).rounded())
    }

    public static func percent(_ meter: UsageMeter) -> String {
        "\(whole(meter.leftPercent))%"
    }

    public static func delta(_ meter: UsageMeter) -> String? {
        guard let spent = meter.spent24h else { return nil }
        let points: Int = whole(spent)
        guard points >= 1 else { return nil }
        return "\(minus)\(points)"
    }

    public static func left(_ meter: UsageMeter) -> String {
        "\(whole(meter.leftPercent))% left"
    }

    public static func used(_ percent: Double) -> String {
        "\(whole(percent))% used"
    }

    public static func since(_ meter: UsageMeter, calendar: Calendar) -> String? {
        guard let iso = meter.spentSince, let date = CrewDate.parse(iso) else { return nil }
        return ChatDay.clock(date, calendar: calendar)
    }

    public static func accessibilityLabel(_ meter: UsageMeter, calendar: Calendar) -> String {
        let head: String = "\(meter.name): \(left(meter))"
        guard let spent = meter.spent24h else { return head }
        let span: String = since(meter, calendar: calendar).map { "since \($0)" } ?? "in the last 24 hours"
        return "\(head), \(used(spent)) \(span)"
    }

    public static func spent(_ meter: UsageMeter, calendar: Calendar) -> String {
        guard let spent = meter.spent24h else { return "Last 24 h: \(notKnown)" }
        let head: String = since(meter, calendar: calendar).map { "Since \($0)" } ?? "Last 24 h"
        return "\(head): \(used(spent))"
    }

    public static func resets(_ iso: String?, now: Date, calendar: Calendar) -> String? {
        guard let iso, let date = CrewDate.parse(iso) else { return nil }
        let clock: String = ChatDay.clock(date, calendar: calendar)
        let ahead: Int = ChatDay.daysBetween(now, and: date, calendar: calendar)
        if ahead == 0 { return "resets \(clock)" }
        if ahead == 1 { return "resets tomorrow \(clock)" }
        if ahead >= 2 && ahead <= 6 {
            let weekday: Int = calendar.component(.weekday, from: date)
            return "resets \(ScheduleText.weekdays[max(0, min(6, weekday - 1))]) \(clock)"
        }
        let parts = calendar.dateComponents([.month, .day], from: date)
        let month: String = String(ChatDay.months[max(0, min(11, (parts.month ?? 1) - 1))].prefix(3))
        return "resets \(parts.day ?? 1) \(month)"
    }

    public static func ago(_ iso: String, now: Date, calendar: Calendar) -> String? {
        let short: String = ChatDay.relativeShort(iso, now: now, calendar: calendar)
        if short.isEmpty { return nil }
        if short == "now" { return "just now" }
        if short.hasSuffix(" min") || short.hasSuffix(" h") { return "\(short) ago" }
        return "on \(short)"
    }

    public static func checked(_ meter: UsageMeter, now: Date, calendar: Calendar) -> String? {
        guard let ago = ago(meter.checkedAt, now: now, calendar: calendar) else { return nil }
        return meter.error == nil ? "Checked \(ago)" : "Last checked \(ago)"
    }

    public static func details(_ meter: UsageMeter, now: Date, calendar: Calendar) -> UsageDetails {
        let limits: [UsageLimitLine] = meter.limits.enumerated().map { (index: Int, limit: UsageLimit) -> UsageLimitLine in
            UsageLimitLine(id: index, label: limit.label, used: used(limit.usedPercent), resets: resets(limit.resetsAt, now: now, calendar: calendar), severity: limit.severity)
        }
        return UsageDetails(
            id: meter.id,
            name: meter.name,
            left: left(meter),
            severity: meter.severity,
            limits: limits,
            spent: spent(meter, calendar: calendar),
            pace: meter.pace ? pace : nil,
            detail: meter.detail,
            error: meter.error,
            checked: checked(meter, now: now, calendar: calendar)
        )
    }

    public static func tooltip(_ meter: UsageMeter, now: Date, calendar: Calendar) -> String {
        details(meter, now: now, calendar: calendar).lines.joined(separator: "\n")
    }
}
