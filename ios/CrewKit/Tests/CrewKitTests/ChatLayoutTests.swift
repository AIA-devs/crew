import Foundation
import XCTest
@testable import CrewKit

final class ChatLayoutTests: XCTestCase {
    func text(_ id: Int, _ role: MessageRole, via: String = "text") -> Message {
        Message(id: id, agentId: "rvn", role: role, kind: .text, body: ["text": .string("m\(id)"), "via": .string(via)], createdAt: "2026-12-02T09:00:00.000Z")
    }

    func message(_ id: Int, _ role: MessageRole, _ kind: MessageKind, _ body: JSONValue = ["text": "x"]) -> Message {
        Message(id: id, agentId: "rvn", role: role, kind: kind, body: body, createdAt: "2026-12-02T09:00:00.000Z")
    }

    func testReadMessageIdDecodes() throws {
        let present = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"rvn","name":"RVN","unread":2,"readMessageId":41}"#.utf8))
        XCTAssertEqual(present.readMessageId, 41)
        XCTAssertEqual(present.unread, 2)
        let missing = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"rvn","name":"RVN"}"#.utf8))
        XCTAssertNil(missing.readMessageId)
        let invalid = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"rvn","readMessageId":"x"}"#.utf8))
        XCTAssertNil(invalid.readMessageId)
        guard case .agent(let fixture) = try Fixture.frame("agent-read.json") else { return XCTFail("not an agent frame") }
        XCTAssertNil(fixture.readMessageId)
        XCTAssertNil(AgentView(id: "rvn", name: "RVN").readMessageId)
        let built = AgentView(id: "rvn", name: "RVN", unread: 1, readMessageId: 7)
        let roundTrip = try JSONDecoder().decode(AgentView.self, from: JSONEncoder().encode(built))
        XCTAssertEqual(roundTrip.readMessageId, 7)
        XCTAssertEqual(roundTrip, built)
    }

    func testUnreadRuleSkipsCallTextsAndAndrei() {
        let list = [
            text(1, .andrei),
            text(2, .agent),
            text(3, .agent, via: "call"),
            message(4, .system, .notice),
            text(5, .agent),
            text(6, .andrei),
            message(7, .agent, .question, ["questionId": "q1", "status": "open"]),
        ]
        XCTAssertFalse(UnreadRule.counts(list[0]))
        XCTAssertTrue(UnreadRule.counts(list[1]))
        XCTAssertFalse(UnreadRule.counts(list[2]))
        XCTAssertFalse(UnreadRule.counts(list[3]))
        XCTAssertTrue(UnreadRule.counts(list[6]))
        XCTAssertTrue(UnreadRule.counts(message(8, .agent, .secret, ["status": "pending"])))
        XCTAssertNil(UnreadRule.firstUnread(list, after: nil))
        XCTAssertEqual(UnreadRule.firstUnread(list, after: 0), 2)
        XCTAssertEqual(UnreadRule.firstUnread(list, after: 2), 5)
        XCTAssertEqual(UnreadRule.firstUnread(list, after: 5), 7)
        XCTAssertNil(UnreadRule.firstUnread(list, after: 7))
        XCTAssertNil(UnreadRule.firstUnread([text(10, .andrei), text(11, .agent, via: "call")], after: 9))
    }

    func testDividerIsPlacedOnlyWithUnreadMessages() {
        let list = [text(1, .andrei), text(2, .agent), text(3, .agent, via: "call"), message(4, .system, .notice), text(5, .agent), text(6, .agent)]
        XCTAssertNil(UnreadDivider().messageId)
        XCTAssertFalse(UnreadDivider().isBefore(list[1]))
        XCTAssertNil(UnreadDivider(mark: UnreadMark(unread: 0, readMessageId: 2), messages: list).messageId)
        XCTAssertNil(UnreadDivider(mark: UnreadMark(unread: 2, readMessageId: nil), messages: list).messageId)
        let divider = UnreadDivider(mark: UnreadMark(unread: 2, readMessageId: 2), messages: list)
        XCTAssertEqual(divider.messageId, 5)
        XCTAssertTrue(divider.isBefore(list[4]))
        XCTAssertFalse(divider.isBefore(list[5]))
        XCTAssertEqual(UnreadDivider.itemId, "unread")

        XCTAssertEqual(UnreadMark(agent: nil), UnreadMark(unread: 0, readMessageId: nil))
        let agent = AgentView(id: "rvn", name: "RVN", unread: 3, readMessageId: 1)
        XCTAssertEqual(UnreadMark(agent: agent), UnreadMark(unread: 3, readMessageId: 1))
        XCTAssertEqual(UnreadDivider(mark: UnreadMark(agent: agent), messages: list).messageId, 2)
    }

    func testRegainedMovesTheLineOnlyWhenThereIsSomethingNewer() {
        var list = [text(1, .andrei), text(2, .agent), text(3, .agent)]
        var divider = UnreadDivider(mark: UnreadMark(unread: 2, readMessageId: 1), messages: list)
        XCTAssertEqual(divider.messageId, 2)
        XCTAssertFalse(divider.regained(agent: AgentView(id: "rvn", name: "RVN", unread: 0, readMessageId: 3), messages: list))
        XCTAssertEqual(divider.messageId, 2)
        XCTAssertFalse(divider.regained(agent: AgentView(id: "rvn", name: "RVN", unread: 2, readMessageId: 1), messages: list))
        XCTAssertEqual(divider.messageId, 2)
        XCTAssertFalse(divider.regained(agent: nil, messages: list))
        list.append(text(4, .andrei))
        list.append(text(5, .agent, via: "call"))
        list.append(text(6, .agent))
        XCTAssertTrue(divider.regained(agent: AgentView(id: "rvn", name: "RVN", unread: 1, readMessageId: 4), messages: list))
        XCTAssertEqual(divider.messageId, 6)
        XCTAssertFalse(divider.regained(agent: AgentView(id: "rvn", name: "RVN", unread: 1, readMessageId: 6), messages: list))
        XCTAssertEqual(divider.messageId, 6)
        XCTAssertFalse(divider.regained(agent: AgentView(id: "rvn", name: "RVN", unread: 1), messages: list))
        XCTAssertEqual(divider.messageId, 6)
    }

    func testBubbleSides() {
        var outbox = Outbox()
        let pending = outbox.addText(agentId: "rvn", text: "hi", now: Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertEqual(TimelineItem.message(text(1, .andrei)).bubbleSide, .mine)
        XCTAssertEqual(TimelineItem.message(text(2, .agent)).bubbleSide, .theirs)
        XCTAssertNil(TimelineItem.message(text(3, .agent, via: "call")).bubbleSide)
        XCTAssertNil(TimelineItem.message(text(4, .system)).bubbleSide)
        XCTAssertNil(TimelineItem.message(message(5, .agent, .question)).bubbleSide)
        XCTAssertNil(TimelineItem.message(message(6, .agent, .call)).bubbleSide)
        XCTAssertNil(TimelineItem.message(message(7, .system, .notice)).bubbleSide)
        XCTAssertNil(TimelineItem.message(message(8, .agent, .secret)).bubbleSide)
        XCTAssertEqual(TimelineItem.message(message(9, .agent, MessageKind(rawValue: "poll"))).bubbleSide, .theirs)
        XCTAssertEqual(TimelineItem.pending(pending).bubbleSide, .mine)
        XCTAssertEqual(TimelineItem.typing.bubbleSide, .theirs)
        XCTAssertNil(TimelineItem.day(DayPill(key: "2026-12-2", label: "Today")).bubbleSide)
    }

    func testGroupingRunsBreaksAndTails() {
        var outbox = Outbox()
        let pending = outbox.addText(agentId: "rvn", text: "hi", now: Date(timeIntervalSince1970: 1_800_000_000))
        let items: [TimelineItem] = [
            .day(DayPill(key: "2026-12-1", label: "Yesterday")),
            .message(text(1, .andrei)),
            .message(text(2, .andrei)),
            .message(text(3, .agent)),
            .message(text(4, .agent)),
            .message(text(5, .agent)),
            .message(message(6, .system, .notice)),
            .message(text(7, .agent)),
            .message(message(8, .agent, .question, ["questionId": "q1"])),
            .message(text(9, .agent)),
            .message(message(10, .agent, .secret, ["status": "pending"])),
            .message(text(11, .agent)),
            .day(DayPill(key: "2026-12-2", label: "Today")),
            .message(text(12, .andrei)),
            .pending(pending),
            .typing,
        ]
        let layout = BubbleGrouping.layout(items)
        XCTAssertEqual(layout.count, items.count)
        func check(_ id: String, _ side: BubbleSide?, _ start: Bool, _ tail: Bool, line: UInt = #line) {
            XCTAssertEqual(layout[id], BubbleLayout(side: side, groupStart: start, tail: tail), id, line: line)
        }
        check("d2026-12-1", nil, true, false)
        check("m1", .mine, true, false)
        check("m2", .mine, false, true)
        check("m3", .theirs, true, false)
        check("m4", .theirs, false, false)
        check("m5", .theirs, false, true)
        check("m6", nil, true, false)
        check("m7", .theirs, true, true)
        check("m8", nil, true, false)
        check("m9", .theirs, true, true)
        check("m10", nil, true, false)
        check("m11", .theirs, true, true)
        check("d2026-12-2", nil, true, false)
        check("m12", .mine, true, false)
        check("p\(pending.clientId)", .mine, false, true)
        check("typing", .theirs, true, true)

        let broken = BubbleGrouping.layout(items, breaks: ["m4"])
        XCTAssertEqual(broken["m3"], BubbleLayout(side: .theirs, groupStart: true, tail: true))
        XCTAssertEqual(broken["m4"], BubbleLayout(side: .theirs, groupStart: true, tail: false))
        XCTAssertEqual(broken["m5"], BubbleLayout(side: .theirs, groupStart: false, tail: true))
        XCTAssertEqual(broken["m1"], layout["m1"])
        XCTAssertEqual(BubbleGrouping.layout([]), [:])
        XCTAssertEqual(BubbleGrouping.layout([.typing]), ["typing": BubbleLayout(side: .theirs, groupStart: true, tail: true)])
    }

    func testChatTailHoldsTheLastRowsAndMovesOnlyEveryTwentyFourRows() {
        XCTAssertEqual(ChatTail.start(count: 0), 0)
        XCTAssertEqual(ChatTail.start(count: 5), 0)
        XCTAssertEqual(ChatTail.start(count: 47), 0)
        XCTAssertEqual(ChatTail.start(count: 48), 24)
        XCTAssertEqual(ChatTail.start(count: 600), 576)
        var moves: [Int] = []
        for count in 1...200 {
            let start: Int = ChatTail.start(count: count)
            XCTAssertGreaterThanOrEqual(count - start, min(count, ChatTail.rows))
            XCTAssertLessThan(count - start, 2 * ChatTail.rows)
            XCTAssertEqual(start % ChatTail.rows, 0)
            if count > 1, start != ChatTail.start(count: count - 1) {
                moves.append(count)
            }
        }
        XCTAssertEqual(moves, [48, 72, 96, 120, 144, 168, 192])
    }

    func testChatPagesSplitTheRowsBeforeTheTailIntoStacksOfTwentyFourThatStayPut() {
        XCTAssertEqual(ChatTail.pages(before: 0), [])
        XCTAssertEqual(ChatTail.pages(before: 24), [0..<24])
        XCTAssertEqual(ChatTail.pages(before: 144), [0..<24, 24..<48, 48..<72, 72..<96, 96..<120, 120..<144])
        XCTAssertEqual(ChatTail.pages(before: 10), [0..<10])
        for count in 1...200 {
            let tail: Int = ChatTail.start(count: count)
            let pages: [Range<Int>] = ChatTail.pages(before: tail)
            XCTAssertEqual(pages.reduce(0) { $0 + $1.count }, tail)
            XCTAssertTrue(pages.allSatisfy { $0.count == ChatTail.rows })
            XCTAssertEqual(pages.first?.lowerBound ?? 0, 0)
            XCTAssertEqual(pages.last?.upperBound ?? 0, tail)
            for index in 0..<tail {
                XCTAssertTrue(pages.contains { $0.lowerBound == ChatTail.pageStart(index) && $0.contains(index) })
            }
        }
    }

    func testWideChatsCapBubblesAtHalfTheirWidth() {
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 1600, gutter: 16, sideInset: 64), 800)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 910, gutter: 16, sideInset: 64), 455)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 560, gutter: 16, sideInset: 64), 400)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 400, gutter: 16, sideInset: 64), 304)
        XCTAssertNil(BubbleWidth.cap(chatWidth: 0, gutter: 16, sideInset: 64))
    }

    func testBubblesKeepTheirWidthWhenTheAgentPageOpens() {
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 910, gutter: 16, sideInset: 64, beside: 340), 455)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 1580, gutter: 16, sideInset: 64, beside: 340), 790)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 800, gutter: 16, sideInset: 64, beside: 340), 364)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 600, gutter: 16, sideInset: 64, beside: 340), 280)
        XCTAssertEqual(BubbleWidth.cap(chatWidth: 300, gutter: 16, sideInset: 64, beside: 340), 204)
        XCTAssertNil(BubbleWidth.cap(chatWidth: 0, gutter: 16, sideInset: 64, beside: 340))
    }

    func testCardsFitTheChatBesideTheAgentPage() {
        XCTAssertEqual(BubbleWidth.card(chatWidth: 1580, sideInset: 12, beside: 340), 640)
        XCTAssertEqual(BubbleWidth.card(chatWidth: 910, sideInset: 12, beside: 340), 546)
        XCTAssertEqual(BubbleWidth.card(chatWidth: 600, sideInset: 12, beside: 340), 300)
        XCTAssertEqual(BubbleWidth.card(chatWidth: 280, sideInset: 12, beside: 340), 256)
        XCTAssertNil(BubbleWidth.card(chatWidth: 0, sideInset: 12, beside: 340))
    }

    func testFilePaneTakesHalfTheDetailAndKeepsBothSidesUsable() {
        XCTAssertEqual(FilePaneWidth.pane(stored: 0, detail: 1580), 790)
        XCTAssertEqual(FilePaneWidth.pane(stored: 0, detail: 841), 421)
        XCTAssertEqual(FilePaneWidth.pane(stored: 500, detail: 1580), 500)
        XCTAssertEqual(FilePaneWidth.pane(stored: 100, detail: 1580), 360)
        XCTAssertEqual(FilePaneWidth.pane(stored: 1500, detail: 1580), 1220)
        XCTAssertEqual(FilePaneWidth.pane(stored: 500, detail: 800), 440)
        XCTAssertEqual(FilePaneWidth.pane(stored: 0, detail: 720), 360)
        XCTAssertEqual(FilePaneWidth.pane(stored: 900, detail: 700), 360)
        XCTAssertEqual(FilePaneWidth.pane(stored: 0, detail: 620), 320)
        XCTAssertEqual(FilePaneWidth.pane(stored: 0, detail: 0), 360)
    }

    func testInterfaceZoomStepsThroughFixedLevelsAndKeepsTheWindowUsable() {
        XCTAssertEqual(InterfaceZoom.level(0), InterfaceZoom.standard)
        XCTAssertEqual(InterfaceZoom.level(.nan), InterfaceZoom.standard)
        XCTAssertEqual(InterfaceZoom.level(1.16), 1.15)
        XCTAssertEqual(InterfaceZoom.level(9), 2)
        XCTAssertEqual(InterfaceZoom.step(InterfaceZoom.standard, by: 1), 1.23)
        XCTAssertEqual(InterfaceZoom.step(InterfaceZoom.standard, by: -2), 1)
        XCTAssertEqual(InterfaceZoom.step(1.16, by: 1), 1.23)
        XCTAssertEqual(InterfaceZoom.step(2, by: 1), 2)
        XCTAssertEqual(InterfaceZoom.step(0.85, by: -1), 0.85)
        XCTAssertFalse(InterfaceZoom.canStep(2, by: 1))
        XCTAssertTrue(InterfaceZoom.canStep(2, by: -1))
        XCTAssertFalse(InterfaceZoom.canStep(0.85, by: -1))
        let base: (width: Double, height: Double) = (860, 560)
        let wide: (width: Double, height: Double) = (1909, 1241)
        XCTAssertTrue(InterfaceZoom.minimumWindow(base: base, zoom: 1, screen: wide) == (860, 560))
        XCTAssertTrue(InterfaceZoom.minimumWindow(base: base, zoom: 1.5, screen: wide) == (1290, 840))
        XCTAssertTrue(InterfaceZoom.minimumWindow(base: base, zoom: 2, screen: wide) == (1718, 1117))
        XCTAssertTrue(InterfaceZoom.minimumWindow(base: base, zoom: 2, screen: (800, 500)) == (800, 500))
        XCTAssertTrue(InterfaceZoom.minimumWindow(base: base, zoom: 1.5, screen: (0, 0)) == (1290, 840))
    }

    func testMacSheetsTakeALargeShareOfTheWindow() {
        XCTAssertEqual(SheetSize.fitting(.form, windowWidth: 1909, windowHeight: 1195), SheetSize(width: 1107, height: 1052))
        XCTAssertEqual(SheetSize.fitting(.form, windowWidth: 1662, windowHeight: 1117), SheetSize(width: 964, height: 983))
        XCTAssertEqual(SheetSize.fitting(.form, windowWidth: 1169, windowHeight: 779), SheetSize(width: 800, height: 686))
        XCTAssertEqual(SheetSize.fitting(.form, windowWidth: 3000, windowHeight: 2000), SheetSize(width: 1120, height: 1200))
        XCTAssertEqual(SheetSize.fitting(.document, windowWidth: 1909, windowHeight: 1195), SheetSize(width: 1374, height: 1076))
        XCTAssertEqual(SheetSize.fitting(.document, windowWidth: 1169, windowHeight: 779), SheetSize(width: 880, height: 701))
        XCTAssertEqual(SheetSize.fitting(.compact, windowWidth: 1662, windowHeight: 1117), SheetSize(width: 765, height: 715))
        XCTAssertEqual(SheetSize.fitting(.document, windowWidth: 700, windowHeight: 500), SheetSize(width: 620, height: 452))
        XCTAssertNil(SheetSize.fitting(.form, windowWidth: 0, windowHeight: 800))
    }

    func testPhotosFillTheBubbleWidthTheTextGives() {
        XCTAssertEqual(PhotoLayout.bubbleWidth(content: 40, limit: 600), 300)
        XCTAssertEqual(PhotoLayout.bubbleWidth(content: 900, limit: 600), 600)
        XCTAssertEqual(PhotoLayout.bubbleWidth(content: 420, limit: 600), 420)
        XCTAssertEqual(PhotoLayout.bubbleWidth(content: 40, limit: 250), 250)
        XCTAssertEqual(PhotoLayout.frames(count: 1, ratio: 390.0 / 844.0, width: 450), [PhotoFrame(x: 0, y: 0, width: 450, height: 340)])
        XCTAssertEqual(PhotoLayout.frames(count: 1, ratio: 1.5, width: 300), [PhotoFrame(x: 0, y: 0, width: 300, height: 200)])
        XCTAssertEqual(PhotoLayout.frames(count: 3, ratio: nil, width: 450), [
            PhotoFrame(x: 0, y: 0, width: 223, height: 170),
            PhotoFrame(x: 226, y: 0, width: 223, height: 170),
            PhotoFrame(x: 0, y: 173, width: 450, height: 170),
        ])
        XCTAssertEqual(PhotoLayout.height(count: 2, ratio: nil, width: 300), 148)
        XCTAssertEqual(PhotoLayout.frames(count: 0, ratio: nil, width: 300), [])
    }

    func testPendingSecretCardFromASubAgent() throws {
        let card = try XCTUnwrap(try Fixture.message("message-secret.json").secret)
        XCTAssertEqual(card.requestId, "req-1")
        XCTAssertEqual(card.label, "GitHub token")
        XCTAssertEqual(card.reason, "To open the pull request")
        XCTAssertEqual(card.url, "https://github.com/settings/tokens")
        XCTAssertEqual(card.placeholder, "ghp_…")
        XCTAssertEqual(card.delivery, "file")
        XCTAssertEqual(card.status, .pending)
        XCTAssertTrue(card.isPending)
        XCTAssertNil(card.answeredAt)
        XCTAssertEqual(card.fromTitle, "vw-311 · Fix the login form")
        XCTAssertEqual(card.link, "https://t3.example/threads/thread-sub-1")
        XCTAssertEqual(card.text, "Needs a secret: GitHub token. Enter it on Crew’s web page, or in T3.")
        XCTAssertEqual(card.deliveryText, "Kept out of chat, in a private file this agent’s commands can read for 24 hours")
        XCTAssertEqual(card.statusText, "Waiting for the secret")
    }

    func testAnsweredSecretCardsAndBadURLs() throws {
        let saved = try XCTUnwrap(message(21, .agent, .secret, [
            "requestId": "req-2", "label": "API key", "reason": "r", "url": "javascript:alert(1)", "delivery": "ref",
            "status": "saved", "answeredAt": "2026-12-02T09:30:00.000Z", "from": ["kind": "agent"], "link": "https://t3/x", "text": "Secret “API key”: saved securely.",
        ]).secret)
        XCTAssertEqual(saved.status, .saved)
        XCTAssertFalse(saved.isPending)
        XCTAssertNil(saved.url)
        XCTAssertNil(saved.fromTitle)
        XCTAssertEqual(saved.answeredAt, "2026-12-02T09:30:00.000Z")
        XCTAssertEqual(saved.statusText, "Saved securely and kept private")
        XCTAssertEqual(saved.deliveryText, "Stored securely, never shown to the agent")

        let declined = try XCTUnwrap(message(22, .agent, .secret, ["status": "declined", "url": "ftp://files.example/x", "from": ["kind": "linked", "title": "Night job"]]).secret)
        XCTAssertEqual(declined.statusText, "Declined")
        XCTAssertNil(declined.url)
        XCTAssertEqual(declined.fromTitle, "Night job")
        XCTAssertEqual(declined.delivery, "ref")
        XCTAssertEqual(declined.requestId, "")

        let ended = try XCTUnwrap(message(23, .agent, .secret, ["status": "cancelled", "url": "https://"]).secret)
        XCTAssertEqual(ended.statusText, "Request ended")
        XCTAssertNil(ended.url)

        let odd = try XCTUnwrap(message(24, .agent, .secret, ["status": "weird", "url": "HTTP://Example.com/a", "from": ["kind": "sub-agent", "title": "  "]]).secret)
        XCTAssertEqual(odd.status, .pending)
        XCTAssertEqual(odd.url, "HTTP://Example.com/a")
        XCTAssertNil(odd.fromTitle)

        XCTAssertNil(message(25, .agent, .text).secret)
        XCTAssertNil(message(26, .system, .notice, ["status": "pending"]).secret)
    }

    func testBackCountSumsTheOtherChats() {
        var state = CrewState()
        state.agents = [
            AgentView(id: "rvn", name: "RVN", unread: 3, attention: 0),
            AgentView(id: "heartbit", name: "Heartbit", unread: 2, attention: 1),
            AgentView(id: "recapp", name: "Recapp"),
            AgentView(id: "open", name: "Open", unread: 5, attention: 2),
        ]
        XCTAssertEqual(state.backCount(excluding: "open"), 4)
        XCTAssertEqual(state.backCount(excluding: "rvn"), 3)
        XCTAssertEqual(state.backCount(excluding: "nobody"), 6)
        XCTAssertEqual(CrewState().backCount(excluding: "rvn"), 0)
    }

    func testTypingLabelFollowsTheActivity() {
        var state = CrewState()
        state.agents = [
            AgentView(id: "web", name: "Web", status: .working, activity: AgentActivity(kind: .web, at: "")),
            AgentView(id: "bare", name: "Bare", status: .working),
            AgentView(id: "idle", name: "Idle", status: .idle, activity: AgentActivity(kind: .tools, at: "")),
            AgentView(id: "refresh", name: "Refresh", status: .refreshing, activity: AgentActivity(kind: .memory, at: "")),
            AgentView(id: "odd", name: "Odd", status: .working, activity: AgentActivity(kind: ActivityKind(rawValue: "new"), at: "")),
        ]
        XCTAssertEqual(state.typingLabel(agentId: "web"), "Searching the web")
        XCTAssertNil(state.typingLabel(agentId: "bare"))
        XCTAssertNil(state.typingLabel(agentId: "idle"))
        XCTAssertNil(state.typingLabel(agentId: "refresh"))
        XCTAssertEqual(state.typingLabel(agentId: "odd"), "Thinking")
        XCTAssertNil(state.typingLabel(agentId: "missing"))
        XCTAssertEqual(state.typingActivity(agentId: "web"), .web)
        XCTAssertEqual(state.typingActivity(agentId: "web")?.tone, .blue)
        XCTAssertNil(state.typingActivity(agentId: "bare"))
        XCTAssertNil(state.typingActivity(agentId: "idle"))
        XCTAssertEqual(state.typingActivity(agentId: "odd")?.tone, .accent)
    }

    func testComposerGrowsToSixLinesThenScrolls() {
        XCTAssertEqual(ComposerLayout.height(content: 0, lineHeight: 20.3), 21)
        XCTAssertEqual(ComposerLayout.height(content: 40.6, lineHeight: 20.3), 41)
        XCTAssertEqual(ComposerLayout.height(content: 121.8, lineHeight: 20.3), 122)
        XCTAssertEqual(ComposerLayout.height(content: 4000, lineHeight: 20.3), 122)
    }

    func testComposerKeepsTheCaretInViewAndNeverScrollsPastTheText() {
        XCTAssertEqual(ComposerLayout.offset(current: 0, content: 812, visible: 122, caret: 792...812), 690)
        XCTAssertEqual(ComposerLayout.offset(current: 790, content: 812, visible: 122, caret: 792...812), 690)
        XCTAssertEqual(ComposerLayout.offset(current: 300, content: 812, visible: 122, caret: 100...120), 100)
        XCTAssertEqual(ComposerLayout.offset(current: 300, content: 812, visible: 122, caret: 340...360), 300)
        XCTAssertEqual(ComposerLayout.offset(current: 300, content: 812, visible: 122), 300)
        XCTAssertEqual(ComposerLayout.offset(current: 20, content: 61, visible: 61, caret: 40...61), 0)
        XCTAssertEqual(ComposerLayout.offset(current: 150, content: 200, visible: 122), 78)
        XCTAssertEqual(ComposerLayout.offset(current: -8, content: 812, visible: 122), 0)
        XCTAssertEqual(ComposerLayout.offset(current: 0, content: 812, visible: 10, caret: 790...812), 790)
    }
}
