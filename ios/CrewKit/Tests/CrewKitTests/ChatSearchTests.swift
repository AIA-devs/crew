import XCTest
@testable import CrewKit

final class ChatSearchTests: XCTestCase {
    private struct Cases: Decodable {
        struct Ranges: Decodable {
            var query: String
            var text: String
            var out: [String]
        }

        struct Markdown: Decodable {
            var text: String
            var query: String
            var found: Bool
        }

        var ranges: [Ranges]
        var markdown: [Markdown]
    }

    private func cases() throws -> Cases {
        try JSONDecoder().decode(Cases.self, from: Data(try Fixture.text("chat-search.json").utf8))
    }

    private func shown(_ markdown: String) -> String {
        MarkdownFlow.parts(MarkdownParser.blocks(markdown)).flatMap { (part: MarkdownFlowPart) -> [String] in
            switch part {
            case .text(let lines): return lines.map { MarkdownParser.plain(MarkdownParser.inline($0.text)) }
            case .code(let text, _, _): return [text]
            case .table(let head, let rows, _, _): return (head + rows.flatMap { $0 }).map { MarkdownParser.plain(MarkdownParser.inline($0)) }
            case .rule: return []
            }
        }.joined(separator: "\n")
    }

    func testTheMarksAreWhatTheServerFinds() throws {
        let all = try cases()
        XCTAssertGreaterThan(all.ranges.count, 8)
        for item in all.ranges {
            let found: [String] = ChatMatch.pattern(item.query).map { pattern in
                ChatMatch.ranges(pattern, in: item.text).map { (item.text as NSString).substring(with: $0) }
            } ?? []
            XCTAssertEqual(found, item.out, "\(item.query) in \(item.text)")
        }
        for item in all.markdown {
            let pattern = try XCTUnwrap(ChatMatch.pattern(item.query))
            XCTAssertEqual(!ChatMatch.ranges(pattern, in: shown(item.text)).isEmpty, item.found, "\(item.query) in \(item.text)")
        }
    }

    private func found(_ text: String, _ ids: [Int], in search: inout ChatSearch) {
        XCTAssertTrue(search.type(text))
        XCTAssertTrue(search.take(.value(ids), serial: search.serial))
    }

    func testStartsAtTheNewestAndStepsBackInTimeAndRound() {
        var search = ChatSearch()
        found("fox", [3, 9, 14], in: &search)
        XCTAssertEqual(search.current, 14)
        XCTAssertEqual(search.label, "1 of 3")
        XCTAssertEqual(search.step(.older), 9)
        XCTAssertEqual(search.step(.older), 3)
        XCTAssertEqual(search.label, "3 of 3")
        XCTAssertEqual(search.step(.older), 14)
        XCTAssertEqual(search.step(.newer), 3)
        XCTAssertEqual(search.step(.newer), 9)
    }

    func testMoreLettersStayWhereHeSteppedToAndAnotherWordStartsOver() {
        var search = ChatSearch()
        found("fo", [3, 9, 14, 20], in: &search)
        search.step(.older)
        search.step(.older)
        XCTAssertEqual(search.current, 9)
        found("fox", [3, 14], in: &search)
        XCTAssertEqual(search.current, 3, "the nearest one at or before where he stands")
        found("fo", [3, 9, 14, 20], in: &search)
        XCTAssertEqual(search.current, 9)
        found("wolf", [2, 5, 30], in: &search)
        XCTAssertEqual(search.current, 30)
        found("wolf p", [], in: &search)
        XCTAssertNil(search.current)
        XCTAssertEqual(search.label, "No matches")
        XCTAssertNil(search.step(.older))
    }

    func testAnAnswerToAnOlderQueryIsDropped() {
        var search = ChatSearch()
        XCTAssertTrue(search.type("a"))
        let old: Int = search.serial
        XCTAssertTrue(search.type("ab"))
        XCTAssertFalse(search.take(.value([1, 2]), serial: old))
        XCTAssertEqual(search.phase, .searching)
        XCTAssertNil(search.label)
        XCTAssertFalse(search.canStep)
        XCTAssertTrue(search.take(.value([2]), serial: search.serial))
        XCTAssertEqual(search.label, "1 of 1")
        XCTAssertFalse(search.type("ab "), "a space at the end asks nothing new")
        XCTAssertEqual(search.label, "1 of 1")
        XCTAssertTrue(search.type("  "))
        XCTAssertEqual(search.phase, .empty)
        XCTAssertFalse(search.take(.value([2]), serial: search.serial))
    }

