import Foundation
import XCTest
@testable import CrewKit

final class LocalDemoTests: XCTestCase {
    let a = PresentationRoute(callId: "room", presenter: RoomSeat(agentId: "a", name: "Bird", state: .here), floorVersion: 1)
    let b = PresentationRoute(callId: "room", presenter: RoomSeat(agentId: "a", name: "Bird", environment: CallEnvironment(name: "Other", url: "https://other.test"), state: .here), floorVersion: 2)

    func wire(_ route: PresentationRoute, rev: Int = 1, epoch: Int = 1, id: String = "p", event: String = "start", paused: Bool = false, caller: Bool = false, jpeg: String = "") -> String {
        #"{"t":"call.presentation","callId":"\#(route.callId)","agentId":"\#(route.presenter.agentId)","floorVersion":\#(route.floorVersion),"rev":\#(rev),"id":"\#(id)","event":"\#(event)","kind":"demo","title":"Test","demo":{"local":true,"jpeg":"\#(jpeg)","action":"Here","paused":\#(paused),"epoch":\#(epoch),"caller":\#(caller)}}"#
    }

    private func packet(callId: String = "room", bird: String = "a", floor: Int = 1, id: String = "p", epoch: Int = 1) -> String {
        #"{"t":"call.demo","callId":"\#(callId)","floorVersion":\#(floor),"agentId":"\#(bird)","id":"\#(id)","data":{"op":"bind","viewer":"view","token":"private-ticket","epoch":\#(epoch)}}"#
    }

    private func share(_ text: String) throws -> PresentationFrame {
        guard case .callPresentation(let frame) = ServerFrame.decode(text) else { throw CocoaError(.coderReadCorrupt) }
        return frame
    }

    private func message(_ text: String) throws -> LocalDemoMessage {
        guard case .callDemo(let frame) = ServerFrame.decode(text) else { throw CocoaError(.coderReadCorrupt) }
        return frame
    }

    @MainActor
    func testNativeControlsUseOnlyTheDisplayedCall() async throws {
        let display = PresentationDisplay()
        XCTAssertEqual(display.bind(a)?.json["localDemo"], 1)
        XCTAssertNil(display.receive(try share(wire(a))))
        let live = try XCTUnwrap(display.active)
        XCTAssertEqual(display.localEpoch(for: live), 1)
        XCTAssertNil(display.demo?.inputEpoch)
        XCTAssertNil(display.input(.click(x: 25, y: 30), epoch: 1, for: live))
        let ready = try XCTUnwrap(display.localInput(["op": "ready", "viewer": "v"], epoch: 1, for: live))
        XCTAssertEqual(ready.json, ["t": "call.present", "action": "local", "callId": "room", "floorVersion": 1, "id": "p",
                                    "data": ["op": "ready", "viewer": "v", "epoch": 1]])
        XCTAssertEqual(display.localControl(.take, epoch: 1, for: live)?.json["data"], ["op": "take", "epoch": 1])
        XCTAssertNil(display.localControl(.release, epoch: 1, for: live))
        XCTAssertNil(display.localInput(["op": "take", "epoch": 4], epoch: 1, for: live))
        XCTAssertNil(display.localInput(["op": "take"], epoch: 2, for: live))
        XCTAssertNil(display.localInput(["bad": true], epoch: 1, for: live))
        XCTAssertNil(display.receive(try share(wire(a, rev: 2, event: "update", caller: true))))
        XCTAssertNil(display.localControl(.take, epoch: 1, for: live))
        XCTAssertEqual(display.localControl(.release, epoch: 1, for: live)?.json["data"], ["op": "release", "epoch": 1])
        let release = try XCTUnwrap(display.localInput(["op": "release", "token": "ticket"], epoch: 1, for: live))
        XCTAssertEqual(release.json["data"], ["op": "release", "token": "ticket", "epoch": 1])
        XCTAssertNil(display.localInput(["op": "release", "token": "ticket"], epoch: 2, for: live))
        XCTAssertEqual(display.localControl(.back, epoch: 1, for: live)?.json["data"], ["op": "back", "epoch": 1])
        XCTAssertEqual(display.localControl(.forward, epoch: 1, for: live)?.json["data"], ["op": "forward", "epoch": 1])
    }

