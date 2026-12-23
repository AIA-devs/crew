import Foundation

public struct DocumentSpot: Hashable, Comparable, Sendable {
    public var part: Int
    public var offset: Int

    public init(part: Int, offset: Int) {
        self.part = part
        self.offset = offset
    }

    public static func < (one: DocumentSpot, other: DocumentSpot) -> Bool {
        one.part == other.part ? one.offset < other.offset : one.part < other.part
    }
}

public struct DocumentSpan: Hashable, Sendable {
    public var start: DocumentSpot
    public var end: DocumentSpot

    public init(_ one: DocumentSpot, _ other: DocumentSpot) {
        start = min(one, other)
        end = max(one, other)
    }

    public init(part: Int, range: NSRange) {
        start = DocumentSpot(part: part, offset: range.location)
        end = DocumentSpot(part: part, offset: range.location + range.length)
    }

    public var isEmpty: Bool {
        start == end
    }

    public func union(_ other: DocumentSpan) -> DocumentSpan {
        DocumentSpan(min(start, other.start), max(end, other.end))
    }

    public func range(in part: Int, length: Int) -> NSRange? {
        guard start.part <= part, end.part >= part else { return nil }
        let from = start.part == part ? min(start.offset, length) : 0
        let to = end.part == part ? min(end.offset, length) : length
        return NSRange(location: from, length: max(0, to - from))
    }

    public func runsPast(_ part: Int) -> Bool {
        start.part <= part && end.part > part
    }
}

public struct DocumentHit: Hashable, Sendable {
    public var part: Int
    public var caret: Int
    public var under: Int

    public init(part: Int, caret: Int, under: Int) {
        self.part = part
        self.caret = caret
        self.under = under
    }
}

public enum DocumentUnit: Hashable, Sendable {
    case character
    case word
    case paragraph

    public static func of(clicks: Int) -> DocumentUnit {
        switch clicks {
        case ...1: return .character
        case 2: return .word
        default: return .paragraph
        }
    }
}

public struct DocumentText: Hashable, Sendable {
    public struct Original: Hashable, Sendable {
        public var range: NSRange
        public var text: String

        public init(range: NSRange, text: String) {
            self.range = range
            self.text = text
        }
    }

    public var text: String
    public var paragraphs: [NSRange]
    public var originals: [Original]

    public init(text: String, paragraphs: [NSRange] = [], originals: [Original] = []) {
        self.text = text
        self.paragraphs = paragraphs
        self.originals = originals
    }

    public var length: Int {
        text.utf16.count
    }

    public func range(of unit: DocumentUnit, at offset: Int) -> NSRange {
        let whole = text as NSString
        let at = max(0, min(offset, whole.length))
        switch unit {
        case .character:
            return NSRange(location: at, length: 0)
        case .word:
            return DocumentWords.range(in: whole, at: at)
        case .paragraph:
            if let own = paragraphs.first(where: { at >= $0.location && at <= $0.location + $0.length }) { return own }
            return DocumentWords.line(in: whole, at: at)
        }
    }

    public func copied(_ range: NSRange) -> String {
        let whole = text as NSString
        let end = min(range.location + range.length, whole.length)
        var at = max(0, range.location)
        var out = ""
        for original in originals.sorted(by: { $0.range.location < $1.range.location }) {
            let from = max(at, original.range.location)
            let to = min(end, original.range.location + original.range.length)
            guard from < to else { continue }
            out += whole.substring(with: NSRange(location: at, length: from - at))
            out += original.text
            at = to
        }
        if at < end {
            out += whole.substring(with: NSRange(location: at, length: end - at))
        }
        return out
    }
}

public enum DocumentWords {
    private enum Kind {
        case word
        case space
        case newline
        case mark
    }

    private static func kind(_ cluster: String) -> Kind {
        guard let first = cluster.first else { return .mark }
        if first.isNewline { return .newline }
        if first.isWhitespace { return .space }
        if first.isLetter || first.isNumber || first == "_" { return .word }
        return .mark
    }

    private static func cluster(_ text: NSString, _ at: Int) -> NSRange {
        text.rangeOfComposedCharacterSequence(at: at)
    }

