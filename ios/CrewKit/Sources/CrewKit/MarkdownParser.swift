import Foundation

public struct MarkdownListItem: Hashable, Sendable {
    public var text: String
    public var children: [MarkdownBlock]

    public init(text: String, children: [MarkdownBlock] = []) {
        self.text = text
        self.children = children
    }
}

public struct MarkdownList: Hashable, Sendable {
    public var ordered: Bool
    public var start: Int
    public var items: [MarkdownListItem]

    public init(ordered: Bool, start: Int, items: [MarkdownListItem]) {
        self.ordered = ordered
        self.start = start
        self.items = items
    }

    public func marker(at index: Int) -> String {
        ordered ? "\(start + index)." : "•"
    }
}

public enum MarkdownBlock: Hashable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    case code(language: String, text: String)
    case quote(String)
    case rule
    case list(MarkdownList)
    case table(head: [String], rows: [[String]])
}

public struct InlineSpan: Hashable, Sendable {
    public var text: String
    public var bold: Bool
    public var italic: Bool
    public var code: Bool
    public var strike: Bool
    public var link: URL?

    public init(text: String, bold: Bool = false, italic: Bool = false, code: Bool = false, strike: Bool = false, link: URL? = nil) {
        self.text = text
        self.bold = bold
        self.italic = italic
        self.code = code
        self.strike = strike
        self.link = link
    }

    func sameStyle(as other: InlineSpan) -> Bool {
        bold == other.bold && italic == other.italic && code == other.code && strike == other.strike && link == other.link
    }
}

public enum MarkdownParser {
    private struct Style {
        var bold = false
        var italic = false
        var strike = false
        var link: URL?
    }

    private struct FlatItem {
        var indent: Int
        var ordered: Bool
        var number: Int
        var text: String
    }

    private static func regex(_ pattern: String) -> NSRegularExpression {
        do {
            return try NSRegularExpression(pattern: pattern, options: [])
        } catch {
            preconditionFailure("bad pattern \(pattern)")
        }
    }

