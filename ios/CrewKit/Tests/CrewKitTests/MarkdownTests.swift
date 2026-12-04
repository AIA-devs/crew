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

    func testFlowKeepsTextBlocksTogetherSoOneSelectionSpansThem() throws {
        let message = try Fixture.message("message-agent-markdown.json")
        let parts = MarkdownFlow.parts(MarkdownParser.blocks(message.text ?? ""))
        XCTAssertEqual(parts, [
            .text([
                MarkdownFlowLine(kind: .paragraph, text: "**Готово.** Что сделал:"),
                MarkdownFlowLine(kind: .item(marker: "•"), text: "перенёс `exports` на новый API", spaceBefore: 11),
                MarkdownFlowLine(kind: .item(marker: "•"), text: "сверил ноябрь", spaceBefore: 2),
                MarkdownFlowLine(kind: .item(marker: "•"), text: "кроме двух строк с НДС", outer: ["•"], spaceBefore: 4),
                MarkdownFlowLine(kind: .item(marker: "1."), text: "выкатить", spaceBefore: 11),
                MarkdownFlowLine(kind: .item(marker: "2."), text: "проверить", spaceBefore: 2),
                MarkdownFlowLine(kind: .paragraph, text: "Подробности: [отчёт](https://example.com/report) и _завтра_ ~~сегодня~~.", spaceBefore: 9),
            ]),
        ])
    }

    func testFlowBreaksAtCodeTablesAndRules() {
        let blocks: [MarkdownBlock] = [
            .heading(level: 1, text: "Итог"),
            .quote("цитата"),
            .code(language: "swift", text: "let x = 1"),
            .paragraph("после кода"),
            .rule,
            .list(MarkdownList(ordered: true, start: 9, items: [MarkdownListItem(text: "девятый", children: [.code(language: "", text: "x"), .paragraph("ещё")]), MarkdownListItem(text: "десятый")])),
            .table(head: ["A"], rows: [["1"]]),
        ]
        XCTAssertEqual(MarkdownFlow.parts(blocks), [
            .text([
                MarkdownFlowLine(kind: .heading(level: 1), text: "Итог"),
                MarkdownFlowLine(kind: .quote, text: "цитата", spaceBefore: 9),
            ]),
            .code("let x = 1", outer: [], spaceBefore: 9),
            .text([MarkdownFlowLine(kind: .paragraph, text: "после кода", spaceBefore: 9)]),
            .rule(outer: [], spaceBefore: 9),
            .text([MarkdownFlowLine(kind: .item(marker: "9."), text: "девятый", spaceBefore: 11)]),
            .code("x", outer: ["9."], spaceBefore: 2),
            .text([
                MarkdownFlowLine(kind: .paragraph, text: "ещё", outer: ["9."], spaceBefore: 2),
                MarkdownFlowLine(kind: .item(marker: "10."), text: "десятый", spaceBefore: 2),
            ]),
            .table(head: ["A"], rows: [["1"]], outer: [], spaceBefore: 9),
        ])
        XCTAssertEqual(MarkdownFlow.parts([]), [])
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

    func file(_ path: String, _ line: Int? = nil) -> URL? {
        ServerFileLink.url(path: path, line: line)
    }

    func testServerFilePathsInTextBecomeLinks() {
        XCTAssertEqual(MarkdownParser.inline("Готово: ~/chats/a.md."), [InlineSpan(text: "Готово: "), InlineSpan(text: "~/chats/a.md", link: file("~/chats/a.md")), InlineSpan(text: ".")])
        XCTAssertEqual(MarkdownParser.inline("see /home/u/x/http.ts:42 now"), [InlineSpan(text: "see "), InlineSpan(text: "/home/u/x/http.ts:42", link: file("/home/u/x/http.ts", 42)), InlineSpan(text: " now")])
        XCTAssertEqual(MarkdownParser.inline("**~/a/b.md**"), [InlineSpan(text: "~/a/b.md", bold: true, link: file("~/a/b.md"))])
        XCTAssertEqual(MarkdownParser.inline("/srv/app/__init__.py"), [InlineSpan(text: "/srv/app/__init__.py", link: file("/srv/app/__init__.py"))])
        XCTAssertEqual(MarkdownParser.inline("GET /api/files and /healthz, and/or 1/2"), [InlineSpan(text: "GET /api/files and /healthz, and/or 1/2")])
        XCTAssertEqual(MarkdownParser.inline("[see /tmp/a/b](https://x.y/z)"), [InlineSpan(text: "see /tmp/a/b", link: URL(string: "https://x.y/z"))])
    }

    func testURLsStayURLs() {
        let url = "https://github.com/AIA-devs/crew/blob/main/README.md"
        XCTAssertEqual(MarkdownParser.inline(url), [InlineSpan(text: url, link: URL(string: url))])
        XCTAssertEqual(MarkdownParser.inline("[readme](\(url))"), [InlineSpan(text: "readme", link: URL(string: url))])
    }

    func testServerFilePathsInCodeBecomeLinks() {
        XCTAssertEqual(MarkdownParser.inline("open `~/My Docs/a b.md:12` now"), [InlineSpan(text: "open "), InlineSpan(text: "~/My Docs/a b.md:12", code: true, link: file("~/My Docs/a b.md", 12)), InlineSpan(text: " now")])
        XCTAssertEqual(MarkdownParser.inline("` /tmp/a/b `"), [InlineSpan(text: "/tmp/a/b", code: true, link: file("/tmp/a/b"))])
        XCTAssertEqual(MarkdownParser.inline("`cat ~/a.md`"), [InlineSpan(text: "cat ~/a.md", code: true)])
        XCTAssertEqual(MarkdownParser.inline("`/api/files`"), [InlineSpan(text: "/api/files", code: true)])
        XCTAssertEqual(MarkdownParser.blocks("```\ncat ~/a/b.md\n/tmp/a/b\n```"), [.code(language: "", text: "cat ~/a/b.md\n/tmp/a/b")])
    }

    func testServerFileMarkdownLinks() {
        XCTAssertEqual(MarkdownParser.inline("[the plan](~/notes/plan.md#L3)"), [InlineSpan(text: "the plan", link: file("~/notes/plan.md", 3))])
        XCTAssertEqual(MarkdownParser.inline("[**spec**](file:///home/u/My%20Docs/a.md)"), [InlineSpan(text: "spec", bold: true, link: file("/home/u/My Docs/a.md"))])
        XCTAssertEqual(MarkdownParser.inline("[api](/api)"), [InlineSpan(text: "api", link: file("/api"))])
        XCTAssertEqual(MarkdownParser.inline("[b](notes/b.md)"), [InlineSpan(text: "b")])
        XCTAssertEqual(MarkdownParser.inline("[b](../b.md:7)", base: "/home/u/chats"), [InlineSpan(text: "b", link: file("/home/u/b.md", 7))])
        XCTAssertEqual(MarkdownParser.inline("[top](#heading)", base: "/d"), [InlineSpan(text: "top")])
        XCTAssertEqual(MarkdownParser.inline("[bad](javascript:alert)", base: "/d"), [InlineSpan(text: "bad")])
    }

    func testLinkifyFindsPathsAfterURLs() {
        XCTAssertEqual(MarkdownParser.linkify("Wrote ~/a/b.md, see https://x.y/a/b/c.md and /tmp/x/y:3"), [
            InlineSpan(text: "Wrote "),
            InlineSpan(text: "~/a/b.md", link: file("~/a/b.md")),
            InlineSpan(text: ", see "),
            InlineSpan(text: "https://x.y/a/b/c.md", link: URL(string: "https://x.y/a/b/c.md")),
            InlineSpan(text: " and "),
            InlineSpan(text: "/tmp/x/y:3", link: file("/tmp/x/y", 3)),
        ])
        XCTAssertEqual(MarkdownParser.linkify("**~/a/b.md** `x`"), [
            InlineSpan(text: "**"),
            InlineSpan(text: "~/a/b.md", link: file("~/a/b.md")),
            InlineSpan(text: "** `x`"),
        ])
        XCTAssertEqual(MarkdownParser.linkify("plain words"), [InlineSpan(text: "plain words")])
    }
}
