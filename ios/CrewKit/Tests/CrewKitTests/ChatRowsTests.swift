import XCTest
@testable import CrewKit

final class ChatRowsTests: XCTestCase {
    private func message(_ id: Int, _ role: MessageRole = .agent, _ kind: MessageKind = .text, text: String = "x") -> Message {
        Message(id: id, agentId: "rvn", role: role, kind: kind, body: ["text": .string(text)], createdAt: "2026-12-21T09:00:00.000Z")
    }

    private func pending(_ clientId: String, text: String = "x") -> OutboxItem {
        OutboxItem(clientId: clientId, kind: .text, agentId: "rvn", text: text, createdAt: Date(timeIntervalSince1970: 0), failed: false, frame: .read(agentId: "rvn"))
    }

    func testArrivalsCountNewMessagesAlsoAboveTheActivityLine() {
        let old: [TimelineItem] = [.message(message(1)), .message(message(2, .andrei)), .typing]
        XCTAssertEqual(ChatArrival.between(old, old), ChatArrival())
        XCTAssertEqual(ChatArrival.between(old, [.message(message(1)), .message(message(2, .andrei)), .message(message(3)), .message(message(4)), .typing]), ChatArrival(theirs: 2))
        XCTAssertEqual(ChatArrival.between([.message(message(1))], [.message(message(1)), .typing]), ChatArrival())
        XCTAssertEqual(ChatArrival.between([.message(message(5))], [.message(message(3)), .message(message(4)), .message(message(5))]), ChatArrival())
        XCTAssertEqual(ChatArrival.between([.message(message(5))], [.message(message(5)), .message(message(6, .system, .notice))]), ChatArrival())
    }

    func testASendCountsOnceAndItsConfirmationDoesNotCountAgain() {
        let before: [TimelineItem] = [.message(message(1))]
        let sent: [TimelineItem] = before + [.pending(pending("a"))]
        XCTAssertEqual(ChatArrival.between(before, sent), ChatArrival(mine: true))
        XCTAssertEqual(ChatArrival.between(sent, before + [.message(message(2, .andrei))]), ChatArrival())
        XCTAssertEqual(ChatArrival.between(sent, before + [.message(message(2, .andrei)), .message(message(3))]), ChatArrival(theirs: 1))
        XCTAssertEqual(ChatArrival.between(sent, sent + [.pending(pending("b"))]), ChatArrival(mine: true))
        XCTAssertEqual(ChatArrival.between(before, before + [.message(message(2, .andrei))]), ChatArrival(mine: true))
    }

    func testHisOlderMessagesFromAnotherDeviceAreNotASend() {
        let before: [TimelineItem] = [.message(message(1))]
        XCTAssertEqual(ChatArrival.between(before, before + [.message(message(2, .andrei)), .message(message(3)), .typing]), ChatArrival(theirs: 1))
        XCTAssertEqual(ChatArrival.between(before, before + [.message(message(2)), .message(message(3, .andrei)), .typing]), ChatArrival(mine: true, theirs: 1))
    }

    func testRowHeightGuessesFollowTheText() {
        let short: Double = ChatRowHeight.guess(.message(message(1, text: "Ok")), width: 300)
        let long: Double = ChatRowHeight.guess(.message(message(2, text: String(repeating: "word ", count: 400))), width: 300)
        XCTAssertEqual(short, 42, accuracy: 0.1)
        XCTAssertGreaterThan(long, 1000)
        XCTAssertGreaterThan(long, ChatRowHeight.guess(.message(message(2, text: String(repeating: "word ", count: 400))), width: 600) * 1.7)
        XCTAssertEqual(ChatRowHeight.lines("a\n\nb", width: 300), 3)
        XCTAssertEqual(ChatRowHeight.lines("", width: 300), 1)
        XCTAssertGreaterThan(ChatRowHeight.guess(.message(message(1, .agent, .question)), width: 300), 100)
    }

    private func state(unread: Int, read: Int?, messages: ClosedRange<Int>) -> CrewState {
        var state: CrewState = CrewState()
        state.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", unread: unread, readMessageId: read)], messages: ["rvn": messages.map { message($0) }]))
        return state
    }

    private func reopened(_ state: CrewState) -> CrewState {
        CachedCrew(state: state).restored()
    }

    func testAChatOpenedFromTheSavedCopyTakesTheUnreadLineOfTheFirstLiveData() {
        var app: CrewState = reopened(state(unread: 2, read: 8, messages: 1...10))
        XCTAssertFalse(app.fresh)
        var opening: UnreadOpening = UnreadOpening(state: app, agentId: "rvn")
        XCTAssertEqual(opening.divider.messageId, 9)
        XCTAssertFalse(opening.confirmed)
        app.connection = .open
        XCTAssertFalse(opening.confirm(state: app, agentId: "rvn"))
        XCTAssertEqual(opening.divider.messageId, 9)

        app.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", unread: 0, readMessageId: 10)], messages: ["rvn": (1...10).map { message($0) }]))
        XCTAssertTrue(app.fresh)
        XCTAssertTrue(opening.confirm(state: app, agentId: "rvn"))
        XCTAssertNil(opening.divider.messageId)
        XCTAssertFalse(opening.confirm(state: app, agentId: "rvn"))
    }

    func testTheUnreadLineStaysWhenTheLiveDataAgreesAndMovesWhenItDoesNot() {
        var app: CrewState = reopened(state(unread: 2, read: 8, messages: 1...10))
        app.connection = .open
        var same: UnreadOpening = UnreadOpening(state: app, agentId: "rvn")
        var moved: UnreadOpening = same
        var live: CrewState = app
        live.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", unread: 3, readMessageId: 8)], messages: ["rvn": (1...11).map { message($0) }]))
        XCTAssertFalse(same.confirm(state: live, agentId: "rvn"))
        XCTAssertEqual(same.divider.messageId, 9)
        app.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", unread: 2, readMessageId: 10)], messages: ["rvn": (1...12).map { message($0) }]))
        XCTAssertTrue(moved.confirm(state: app, agentId: "rvn"))
        XCTAssertEqual(moved.divider.messageId, 11)
    }

    func testALineTakenFromLiveDataIsNotReplacedByALaterSnapshot() {
        var app: CrewState = state(unread: 2, read: 8, messages: 1...10)
        app.connection = .open
        var opening: UnreadOpening = UnreadOpening(state: app, agentId: "rvn")
        XCTAssertTrue(opening.confirmed)
        app.connection = .connecting
        XCTAssertFalse(app.fresh)
        app.connection = .open
        app.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", unread: 0, readMessageId: 10)], messages: ["rvn": (1...10).map { message($0) }]))
        XCTAssertFalse(opening.confirm(state: app, agentId: "rvn"))
        XCTAssertEqual(opening.divider.messageId, 9)
        XCTAssertFalse(UnreadOpening(state: reopened(app), agentId: "rvn").confirmed)
    }
}
