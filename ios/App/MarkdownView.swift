import SwiftUI
import UIKit
import CrewKit

struct MarkdownView: View {
    let blocks: [MarkdownBlock]
    var trailer: Text? = nil

    init(text: String, trailer: Text? = nil) {
        self.blocks = TextCache.shared.blocks(text)
        self.trailer = trailer
    }

    init(blocks: [MarkdownBlock], trailer: Text? = nil) {
        self.blocks = blocks
        self.trailer = trailer
    }

    static func takesTrailer(_ blocks: [MarkdownBlock]) -> Bool {
        switch blocks.last {
        case .some(.paragraph), .some(.heading):
            return true
        default:
            return false
        }
    }

    var body: some View {
        let last: Int = blocks.count - 1
        VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { pair in
                MarkdownBlockView(block: pair.element, trailer: pair.offset == last ? trailer : nil)
            }
        }
    }
}

struct MarkdownBlockView: View {
    let block: MarkdownBlock
    var trailer: Text? = nil
    @Environment(\.serverFileBase) private var base

    var body: some View {
        switch block {
        case .paragraph(let text):
            FoundText(text: RichText.inline(text, base: base), trailer: trailer)
                .fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            FoundText(text: RichText.inline(text, base: base), trailer: trailer)
                .font((level <= 1 ? Font.title3 : Font.body).weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
        case .code(_, let text):
            CodeBlockView(text: text)
        case .quote(let text):
            FoundText(text: RichText.inline(text, base: base))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 13)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(Palette.separator)
                        .frame(width: 3)
                }
        case .rule:
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 1)
                .padding(.vertical, 2)
        case .list(let list):
            MarkdownListView(list: list)
        case .table(let head, let rows):
            MarkdownTableView(head: head, rows: rows)
        }
    }

    static func line(_ text: AttributedString, trailer: Text?) -> Text {
        guard let trailer else { return Text(text) }
        return Text("\(Text(text))\(trailer)")
    }
}

struct CodeBox<Code: View>: View {
    @ViewBuilder let code: Code

    var body: some View {
        ViewThatFits(in: .horizontal) {
            padded
            ScrollView(.horizontal, showsIndicators: false) {
                padded
            }
        }
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var padded: some View {
        code
            .fixedSize(horizontal: true, vertical: true)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
    }
}

struct CodeBlockView: View {
    let text: String

    var body: some View {
        CodeBox {
            FoundText(text: AttributedString(text))
                .font(.crew(.mono))
                .lineSpacing(BubbleText.codeLineSpacing)
                .foregroundStyle(Palette.text)
        }
    }
}

struct MarkdownListView: View {
    let list: MarkdownList
    @Environment(\.serverFileBase) private var base

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(list.items.enumerated()), id: \.offset) { pair in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(list.marker(at: pair.offset))
                        .monospacedDigit()
                        .foregroundStyle(Palette.text)
                        .frame(minWidth: 16, alignment: .trailing)
                    VStack(alignment: .leading, spacing: 2) {
                        FoundText(text: RichText.inline(pair.element.text, base: base))
                            .fixedSize(horizontal: false, vertical: true)
                        ForEach(Array(pair.element.children.enumerated()), id: \.offset) { child in
                            MarkdownBlockView(block: child.element)
                        }
                    }
                }
            }
        }
        .padding(.top, 2)
    }
}

struct MarkdownTableView: View {
    let head: [String]
    let rows: [[String]]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(head.enumerated()), id: \.offset) { cell in
                        MarkdownCell(text: cell.element, bold: true)
                    }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { row in
                    GridRow {
                        ForEach(0..<head.count, id: \.self) { column in
                            MarkdownCell(text: column < row.element.count ? row.element[column] : "", bold: false)
                        }
                    }
                }
            }
            .overlay(Rectangle().stroke(Palette.separator, lineWidth: 1))
            .padding(.vertical, 2)
        }
    }
}

struct MarkdownCell: View {
    let text: String
    let bold: Bool
    @Environment(\.serverFileBase) private var base

    var body: some View {
        FoundText(text: RichText.inline(text, base: base))
            .font(.footnote.weight(bold ? .semibold : .regular))
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .overlay(Rectangle().stroke(Palette.separator, lineWidth: 0.5))
    }
}