    private static let fence = regex(#"^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)\s*$"#)
    private static let heading = regex(#"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$"#)
    private static let listItem = regex(#"^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$"#)
    private static let quoteLine = regex(#"^\s{0,3}>\s?(.*)$"#)
    private static let hr = regex(#"^\s{0,3}([-*_])(\s*\1){2,}\s*$"#)
    private static let tableSep = regex(#"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$"#)
    private static let continuation = regex(#"^\s{2,}\S"#)
    private static let safeURL = regex(#"^(https?://|mailto:)"#)
    private static let autolink = regex(#"https?://[^\s<>]*[^\s<>.,;:!?"'»)\]]"#)
    private static let inlinePattern = regex([
        #"(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)"#,
        #"\[([^\]\n]+)\]\(\s*<?([^)\s>]+)>?\s*\)"#,
        #"(https?://[^\s<>]*[^\s<>.,;:!?"'»)\]])"#,
        ServerFilePaths.textPattern,
        #"\*\*(?=\S)([\s\S]*?\S)\*\*"#,
        #"__(?=\S)([\s\S]*?\S)__"#,
        #"~~(?=\S)([\s\S]*?\S)~~"#,
        #"\*(?=[^\s*])([\s\S]*?[^\s*])\*"#,
        #"(?<![\p{L}\p{N}_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])"#,
    ].joined(separator: "|"))

    private static func groups(_ re: NSRegularExpression, _ text: String) -> [String?]? {
        let ns = text as NSString
        guard let match = re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<match.numberOfRanges).map { index in
            let range = match.range(at: index)
            return range.location == NSNotFound ? nil : ns.substring(with: range)
        }
    }

    private static func test(_ re: NSRegularExpression, _ text: String) -> Bool {
        let ns = text as NSString
        return re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)) != nil
    }

    private static func isBlank(_ line: String) -> Bool {
        line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func trimmed(_ line: String) -> String {
        line.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func isBlockStart(_ line: String) -> Bool {
        test(fence, line) || test(heading, line) || test(listItem, line) || test(quoteLine, line) || test(hr, line)
    }

    private static func isFenceClose(_ line: String, char: Character, length: Int) -> Bool {
        let t = trimmed(line)
        return t.count >= length && t.allSatisfy { $0 == char }
    }

    private static func isTableStart(_ lines: [String], _ index: Int) -> Bool {
        index + 1 < lines.count && lines[index].contains("|") && test(tableSep, lines[index + 1]) && lines[index + 1].contains("-")
    }

    static func splitRow(_ line: String) -> [String] {
        var s = trimmed(line)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        var cells: [String] = []
        var current = ""
        var previous: Character?
        for char in s {
            if char == "|" && previous != "\\" {
                cells.append(current)
                current = ""
            } else {
                current.append(char)
            }
            previous = char
        }
        cells.append(current)
        return cells.map { trimmed($0).replacingOccurrences(of: "\\|", with: "|") }
    }

    private static func buildList(_ items: [FlatItem], start: Int, base: Int) -> (list: MarkdownList, next: Int) {
        let first = items[start]
        var list = MarkdownList(ordered: first.ordered, start: first.number, items: [])
        var i = start
        while i < items.count {
            let item = items[i]
            if item.indent < base { break }
            if item.indent == base && !list.items.isEmpty && item.ordered != list.ordered { break }
            if item.indent > base && !list.items.isEmpty {
                let sub = buildList(items, start: i, base: item.indent)
                list.items[list.items.count - 1].children.append(.list(sub.list))
                i = sub.next
                continue
            }
            list.items.append(MarkdownListItem(text: item.text))
            i += 1
        }
        return (list, i)
    }

    public static func blocks(_ source: String) -> [MarkdownBlock] {
        let normalized = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\t", with: "    ")
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if isBlank(line) {
                i += 1
                continue
            }
            if let g = groups(fence, line), let marker = g[1], let char = marker.first {
                var body: [String] = []
                i += 1
                while i < lines.count && !isFenceClose(lines[i], char: char, length: marker.count) {
                    body.append(lines[i])
                    i += 1
                }
                i += 1
                blocks.append(.code(language: g[2] ?? "", text: body.joined(separator: "\n")))
                continue
            }
            if test(hr, line) {
                blocks.append(.rule)
                i += 1
                continue
            }
            if let g = groups(heading, line), let hashes = g[1] {
                blocks.append(.heading(level: hashes.count, text: g[2] ?? ""))
                i += 1
                continue
            }
            if test(quoteLine, line) {
                var body: [String] = []
                while i < lines.count && !isBlank(lines[i]) {
                    if let g = groups(quoteLine, lines[i]) {
                        body.append(g[1] ?? "")
                    } else {
                        body.append(lines[i])
                    }
                    i += 1
                }
                blocks.append(.quote(body.joined(separator: "\n")))
                continue
            }
            if test(listItem, line) {
                var flat: [FlatItem] = []
                while i < lines.count {
                    let l = lines[i]
                    if let g = groups(listItem, l), let marker = g[2] {
                        let ordered = marker.contains { $0.isNumber }
                        let number = ordered ? Int(marker.filter { $0.isNumber }) ?? 1 : 1
                        flat.append(FlatItem(indent: (g[1] ?? "").count, ordered: ordered, number: number, text: g[3] ?? ""))
                        i += 1
                        continue
                    }
                    if isBlank(l) {
                        var j = i + 1
                        while j < lines.count && isBlank(lines[j]) { j += 1 }
                        if j < lines.count && test(listItem, lines[j]) {
                            i = j
                            continue
                        }
                        break
                    }
                    if test(continuation, l) || !isBlockStart(l) {
                        flat[flat.count - 1].text += "\n" + trimmed(l)
                        i += 1
                        continue
                    }
                    break
                }
                let base = flat.map(\.indent).min() ?? 0
                var k = 0
                while k < flat.count {
                    let built = buildList(flat, start: k, base: min(flat[k].indent, base))
                    blocks.append(.list(built.list))
                    k = built.next > k ? built.next : k + 1
                }
                continue
            }
            if isTableStart(lines, i) {
                let head = splitRow(line)
                var rows: [[String]] = []
                i += 2
                while i < lines.count && !isBlank(lines[i]) && lines[i].contains("|") {
                    rows.append(splitRow(lines[i]))
                    i += 1
                }
                blocks.append(.table(head: head, rows: rows))
                continue
            }
            var para: [String] = [line]
            i += 1
            while i < lines.count && !isBlank(lines[i]) && !isBlockStart(lines[i]) {
                if isTableStart(lines, i) { break }
                para.append(lines[i])
                i += 1
            }
            blocks.append(.paragraph(para.map { trimmed($0) }.joined(separator: "\n")))
        }
        return blocks
    }

    public static func inline(_ text: String, base: String? = nil) -> [InlineSpan] {
        var spans: [InlineSpan] = []
        parseInline(text, style: Style(), base: base, into: &spans)
        return merged(spans)
    }

    public static func linkify(_ text: String) -> [InlineSpan] {
        let ns = text as NSString
        let urls: [(range: NSRange, link: URL?)] = autolink.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length)).map { match in
            (match.range, URL(string: ns.substring(with: match.range)))
        }
        let paths: [(range: NSRange, link: URL?)] = ServerFilePaths.find(text).map { found in
            (found.range, ServerFileLink.url(found.target))
        }
        var spans: [InlineSpan] = []
        var last = 0
        for token in (urls + paths).sorted(by: { $0.range.location < $1.range.location }) {
            if token.range.location > last {
                spans.append(InlineSpan(text: ns.substring(with: NSRange(location: last, length: token.range.location - last))))
            }
            spans.append(InlineSpan(text: ns.substring(with: token.range), link: token.link))
            last = token.range.location + token.range.length
        }
        if last < ns.length {
            spans.append(InlineSpan(text: ns.substring(from: last)))
        }
        return merged(spans)
    }

    public static func plain(_ spans: [InlineSpan]) -> String {
        spans.map(\.text).joined()
    }

    private static func merged(_ spans: [InlineSpan]) -> [InlineSpan] {
        var out: [InlineSpan] = []
        for span in spans where !span.text.isEmpty {
            if let last = out.last, last.sameStyle(as: span) {
                out[out.count - 1].text += span.text
            } else {
                out.append(span)
            }
        }
        return out
    }

    private static func span(_ text: String, _ style: Style, code: Bool = false) -> InlineSpan {
        InlineSpan(text: text, bold: style.bold, italic: style.italic, code: code, strike: style.strike, link: style.link)
    }

    private static func parseInline(_ text: String, style: Style, base: String?, into spans: inout [InlineSpan]) {
        let ns = text as NSString
        var last = 0
        for match in inlinePattern.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length)) {
            if match.range.location > last {
                spans.append(span(ns.substring(with: NSRange(location: last, length: match.range.location - last)), style))
            }
            func group(_ index: Int) -> String? {
                let range = match.range(at: index)
                return range.location == NSNotFound ? nil : ns.substring(with: range)
            }
            if group(1) != nil, let content = group(2) {
                let code = stripCodePadding(content)
                if style.link == nil, let target = ServerFilePaths.code(code), let url = ServerFileLink.url(target) {
                    var linked = style
                    linked.link = url
                    spans.append(span(code, linked, code: true))
                } else {
                    spans.append(span(code, style, code: true))
                }
            } else if let label = group(3), let target = group(4) {
                if test(safeURL, target.lowercased()), let url = URL(string: target) {
                    var linked = style
                    linked.link = url
                    parseInline(label, style: linked, base: base, into: &spans)
                } else if let file = ServerFilePaths.target(target, base: base), let url = ServerFileLink.url(file) {
                    var linked = style
                    linked.link = url
                    parseInline(label, style: linked, base: base, into: &spans)
                } else {
                    parseInline(label, style: style, base: base, into: &spans)
                }
            } else if let bare = group(5) {
                var linked = style
                linked.link = URL(string: bare)
                spans.append(span(bare, linked))
            } else if group(6) != nil {
                if style.link == nil, let found = ServerFilePaths.candidate(match, in: ns, pathGroup: 6, lineGroup: 7), let url = ServerFileLink.url(found.target) {
                    var linked = style
                    linked.link = url
                    spans.append(span(found.match, linked))
                } else {
                    spans.append(span(ns.substring(with: match.range), style))
                }
            } else if let strong = group(8) ?? group(9) {
                var bold = style
                bold.bold = true
                parseInline(strong, style: bold, base: base, into: &spans)
            } else if let struck = group(10) {
                var strike = style
                strike.strike = true
                parseInline(struck, style: strike, base: base, into: &spans)
            } else if let emphasis = group(11) ?? group(12) {
                var italic = style
                italic.italic = true
                parseInline(emphasis, style: italic, base: base, into: &spans)
            }
            last = match.range.location + match.range.length
        }
        if last < ns.length {
            spans.append(span(ns.substring(from: last), style))
        }
    }

    private static func stripCodePadding(_ content: String) -> String {
        guard content.count >= 3, content.hasPrefix(" "), content.hasSuffix(" ") else { return content }
        return String(content.dropFirst().dropLast())
    }
}