    func testAnOldServerABrokenLineAndARefusalAreSaidPlainly() {
        func label(_ reply: ChatSearchReply<[Int]>) -> String? {
            var search = ChatSearch()
            _ = search.type("a")
            search.take(reply, serial: search.serial)
            XCTAssertEqual(search.canStep, search.current != nil)
            return search.label
        }
        XCTAssertEqual(label(ChatSearchEndpoint.found(Data(#"{"ok":false,"error":"not found"}"#.utf8), status: 404)), "This server can’t search yet")
        XCTAssertEqual(label(.failed(.offline)), "No connection")
        XCTAssertEqual(label(ChatSearchEndpoint.found(Data(#"{"ok":false,"error":"No such agent."}"#.utf8), status: 400)), "No such agent.")
        XCTAssertEqual(label(ChatSearchEndpoint.found(Data("<html>".utf8), status: 200)), "The answer wasn’t understood")
        XCTAssertEqual(label(ChatSearchEndpoint.found(Data(#"{"ok":true,"ids":[4,2]}"#.utf8), status: 200)), "1 of 2")
    }

    func testTheAddresses() {
        let socket = URL(string: "wss://crew.example.ts.net:8443/ws")!
        XCTAssertEqual(ChatSearchEndpoint.search(socket: socket, agentId: "rvn", query: "ёж & co")?.absoluteString, "https://crew.example.ts.net:8443/api/chat/search?agent=rvn&q=%D1%91%D0%B6%20%26%20co")
        XCTAssertEqual(ChatSearchEndpoint.around(socket: socket, agentId: "rvn", id: 7)?.absoluteString, "https://crew.example.ts.net:8443/api/chat/messages?agent=rvn&around=7")
        XCTAssertEqual(ChatSearchEndpoint.beside(socket: socket, agentId: "rvn", side: .older, id: 7)?.absoluteString, "https://crew.example.ts.net:8443/api/chat/messages?agent=rvn&before=7")
        XCTAssertEqual(ChatSearchEndpoint.beside(socket: socket, agentId: "rvn", side: .newer, id: 7)?.absoluteString, "https://crew.example.ts.net:8443/api/chat/messages?agent=rvn&after=7")
    }

    private func message(_ id: Int, _ text: String = "x") -> Message {
        Message(id: id, agentId: "a", role: .agent, kind: .text, body: .object(["text": .string(text), "via": .string("text")]), createdAt: "2026-12-01T10:00:00.000Z")
    }

    private func page(_ ids: ClosedRange<Int>, older: Bool = true, newer: Bool = true) -> ChatHistoryPage {
        ChatHistoryPage(messages: ids.map { message($0) }, older: older, newer: newer)
    }

    func testFoundHistoryStandsAboveTheLoadedOneUntilTheyMeet() {
        let live: [Message] = (200...210).map { message($0, "live") }
        var history = ChatHistory(page(50...60))
        var view = history.together(with: live, from: 200)
        XCTAssertEqual(view.messages.map(\.id), Array(50...60) + Array(200...210))
        XCTAssertEqual(view.olderBefore, 50)
        XCTAssertEqual(view.newerAfter, 60)
        history.add(page(1...49, older: false), .older)
        history.add(page(61...199), .newer)
        view = history.together(with: live, from: 200)
        XCTAssertNil(view.olderBefore)
        XCTAssertEqual(view.newerAfter, 199, "199 is not known to be next to 200")
        history.add(page(200...205), .newer)
        view = history.together(with: live, from: 200)
        XCTAssertNil(view.newerAfter)
        XCTAssertEqual(view.messages.map(\.id), Array(1...210))
        XCTAssertEqual(view.messages.last { $0.id == 205 }?.text, "live", "the live copy of a message wins")
        XCTAssertEqual(history.together(with: Array(live.suffix(3)), from: 208).newerAfter, 205, "the loaded list let go of its oldest messages")
    }

    func testAnUpdateOfAnOldMessageDoesNotCloseTheGap() {
        var state = CrewState()
        state.apply(.snapshot(agents: [], messages: ["a": (200...210).map { message($0) }]))
        XCTAssertEqual(state.historyStart["a"], 200)
        state.apply(.message(message(55, "answered")))
        XCTAssertEqual(state.messages(for: "a").first?.id, 55)
        XCTAssertEqual(state.historyStart["a"], 200)
        let view = ChatHistory(page(50...60)).together(with: state.messages(for: "a"), from: state.historyStart["a"])
        XCTAssertEqual(view.newerAfter, 60)
        XCTAssertEqual(view.messages.first { $0.id == 55 }?.text, "answered")
        for id in 211...900 { state.apply(.message(message(id))) }
        XCTAssertEqual(state.historyStart["a"], state.messages(for: "a").first?.id)
        state.apply(.snapshot(agents: [], messages: ["a": (1000...1199).map { message($0) }]))
        XCTAssertEqual(state.historyStart["a"], 1000)
    }

    func testAPageThatMeetsTheHeldOneJoinsItAndAFarOneTakesItsPlace() {
        let held = ChatHistory(page(50...60))
        let above = held.joined(page(30...52, older: false))
        XCTAssertEqual(above.messages.map(\.id), Array(30...60))
        XCTAssertFalse(above.older)
        XCTAssertTrue(above.newer)
        let below = held.joined(page(60...70, newer: false))
        XCTAssertEqual(below.messages.map(\.id), Array(50...70))
        XCTAssertTrue(below.older)
        XCTAssertFalse(below.newer)
        XCTAssertEqual(held.joined(page(52...55, older: false, newer: false)), held)
        XCTAssertEqual(held.joined(page(10...49)).messages.map(\.id), Array(10...49), "nothing says that 49 and 50 are neighbours")
    }

    func testTheGapsStandBesideTheirMessagesAndAboveTheDay() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        func items(_ view: ChatHistoryView, typing: Bool = false) -> [TimelineItem] {
            CrewState.timeline(messages: view.messages, pending: [], typing: typing, now: Date(timeIntervalSince1970: 1_790_000_000), calendar: calendar)
        }
        var later = message(200)
        later.createdAt = "2026-12-05T10:00:00.000Z"
        let view = ChatHistory(page(50...51)).together(with: [message(20), later], from: 200)
        let shown = items(view)
        XCTAssertEqual(shown.count, 6)
        XCTAssertEqual(view.gaps(in: shown), [.older: 2, .newer: 4], "day, 20, 50, 51, day, 200")
        XCTAssertEqual(ChatHistoryView(messages: view.messages).gaps(in: shown), [:])
        let first = ChatHistory(page(50...51)).together(with: [], from: nil)
        XCTAssertEqual(first.gaps(in: items(first)), [.older: 0, .newer: 3])
        XCTAssertEqual(first.gaps(in: items(first, typing: true)), [.older: 0, .newer: 3])
    }
}
