import SwiftUI
import CrewKit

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
            if span.code {
                part.backgroundColor = Palette.muted
            }
            if let link = span.link {
                part.link = link
                part.foregroundColor = Palette.accentText
                part.underlineStyle = Text.LineStyle.single
            }
            result.append(part)
        }
        return result
    }

    static func piece(_ text: String, font: Font? = nil, color: Color? = nil) -> AttributedString {
        var piece: AttributedString = AttributedString(text)
        if let font { piece.font = font }
        if let color { piece.foregroundColor = color }
        return piece
    }

    static func painted(_ text: AttributedString, _ marks: [NSRange], current: Bool) -> AttributedString {
        guard !marks.isEmpty else { return text }
        var out: AttributedString = text
        for mark in marks {
            guard let range = Range<AttributedString.Index>(mark, in: out) else { continue }
            out[range].backgroundColor = current ? Palette.foundNow : Palette.found
            if current {
                out[range].foregroundColor = Palette.onFound
            }
        }
        return out
    }

    static func inline(_ text: String, base: String? = nil) -> AttributedString {
        TextCache.shared.inline(text, base: base, linkify: false) {
            attributed(MarkdownParser.inline(text, base: base))
        }
    }

    static func linkified(_ text: String) -> AttributedString {
        TextCache.shared.inline(text, base: nil, linkify: true) {
            attributed(MarkdownParser.linkify(text))
        }
    }
}
