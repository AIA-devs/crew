import SwiftUI
import UIKit
import CrewKit

extension UIColor {
    convenience init(crewHex hex: UInt32) {
        let red: CGFloat = CGFloat((hex >> 16) & 0xFF) / 255
        let green: CGFloat = CGFloat((hex >> 8) & 0xFF) / 255
        let blue: CGFloat = CGFloat(hex & 0xFF) / 255
        self.init(red: red, green: green, blue: blue, alpha: 1)
    }
}

extension Color {
    static func crew(light: UInt32, dark: UInt32) -> Color {
        let dynamic: UIColor = UIColor { (traits: UITraitCollection) -> UIColor in
            UIColor(crewHex: traits.userInterfaceStyle == .dark ? dark : light)
        }
        return Color(uiColor: dynamic)
    }
}

enum Palette {
    static let accent: Color = Color.accentColor
    static let canvas: Color = Color.crew(light: 0xF2F2EF, dark: 0x0E0E10)
    static let surface: Color = Color.crew(light: 0xFFFFFF, dark: 0x1E1E22)
    static let elevated: Color = Color.crew(light: 0xFFFFFF, dark: 0x27272C)
    static let agentBubble: Color = Color.crew(light: 0xFFFFFF, dark: 0x1F1F24)
    static let andreiBubble: Color = Color.crew(light: 0xE4E4FA, dark: 0x30305E)
    static let muted: Color = Color.crew(light: 0xEDEDEA, dark: 0x2A2A2F)
    static let border: Color = Color.crew(light: 0xE5E5E1, dark: 0x2B2B30)
    static let text: Color = Color.crew(light: 0x18181B, dark: 0xEDEDEF)
    static let text2: Color = Color.crew(light: 0x6C6C74, dark: 0xA1A1AA)
    static let text3: Color = Color.crew(light: 0x9E9EA6, dark: 0x6E6E77)
    static let attention: Color = Color.crew(light: 0xD98200, dark: 0xF5A524)
    static let work: Color = Color.crew(light: 0x1E9E57, dark: 0x3DD68C)
    static let quiet: Color = Color.crew(light: 0xA3A3AB, dark: 0x63636B)
    static let urgent: Color = Color.crew(light: 0xE5484D, dark: 0xFF6369)
    static let green: Color = Color.crew(light: 0x30A46C, dark: 0x30A46C)
    static let refresh: Color = Color.crew(light: 0x8E4EC6, dark: 0xBF7AF0)
    static let selected: Color = Color.crew(light: 0xE9E9FB, dark: 0x25254A)
    static let chatBackground: Color = canvas
    static let pill: Color = muted
    static let avatar: Color = Color.crew(light: 0x8F8F98, dark: 0x5C5C65)
    static let avatarTop: Color = Color.crew(light: 0xA9A9B1, dark: 0x74747D)
    static let quietBadge: Color = quiet

    static func dot(_ dot: StatusDot) -> Color {
        switch dot {
        case .wait: return attention
        case .work, .call: return work
        case .quiet: return quiet
        case .refresh: return refresh
        case .error: return urgent
        }
    }

    static func tone(_ tone: SubTone) -> Color {
        switch tone {
        case .wait, .warn: return attention
        case .run: return work
        case .fail: return urgent
        case .done: return green
        case .idle, .stopped, .queued: return quiet
        }
    }
}

enum TimeText {
    static func short(_ date: Date?) -> String {
        ChatDay.listTime(date, now: Date(), calendar: Calendar.current)
    }

    static func clock(_ date: Date?) -> String {
        ChatDay.clock(date, calendar: Calendar.current)
    }

    static func duration(from start: String, to end: String?) -> String? {
        guard let startDate = CrewDate.parse(start), let end, let endDate = CrewDate.parse(end) else { return nil }
        return ChatDay.duration(endDate.timeIntervalSince(startDate))
    }
}

enum RichText {
    static func attributed(_ spans: [InlineSpan]) -> AttributedString {
        var result: AttributedString = AttributedString()
        for span in spans {
            var part: AttributedString = AttributedString(span.text)
            var intent: InlinePresentationIntent = []
            if span.bold { intent.insert(.stronglyEmphasized) }
            if span.italic { intent.insert(.emphasized) }
            if span.code { intent.insert(.code) }
            if span.strike { intent.insert(.strikethrough) }
            if !intent.isEmpty {
                part.inlinePresentationIntent = intent
            }
            if let link = span.link {
                part.link = link
            }
            result.append(part)
        }
        return result
    }

    static func inline(_ text: String) -> AttributedString {
        attributed(MarkdownParser.inline(text))
    }

    static func linkified(_ text: String) -> AttributedString {
        attributed(MarkdownParser.linkify(text))
    }
}

enum Markdown {
    static func attributed(_ text: String) -> AttributedString {
        RichText.inline(text)
    }
}
