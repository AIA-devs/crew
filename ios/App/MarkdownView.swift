import SwiftUI
import UIKit
import CrewKit

struct MarkdownView: View {
    let blocks: [MarkdownBlock]

    init(text: String) {
        self.blocks = MarkdownParser.blocks(text)
    }

    init(blocks: [MarkdownBlock]) {
        self.blocks = blocks
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { pair in
                MarkdownBlockView(block: pair.element)
            }
        }
    }
}

struct MarkdownBlockView: View {
    let block: MarkdownBlock

    var body: some View {
        switch block {
        case .paragraph(let text):
            Text(RichText.inline(text))
                .fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            Text(RichText.inline(text))
                .font(level <= 2 ? Font.headline : Font.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
        case .code(_, let text):
            Text(text)
                .font(.system(.footnote, design: .monospaced))
                .fixedSize(horizontal: false, vertical: true)
                .padding(8)
                .background(Palette.muted, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        case .quote(let text):
            Text(RichText.inline(text))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 11)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(Palette.text3)
                        .frame(width: 3)
                }
        case .rule:
            Divider()
        case .list(let list):
            MarkdownListView(list: list)
        case .table(let head, let rows):
            MarkdownTableView(head: head, rows: rows)
        }
    }
}

struct MarkdownListView: View {
    let list: MarkdownList

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(list.items.enumerated()), id: \.offset) { pair in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(list.marker(at: pair.offset))
                        .monospacedDigit()
                        .foregroundStyle(Palette.text2)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(RichText.inline(pair.element.text))
                            .fixedSize(horizontal: false, vertical: true)
                        ForEach(Array(pair.element.children.enumerated()), id: \.offset) { child in
                            MarkdownBlockView(block: child.element)
                        }
                    }
                }
            }
        }
    }
}

struct MarkdownTableView: View {
    let head: [String]
    let rows: [[String]]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                GridRow {
                    ForEach(Array(head.enumerated()), id: \.offset) { cell in
                        Text(RichText.inline(cell.element))
                            .font(.footnote.weight(.semibold))
                    }
                }
                Divider()
                ForEach(Array(rows.enumerated()), id: \.offset) { row in
                    GridRow {
                        ForEach(0..<head.count, id: \.self) { column in
                            Text(RichText.inline(column < row.element.count ? row.element[column] : ""))
                                .font(.footnote)
                        }
                    }
                }
            }
            .padding(.vertical, 2)
        }
    }
}
