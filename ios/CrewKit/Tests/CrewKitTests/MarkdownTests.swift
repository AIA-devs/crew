import Foundation
import XCTest
@testable import CrewKit

final class MarkdownTests: XCTestCase {
    func testAgentMessageFromTheServer() throws {
        let message = try Fixture.message("message-agent-markdown.json")
        let blocks = MarkdownParser.blocks(message.text ?? "")
        XCTAssertEqual(blocks.count, 4)
        XCTAssertEqual(blocks[0], .paragraph("**Готово.** Что сделал:"))
        guard case .list(let bullets) = blocks[1] else { return XCTFail("no bullet list") }
        XCTAssertFalse(bullets.ordered)
        XCTAssertEqual(bullets.items.map(\.text), ["перенёс `exports` на новый API", "сверил ноябрь"])
        XCTAssertEqual(bullets.items[1].children, [.list(MarkdownList(ordered: false, start: 1, items: [MarkdownListItem(text: "кроме двух строк с НДС")]))])
        guard case .list(let numbered) = blocks[2] else { return XCTFail("no numbered list") }
        XCTAssertTrue(numbered.ordered)
        XCTAssertEqual(numbered.start, 1)
        XCTAssertEqual(numbered.items.map(\.text), ["выкатить", "проверить"])
        XCTAssertEqual(numbered.marker(at: 1), "2.")
        XCTAssertEqual(bullets.marker(at: 0), "•")
        guard case .paragraph(let last) = blocks[3] else { return XCTFail("no last paragraph") }
        XCTAssertEqual(MarkdownParser.inline(last), [
            InlineSpan(text: "Подробности: "),
            InlineSpan(text: "отчёт", link: URL(string: "https://example.com/report")),
            InlineSpan(text: " и "),
            InlineSpan(text: "завтра", italic: true),
            InlineSpan(text: " "),
            InlineSpan(text: "сегодня", strike: true),
            InlineSpan(text: "."),
        ])
    }

    func testInlineStyles() {
        XCTAssertEqual(MarkdownParser.inline("**Готово.** Что сделал:"), [InlineSpan(text: "Готово.", bold: true), InlineSpan(text: " Что сделал:")])
        XCTAssertEqual(MarkdownParser.inline("a `x * y` b"), [InlineSpan(text: "a "), InlineSpan(text: "x * y", code: true), InlineSpan(text: " b")])
        XCTAssertEqual(MarkdownParser.inline("`` ` ``"), [InlineSpan(text: "`", code: true)])
        XCTAssertEqual(MarkdownParser.inline("__жирный__ и *курсив*"), [InlineSpan(text: "жирный", bold: true), InlineSpan(text: " и "), InlineSpan(text: "курсив", italic: true)])
        XCTAssertEqual(MarkdownParser.inline("**bold _both_**"), [InlineSpan(text: "bold ", bold: true), InlineSpan(text: "both", bold: true, italic: true)])
        XCTAssertEqual(MarkdownParser.inline("snake_case_name stays"), [InlineSpan(text: "snake_case_name stays")])
        XCTAssertEqual(MarkdownParser.inline("2 * 3 * 4"), [InlineSpan(text: "2 * 3 * 4")])
        XCTAssertEqual(MarkdownParser.inline("line one\nline two"), [InlineSpan(text: "line one\nline two")])
    }

    func testLinks() {
        XCTAssertEqual(MarkdownParser.inline("see https://example.com/a?b=1."), [InlineSpan(text: "see "), InlineSpan(text: "https://example.com/a?b=1", link: URL(string: "https://example.com/a?b=1")), InlineSpan(text: ".")])
        XCTAssertEqual(MarkdownParser.inline("[**PR**](https://github.com/x/y/pull/1)"), [InlineSpan(text: "PR", bold: true, link: URL(string: "https://github.com/x/y/pull/1"))])
        XCTAssertEqual(MarkdownParser.inline("[bad](javascript:alert)"), [InlineSpan(text: "bad")])
        XCTAssertEqual(MarkdownParser.inline("[mail](mailto:a@b.c)"), [InlineSpan(text: "mail", link: URL(string: "mailto:a@b.c"))])
        XCTAssertEqual(MarkdownParser.linkify("Open https://app.t3.codes/threads/x now **raw**"), [
            InlineSpan(text: "Open "),
            InlineSpan(text: "https://app.t3.codes/threads/x", link: URL(string: "https://app.t3.codes/threads/x")),
            InlineSpan(text: " now **raw**"),
        ])
    }

    func testBlocks() {
        let source = """
        # Итог
        Первая строка
        вторая строка

        ```swift
        let x = 1

        print(x)
        ```

        > цитата
        > вторая

        ---

        | Имя | Статус |
        |-----|:------:|
        | RVN | ждёт \\| тебя |
        | HB  | работает |

        3. третий
        4. четвёртый
        """
        let blocks = MarkdownParser.blocks(source)
        XCTAssertEqual(blocks, [
            .heading(level: 1, text: "Итог"),
            .paragraph("Первая строка\nвторая строка"),
            .code(language: "swift", text: "let x = 1\n\nprint(x)"),
            .quote("цитата\nвторая"),
            .rule,
            .table(head: ["Имя", "Статус"], rows: [["RVN", "ждёт | тебя"], ["HB", "работает"]]),
            .list(MarkdownList(ordered: true, start: 3, items: [MarkdownListItem(text: "третий"), MarkdownListItem(text: "четвёртый")])),
        ])
    }

    func testListContinuationAndLooseLists() {
        let blocks = MarkdownParser.blocks("- first\n  continues\n\n- second\nafter\n\nParagraph")
        XCTAssertEqual(blocks, [
            .list(MarkdownList(ordered: false, start: 1, items: [MarkdownListItem(text: "first\ncontinues"), MarkdownListItem(text: "second\nafter")])),
            .paragraph("Paragraph"),
        ])
    }

    func testPlainTextAndEmpty() {
        XCTAssertEqual(MarkdownParser.blocks(""), [])
        XCTAssertEqual(MarkdownParser.blocks("\r\nпросто текст\r\n"), [.paragraph("просто текст")])
        XCTAssertEqual(MarkdownParser.plain(MarkdownParser.inline("**a** `b` [c](https://d.e)")), "a b c")
        XCTAssertEqual(MarkdownParser.blocks("```\nunclosed"), [.code(language: "", text: "unclosed")])
    }
}
