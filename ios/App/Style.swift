import SwiftUI
import UIKit
import CrewKit

enum Palette {
    static let accent: Color = Color.accentColor
    static let attention: Color = Color.orange
    static let andreiBubble: Color = Color.accentColor.opacity(0.16)
    static let agentBubble: Color = Color(uiColor: .secondarySystemGroupedBackground)
    static let chatBackground: Color = Color(uiColor: .systemGroupedBackground)
    static let pill: Color = Color(uiColor: .tertiarySystemFill)
    static let avatar: Color = Color(uiColor: .systemGray2)
    static let quietBadge: Color = Color(uiColor: .systemGray3)

    static func dot(_ dot: StatusDot) -> Color {
        switch dot {
        case .wait: return Color.orange
        case .work, .call: return Color.green
        case .quiet: return Color(uiColor: .systemGray)
        case .refresh: return Color.purple
        case .error: return Color.red
        }
    }
}

enum TimeText {
    static func short(_ date: Date?) -> String {
        guard let date else { return "" }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) {
            return date.formatted(date: .omitted, time: .shortened)
        }
        if calendar.isDateInYesterday(date) {
            return "Yesterday"
        }
        return date.formatted(date: .abbreviated, time: .omitted)
    }

    static func clock(_ date: Date?) -> String {
        guard let date else { return "" }
        return date.formatted(date: .omitted, time: .shortened)
    }

    static func duration(from start: String, to end: String?) -> String? {
        guard let startDate = CrewDate.parse(start), let end, let endDate = CrewDate.parse(end) else { return nil }
        let seconds = max(0, Int(endDate.timeIntervalSince(startDate)))
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

enum Markdown {
    static func attributed(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        if let parsed = try? AttributedString(markdown: text, options: options) {
            return parsed
        }
        return AttributedString(text)
    }
}
