import XCTest
@testable import CrewKit

final class DocumentSelectionTests: XCTestCase {
    let parts: [DocumentText] = [
        DocumentText(text: "Plan\nWhat goes\nin the build", paragraphs: [NSRange(location: 0, length: 4), NSRange(location: 5, length: 22)]),
        DocumentText(text: "let a = b.count\nsave()"),
        DocumentText(text: ""),
        DocumentText(text: "Платформа\tСборка\niPhone\t0.1.0", paragraphs: [NSRange(location: 0, length: 9), NSRange(location: 10, length: 6), NSRange(location: 17, length: 6), NSRange(location: 24, length: 5)]),
    ]

    func read(_ part: Int) -> DocumentText {
        parts[part]
    }

    func hit(_ part: Int, _ caret: Int, under: Int? = nil) -> DocumentHit {
        DocumentHit(part: part, caret: caret, under: under ?? caret)
    }

    func testADragCopiesAcrossPartsInBothDirections() {
        var down = DocumentSelection(at: hit(0, 5), unit: .character, read: read)
        XCTAssertTrue(down.span.isEmpty)
        XCTAssertEqual(down.copied(read: read), "")
        down.move(to: hit(1, 5), read: read)
        XCTAssertEqual(down.copied(read: read), "What goes\nin the build\nlet a")
        var up = DocumentSelection(at: hit(1, 5), unit: .character, read: read)
        up.move(to: hit(0, 5), read: read)
        XCTAssertEqual(up.span, down.span)
        up.move(to: hit(3, 9), read: read)
        XCTAssertEqual(up.copied(read: read), " = b.count\nsave()\n\nПлатформа")
    }

    func testTheSelectedRangeOfEachPart() {
        let span = DocumentSpan(DocumentSpot(part: 3, offset: 9), DocumentSpot(part: 1, offset: 4))
        XCTAssertNil(span.range(in: 0, length: 27))
        XCTAssertEqual(span.range(in: 1, length: 22), NSRange(location: 4, length: 18))
        XCTAssertEqual(span.range(in: 2, length: 0), NSRange(location: 0, length: 0))
        XCTAssertEqual(span.range(in: 3, length: 29), NSRange(location: 0, length: 9))
        XCTAssertNil(span.range(in: 4, length: 1))
        XCTAssertEqual((0...4).map { span.runsPast($0) }, [false, true, true, false, false])
    }

    func testDoubleClickTakesAWordAndTheDragGoesOnByWords() {
        var selection = DocumentSelection(at: hit(0, 7, under: 6), unit: .of(clicks: 2), read: read)
        XCTAssertEqual(selection.copied(read: read), "What")
        selection.move(to: hit(0, 12), read: read)
        XCTAssertEqual(selection.copied(read: read), "What goes")
        selection.move(to: hit(0, 1), read: read)
        XCTAssertEqual(selection.copied(read: read), "Plan\nWhat")
    }

    func testTripleClickTakesTheWholeParagraphWithItsLineBreaks() {
        XCTAssertEqual(DocumentSelection(at: hit(0, 8), unit: .of(clicks: 3), read: read).copied(read: read), "What goes\nin the build")
        XCTAssertEqual(DocumentSelection(at: hit(1, 18), unit: .of(clicks: 3), read: read).copied(read: read), "save()")
        XCTAssertEqual(DocumentSelection(at: hit(3, 11), unit: .of(clicks: 4), read: read).copied(read: read), "Сборка")
    }

    func testSelectAllTakesEveryPart() {
        XCTAssertEqual(DocumentSelection(all: parts.count, read: read).copied(read: read), parts.map(\.text).joined(separator: "\n"))
        XCTAssertEqual(DocumentSelection(all: 0, read: read).copied(read: read), "")
    }

    func word(_ text: String, _ at: Int) -> String {
        (text as NSString).substring(with: DocumentWords.range(in: text as NSString, at: at))
    }

    func testWords() {
        XCTAssertEqual(word("Собрал Mac-версию", 2), "Собрал")
        XCTAssertEqual(word("Собрал Mac-версию", 8), "Mac")
        XCTAssertEqual(word("Собрал Mac-версию", 10), "-")
        XCTAssertEqual(word("a  b", 1), "  ")
        XCTAssertEqual(word("let file_name = path.last", 6), "file_name")
        XCTAssertEqual(word("path.last", 1), "path")
        XCTAssertEqual(word("build 0.1.0, ok", 9), "0.1.0")
        XCTAssertEqual(word("it doesn’t", 8), "doesn’t")
        XCTAssertEqual(word("end", 3), "end")
        XCTAssertEqual(word("one\ntwo", 3), "one")
        XCTAssertEqual(word("\ntwo", 0), "")
        XCTAssertEqual(word("a\n\nb", 2), "")
        XCTAssertEqual(word("", 0), "")
        XCTAssertEqual(word("й👍🏽й", 2), "👍🏽")
    }

    func testACutLineIsCopiedWhole() {
        let line = ServerTextLine("abc", rest: "defg")
        let text = DocumentText(text: "x\n" + line.shown + "\ny", originals: [DocumentText.Original(range: NSRange(location: 5, length: 2), text: "defg")])
        XCTAssertEqual(text.copied(NSRange(location: 0, length: text.length)), "x\nabcdefg\ny")
        XCTAssertEqual(text.copied(NSRange(location: 2, length: 2)), "ab")
        XCTAssertEqual(text.copied(NSRange(location: 6, length: 3)), "defg\ny")
    }

    func testChunksCoverEveryLineAndPutTheOpenedLineInTheMiddleOfItsChunk() {
        XCTAssertEqual(DocumentChunks.make(count: 0), [])
        XCTAssertEqual(DocumentChunks.make(count: 90), [0..<40, 40..<80, 80..<90])
        for (count, line) in [(500, 1), (500, 19), (500, 21), (500, 120), (500, 257), (500, 499), (3, 2), (500, 900)] {
            let chunks = DocumentChunks.make(count: count, around: line)
            XCTAssertEqual(chunks.flatMap { Array($0) }, Array(0..<count), "\(count) \(line)")
            XCTAssertTrue(chunks.allSatisfy { $0.count <= 40 }, "\(count) \(line)")
        }
        let own = DocumentChunks.make(count: 500, around: 257).first { $0.contains(256) }
        XCTAssertEqual(own, 236..<276)
    }

    func testLongMarkdownIsSplitIntoPartsThatKeepTheirLinesAndSpaces() {
        let blocks = MarkdownParser.blocks((1...30).map { "Paragraph \($0) of a long document." }.joined(separator: "\n\n"))
        let whole = MarkdownFlow.parts(blocks, gap: 12)
        let split = MarkdownFlow.parts(blocks, gap: 12, limit: 200)
        XCTAssertEqual(whole.count, 1)
        XCTAssertGreaterThan(split.count, 3)
        func lines(_ parts: [MarkdownFlowPart]) -> [MarkdownFlowLine] {
            parts.flatMap { (part: MarkdownFlowPart) -> [MarkdownFlowLine] in
                if case .text(let lines) = part { return lines }
                return []
            }
        }
        XCTAssertEqual(lines(split), lines(whole))
        XCTAssertEqual(split.dropFirst().map(\.spaceBefore), Array(repeating: 12, count: split.count - 1))
    }
}