    @MainActor
    func testServerFramesMatchShareFloorOwnerAndEpoch() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try share(wire(a)))
        let live = try XCTUnwrap(display.active)
        let matching = try message(packet())
        let value = try XCTUnwrap(display.payload(matching, for: live))
        let object = try XCTUnwrap(try value.object() as? [String: Any])
        XCTAssertEqual(object["token"] as? String, "private-ticket")
        XCTAssertFalse(String(reflecting: matching).contains("private-ticket"))
        for raw in [packet(callId: "different"), packet(bird: "b"), packet(floor: 2), packet(id: "old"), packet(epoch: 2)] {
            XCTAssertNil(display.payload(try message(raw), for: live))
        }
        XCTAssertNil(display.bind(a, switching: true))
        XCTAssertNil(display.payload(matching, for: live))
        XCTAssertNil(display.localControl(.take, epoch: 1, for: live))
        XCTAssertNil(display.control(.stop, for: live))
        _ = display.bind(a)
        XCTAssertNotNil(display.payload(matching, for: live))
        _ = display.bind(b)
        XCTAssertNil(display.localInput(["op": "ready"], epoch: 1, for: live))
        _ = display.receive(try share(wire(b, id: "fresh")))
        let next = try XCTUnwrap(display.active)
        XCTAssertNotNil(display.payload(try message(packet(floor: 2, id: "fresh")), for: next))
        XCTAssertNil(display.payload(matching, for: live))
        XCTAssertNil(display.payload(matching, for: next))
        display.swap()
        XCTAssertNil(display.localControl(.take, epoch: 1, for: next))
        XCTAssertNil(display.localInput(["op": "ready"], epoch: 1, for: live))
        display.swap()
        XCTAssertEqual(display.localEpoch(for: next), 1)
        _ = display.bind(nil)
        XCTAssertNil(display.localEpoch(for: next))
        XCTAssertNil(display.thumbnail)
    }

    @MainActor
    func testPauseAndReconnectNeverReplayAnOldAction() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try share(wire(a)))
        let live = try XCTUnwrap(display.active)
        XCTAssertNil(display.receive(try share(wire(a, rev: 2, epoch: 2, event: "update", paused: true))))
        XCTAssertNil(display.localInput(["op": "ready"], epoch: 2, for: live))
        XCTAssertNil(display.payload(try message(packet(epoch: 2)), for: live))
        XCTAssertNotNil(display.control(.resume, for: live))
        _ = display.receive(try share(wire(a, rev: 3, epoch: 3, event: "update")))
        XCTAssertNil(display.localControl(.take, epoch: 1, for: live))
        XCTAssertEqual(display.localEpoch(for: live), 3)
        _ = display.receive(try share(wire(a, rev: 4, epoch: 1, event: "snapshot")))
        XCTAssertEqual(display.localEpoch(for: live), 3)
        var lost = a
        lost.online = false
        _ = display.bind(lost)
        XCTAssertNil(display.localEpoch(for: live))
        XCTAssertEqual(display.bind(a)?.json["localDemo"], 1)
        XCTAssertNil(display.localEpoch(for: live))
        _ = display.receive(try share(wire(a, rev: 5, epoch: 4, event: "snapshot")))
        XCTAssertNil(display.payload(try message(packet(epoch: 3)), for: live))
        XCTAssertNotNil(display.payload(try message(packet(epoch: 4)), for: live))
        _ = display.receive(try share(wire(a, rev: 6, epoch: 5, event: "end")))
        XCTAssertNil(display.localEpoch(for: live))
    }

    @MainActor
    func testMalformedFramesCannotReplaceAnAppWithPixels() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        XCTAssertNotNil(display.receive(try share(wire(a, epoch: 0))))
        XCTAssertNil(display.active)
        XCTAssertNil(display.receive(try share(wire(a, event: "snapshot"))))
        let live = try XCTUnwrap(display.active)
        XCTAssertNotNil(display.receive(try share(wire(a, rev: 2, event: "update", jpeg: "/9j/2Q=="))))
        XCTAssertNil(display.localEpoch(for: live))
        XCTAssertNil(ServerFrame.decode(packet(epoch: 0)))
        XCTAssertNil(ServerFrame.decode(packet().replacingOccurrences(of: #""op":"bind""#, with: #""op":true"#)))
        let oversized = String(repeating: "a", count: LocalDemoData.maxBytes)
        XCTAssertNil(ServerFrame.decode(packet().replacingOccurrences(of: "private-ticket", with: oversized)))
    }

    func testLiveAppPayloadIsTransientAndDoesNotConsumeAudio() async throws {
        let connection = CrewConnection(url: URL(string: "ws://test.invalid/ws")!)
        var events = connection.events.makeAsyncIterator()
        let before = await connection.state
        await connection.receive(.text(#"{"t":"call.audio","callId":"room","seq":5,"mime":"audio/mpeg"}"#))
        await connection.receive(.text(packet()))
        await connection.receive(.data(Data([0x42])))
        await connection.receive(.text(#"{"t":"call.stopAudio","callId":"room"}"#))
        guard case .frame(.callDemo(let delivery)) = await events.next() else { return XCTFail("Missing app message") }
        XCTAssertEqual(delivery, try message(packet()))
        guard case .audio(let header, let bytes) = await events.next() else { return XCTFail("Missing audio") }
        XCTAssertEqual(header.seq, 5)
        XCTAssertEqual(bytes, Data([0x42]))
        let after = await connection.state
        XCTAssertEqual(after, before)
        let pending = await connection.outbox.items
        XCTAssertTrue(pending.isEmpty)
    }
}
