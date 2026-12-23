import Foundation

public struct MarkdownFlowLine: Hashable, Sendable {
    public enum Kind: Hashable, Sendable {
        case paragraph
        case heading(level: Int)
        case item(marker: String)
        case quote
    }

    public var kind: Kind
    public var text: String
    public var outer: [String]
    public var spaceBefore: Double

    public init(kind: Kind, text: String, outer: [String] = [], spaceBefore: Double = 0) {
        self.kind = kind
        self.text = text
        self.outer = outer
        self.spaceBefore = spaceBefore
    }
}

public enum MarkdownFlowPart: Hashable, Sendable {
    case text([MarkdownFlowLine])
    case code(String, outer: [String], spaceBefore: Double)
    case table(head: [String], rows: [[String]], outer: [String], spaceBefore: Double)
    case rule(outer: [String], spaceBefore: Double)

    public var spaceBefore: Double {
        switch self {
        case .text(let lines): return lines.first?.spaceBefore ?? 0
        case .code(_, _, let space), .table(_, _, _, let space), .rule(_, let space): return space
        }
    }
}

public enum MarkdownFlow {
    public static let blockGap: Double = 9
    public static let itemGap: Double = 2
    public static let listTop: Double = 2

    public static func parts(_ blocks: [MarkdownBlock], gap: Double = blockGap, limit: Int? = nil) -> [MarkdownFlowPart] {
        var parts: [MarkdownFlowPart] = []
        add(blocks, outer: [], first: 0, between: gap, limit: limit, into: &parts)
        return parts
    }

    private static func add(_ blocks: [MarkdownBlock], outer: [String], first: Double, between: Double, limit: Int?, into parts: inout [MarkdownFlowPart]) {
        for (index, block) in blocks.enumerated() {
            let space = index == 0 ? first : between
            switch block {
            case .paragraph(let text):
                line(MarkdownFlowLine(kind: .paragraph, text: text, outer: outer, spaceBefore: space), limit: limit, into: &parts)
            case .heading(let level, let text):
                line(MarkdownFlowLine(kind: .heading(level: level), text: text, outer: outer, spaceBefore: space), limit: limit, into: &parts)
            case .quote(let text):
                line(MarkdownFlowLine(kind: .quote, text: text, outer: outer, spaceBefore: space), limit: limit, into: &parts)
            case .list(let list):
                for (at, item) in list.items.enumerated() {
                    let marker = list.marker(at: at)
                    line(MarkdownFlowLine(kind: .item(marker: marker), text: item.text, outer: outer, spaceBefore: at == 0 ? space + listTop : itemGap), limit: limit, into: &parts)
                    add(item.children, outer: outer + [marker], first: itemGap, between: itemGap, limit: limit, into: &parts)
                }
            case .code(_, let text):
                parts.append(.code(text, outer: outer, spaceBefore: space))
            case .rule:
                parts.append(.rule(outer: outer, spaceBefore: space))
            case .table(let head, let rows):
                parts.append(.table(head: head, rows: rows, outer: outer, spaceBefore: space))
            }
        }
    }

    private static func line(_ line: MarkdownFlowLine, limit: Int?, into parts: inout [MarkdownFlowPart]) {
        if case .text(var lines) = parts.last, limit.map({ (most: Int) in lines.reduce(0) { $0 + $1.text.utf16.count } < most }) ?? true {
            lines.append(line)
            parts[parts.count - 1] = .text(lines)
        } else {
            parts.append(.text([line]))
        }
    }
}
