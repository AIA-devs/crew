import Foundation
import XCTest
@testable import CrewKit

final class TickTests: XCTestCase {
    func state() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        return state
    }

    func message(_ state: CrewState, _ id: Int) throws -> Message {
        try XCTUnwrap(state.message(agentId: "rvn", id: id))
    }

    func testWatermarks() {
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: nil, readUpTo: nil), .sent)
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: 9, readUpTo: nil), .sent)
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: 10, readUpTo: nil), .delivered)
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: 12, readUpTo: 9), .delivered)
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: 12, readUpTo: 10), .read)
        XCTAssertEqual(Ticks.state(messageId: 10, deliveredUpTo: nil, readUpTo: 11), .read)
    }

    func testOutboxItems() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var outbox = Outbox()
        let queued = outbox.addText(agentId: "rvn", text: "offline", now: start)
        XCTAssertEqual(outbox.item(queued.clientId)?.tick, .pending)
        outbox.markSent([queued.clientId], now: start)
        XCTAssertEqual(outbox.item(queued.clientId)?.tick, .pending)
        outbox.ack(clientId: queued.clientId, error: nil, answered: false, now: start.addingTimeInterval(1))
        XCTAssertEqual(outbox.item(queued.clientId)?.tick, .sent)

        let lost = outbox.addText(agentId: "rvn", text: "lost", now: start)
        outbox.markSent([lost.clientId], now: start)
        outbox.tick(now: start.addingTimeInterval(46))
        XCTAssertEqual(outbox.item(lost.clientId)?.tick, .notDelivered)

        let rejected = outbox.addText(agentId: "rvn", text: "too long", now: start)
        outbox.markSent([rejected.clientId], now: start)
        outbox.ack(clientId: rejected.clientId, error: "Too long", answered: false, now: start)
        XCTAssertEqual(outbox.item(rejected.clientId)?.tick, .notDelivered)

        let voice = outbox.addVoice(agentId: "rvn", mime: "audio/mp4", data: Data([1, 2]), questionId: nil, now: start)
        XCTAssertEqual(CrewState().tick(for: outbox.item(voice.clientId)!), .pending)
        outbox.ack(clientId: voice.clientId, error: nil, answered: false, now: start)
        XCTAssertEqual(outbox.item(voice.clientId)?.tick, .sent)

        outbox.retry(clientId: lost.clientId, now: start.addingTimeInterval(50)).map { XCTAssertEqual($0.tick, .pending) }
    }

    func testAndreisMessagesFollowTheAgentsWatermarks() throws {
        let state = try state()
        XCTAssertEqual(state.tick(for: try message(state, 11)), .read)
        XCTAssertEqual(state.tick(for: try message(state, 13)), .read)
        XCTAssertEqual(state.tick(for: try message(state, 14)), .delivered)
        XCTAssertEqual(state.tick(for: try message(state, 16)), .sent)
    }

    func testAnsweredCardsGetTicksAndOtherMessagesNone() throws {
        let state = try state()
        XCTAssertEqual(state.tick(for: try message(state, 15)), .delivered)
        XCTAssertNil(state.tick(for: try message(state, 12)))
        XCTAssertNil(state.tick(for: try message(state, 17)))
        XCTAssertNil(state.tick(for: try message(state, 18)))
        let callWords = Message(id: 19, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "said in a call", "via": "call"], createdAt: "")
        XCTAssertNil(state.tick(for: callWords))
        let notice = Message(id: 20, agentId: "rvn", role: .system, kind: .notice, body: ["text": "Context refreshed"], createdAt: "")
        XCTAssertNil(state.tick(for: notice))
    }

    func testTicksMoveWithTheAgentFrame() throws {
        var state = try state()
        var rvn = try XCTUnwrap(state.agent("rvn"))
        rvn.deliveredUpTo = 16
        rvn.readUpTo = 16
        state.apply(.agent(rvn))
        XCTAssertEqual(state.tick(for: try message(state, 14)), .read)
        XCTAssertEqual(state.tick(for: try message(state, 16)), .read)
    }

    func testAnOlderServerShowsSentForEverythingItHas() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-full.json"))
        let andrei = state.messages(for: "rvn").filter { $0.role == .andrei && $0.kind == .text && !$0.isCallText }
        XCTAssertFalse(andrei.isEmpty)
        for message in andrei {
            XCTAssertEqual(state.tick(for: message), .sent)
        }
        let orphan = Message(id: 3, agentId: "ghost", role: .andrei, kind: .text, body: ["text": "x"], createdAt: "")
        XCTAssertEqual(state.tick(for: orphan), .sent)
    }

    func testBubblesShowOnlyTheWaitingClockAndTheFailureNoTicks() {
        XCTAssertEqual(TickState.pending.shownInBubble, .pending)
        XCTAssertEqual(TickState.notDelivered.shownInBubble, .notDelivered)
        XCTAssertNil(TickState.sent.shownInBubble)
        XCTAssertNil(TickState.delivered.shownInBubble)
        XCTAssertNil(TickState.read.shownInBubble)
    }
}