    private static func joins(_ text: NSString, _ mark: NSRange) -> Bool {
        let after = mark.location + mark.length
        guard mark.location > 0, after < text.length else { return false }
        let left = text.substring(with: cluster(text, mark.location - 1))
        let right = text.substring(with: cluster(text, after))
        switch text.substring(with: mark) {
        case "'", "’":
            return left.first?.isLetter == true && right.first?.isLetter == true
        case ".", ",", ":":
            return left.first?.isNumber == true && right.first?.isNumber == true
        default:
            return false
        }
    }

    public static func range(in text: NSString, at offset: Int) -> NSRange {
        guard text.length > 0 else { return NSRange(location: 0, length: 0) }
        var own = cluster(text, min(offset, text.length - 1))
        var type = kind(text.substring(with: own))
        if type == .newline {
            guard own.location > 0 else { return NSRange(location: own.location, length: 0) }
            own = cluster(text, own.location - 1)
            type = kind(text.substring(with: own))
            if type == .newline { return NSRange(location: own.location + own.length, length: 0) }
        }
        if type == .mark {
            guard joins(text, own) else { return own }
            type = .word
        }
        func belongs(_ range: NSRange) -> Bool {
            let other = kind(text.substring(with: range))
            return other == type || (type == .word && other == .mark && joins(text, range))
        }
        var start = own.location
        var end = own.location + own.length
        while start > 0 {
            let before = cluster(text, start - 1)
            guard belongs(before) else { break }
            start = before.location
        }
        while end < text.length {
            let after = cluster(text, end)
            guard belongs(after) else { break }
            end = after.location + after.length
        }
        return NSRange(location: start, length: end - start)
    }

    public static func line(in text: NSString, at offset: Int) -> NSRange {
        let newline: unichar = 10
        var start = max(0, min(offset, text.length))
        var end = start
        while start > 0, text.character(at: start - 1) != newline { start -= 1 }
        while end < text.length, text.character(at: end) != newline { end += 1 }
        return NSRange(location: start, length: end - start)
    }
}

public struct DocumentSelection: Hashable, Sendable {
    public typealias Read = (Int) -> DocumentText

    public private(set) var unit: DocumentUnit
    public private(set) var anchor: DocumentSpan
    public private(set) var focus: DocumentSpan

    public init(at hit: DocumentHit, unit: DocumentUnit, read: Read) {
        self.unit = unit
        anchor = DocumentSelection.span(hit, unit, read)
        focus = anchor
    }

    public init(all count: Int, read: Read) {
        unit = .character
        let last = max(0, count - 1)
        anchor = DocumentSpan(part: 0, range: NSRange(location: 0, length: 0))
        focus = DocumentSpan(part: last, range: NSRange(location: count > 0 ? read(last).length : 0, length: 0))
    }

    public var span: DocumentSpan {
        anchor.union(focus)
    }

    public mutating func move(to hit: DocumentHit, read: Read) {
        focus = DocumentSelection.span(hit, unit, read)
    }

    public func copied(read: Read) -> String {
        let span = self.span
        guard !span.isEmpty else { return "" }
        return (span.start.part...span.end.part).map { part in
            let text = read(part)
            return span.range(in: part, length: text.length).map { text.copied($0) } ?? ""
        }.joined(separator: "\n")
    }

    private static func span(_ hit: DocumentHit, _ unit: DocumentUnit, _ read: Read) -> DocumentSpan {
        guard unit != .character else {
            return DocumentSpan(part: hit.part, range: NSRange(location: hit.caret, length: 0))
        }
        return DocumentSpan(part: hit.part, range: read(hit.part).range(of: unit, at: hit.under))
    }
}

public enum DocumentChunks {
    public static let size = 40

    public static func make(count: Int, around line: Int? = nil, size: Int = DocumentChunks.size) -> [Range<Int>] {
        guard count > 0 else { return [] }
        var end = size
        if let line, line >= 1, line <= count {
            let first = (line - 1 - size / 2) % size
            end = first > 0 ? first : first + size
        }
        var chunks: [Range<Int>] = []
        var start = 0
        while start < count {
            chunks.append(start..<min(end, count))
            start = end
            end += size
        }
        return chunks
    }
}
