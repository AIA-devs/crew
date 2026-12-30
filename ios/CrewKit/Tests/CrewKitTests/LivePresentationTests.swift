import Foundation
import XCTest
@testable import CrewKit

final class LivePresentationTests: XCTestCase {
    let a = PresentationRoute(callId: "home", presenter: RoomSeat(agentId: "a", name: "Alpha", state: .here), floorVersion: 1)
    let b = PresentationRoute(callId: "home", presenter: RoomSeat(agentId: "b", name: "Beta", state: .here), floorVersion: 2)
    let sheet = #""sheet":{"kind":"drawing","title":"Search","layers":[{"id":"lo","svg":"<rect/>","at":1}],"focus":"lo"}"#
    let demo = #""demo":{"jpeg":"/9j/2Q==","cursor":{"x":120,"y":490,"click":1},"paused":false,"action":"Save"}"#

    private func wire(_ payload: String, on route: PresentationRoute, rev: Int, id: String = "p1", kind: String = "drawing", event: String = "update") -> String {
        #"{"t":"call.presentation","callId":"\#(route.callId)","agentId":"\#(route.presenter.agentId)","floorVersion":\#(route.floorVersion),"rev":\#(rev),"id":"\#(id)","event":"\#(event)","kind":"\#(kind)","title":"Search",\#(payload)}"#
    }

    private func frame(_ payload: String, on route: PresentationRoute, rev: Int, id: String = "p1", kind: String = "drawing", event: String = "update") throws -> PresentationFrame {
        let data = wire(payload, on: route, rev: rev, id: id, kind: kind, event: event)
        let parsed = try XCTUnwrap(ServerFrame.decode(data))
        XCTAssertEqual(parsed.type, "call.presentation")
        guard case .callPresentation(let change) = parsed else { throw CocoaError(.coderReadCorrupt) }
        return change
    }

    @MainActor
    func testIncrementalDrawingKeepsOrderAndFocus() async throws {
        let display = PresentationDisplay()
        XCTAssertEqual(display.bind(a)?.encoded(), #"{"action":"sync","callId":"home","floorVersion":1,"t":"call.present"}"#)
        XCTAssertNil(display.bind(a))
        XCTAssertNil(display.receive(try frame(sheet, on: a, rev: 1, event: "start")))
        XCTAssertTrue(try XCTUnwrap(display.drawing).animate)
        let replace = #""op":{"kind":"replace","layer":{"id":"lo","svg":"<text>1</text>"}}"#
        XCTAssertNil(display.receive(try frame(replace, on: a, rev: 2)))
        XCTAssertEqual(display.drawing?.sheet.focus, "lo")
        let add = #""op":{"kind":"add","layer":{"id":"hi","svg":"<text>9</text>"}}"#
        XCTAssertNil(display.receive(try frame(add, on: a, rev: 3)))
        XCTAssertNil(display.drawing?.sheet.focus)
        XCTAssertNil(display.receive(try frame(replace, on: a, rev: 2)))
        XCTAssertEqual(display.drawing?.sheet.layers.map(\.svg), ["<text>1</text>", "<text>9</text>"])
        XCTAssertNil(display.receive(try frame(#""op":{"kind":"focus","id":"hi"}"#, on: a, rev: 4)))
        XCTAssertEqual(display.drawing?.sheet.focus, "hi")
        XCTAssertNil(display.receive(try frame(#""op":{"kind":"erase","ids":["hi"]}"#, on: a, rev: 5)))
        XCTAssertNil(display.drawing?.sheet.focus)
        XCTAssertEqual(display.drawing?.operations(after: 1)?.map(\.kind), [.replace, .add, .focus, .erase])
        XCTAssertNil(display.receive(try frame(#""op":{"kind":"clear"}"#, on: a, rev: 6)))
        XCTAssertEqual(display.drawing?.sheet.layers, [])
    }

    @MainActor
    func testGapResyncAndReconnectTakeSnapshotAtRest() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 2, event: "start"))
        let clear = #""op":{"kind":"clear"}"#
        XCTAssertEqual(display.receive(try frame(clear, on: a, rev: 4)), a.control(.sync))
        XCTAssertNil(display.receive(try frame(clear, on: a, rev: 5)))
        XCTAssertEqual(display.drawing?.rev, 2)
        _ = display.receive(try frame(sheet, on: a, rev: 5, event: "snapshot"))
        XCTAssertNil(display.drawing?.operations(after: 2))
        XCTAssertFalse(try XCTUnwrap(display.drawing).animate)
        var lost = a
        lost.online = false
        XCTAssertNil(display.bind(lost))
        XCTAssertTrue(try XCTUnwrap(display.main).frozen)
        _ = display.receive(try frame(clear, on: a, rev: 6))
        XCTAssertEqual(display.drawing?.rev, 5)
        XCTAssertEqual(display.bind(a), a.control(.sync))
        _ = display.receive(try frame(sheet, on: a, rev: 5, event: "snapshot"))
        XCTAssertFalse(try XCTUnwrap(display.main).frozen)
        _ = display.receive(try frame(clear, on: a, rev: 6))
        XCTAssertEqual(display.drawing?.rev, 6)
    }

    @MainActor
    func testFrozenShareStaysOnScreenAndCanSwapWhileDemoAdvances() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 4, event: "start"))
        XCTAssertEqual(display.bind(b), b.control(.sync))
        let frozen = try XCTUnwrap(display.main)
        XCTAssertEqual(frozen.presenter.name, "Alpha")
        XCTAssertTrue(frozen.frozen)
        XCTAssertNil(display.control(.sync, for: frozen))
        _ = display.receive(try frame(#""op":{"kind":"clear"}"#, on: a, rev: 5))
        XCTAssertEqual(display.drawing?.rev, 4)
        _ = display.receive(try frame(demo, on: b, rev: 1, id: "p2", kind: "demo", event: "start"))
        let live = try XCTUnwrap(display.main)
        XCTAssertEqual(live.presenter.name, "Beta")
        XCTAssertEqual(display.thumbnail, frozen)
        XCTAssertEqual(display.demo?.cursor?.x, 120)
        XCTAssertEqual(display.control(.pause, for: live)?.encoded(), #"{"action":"pause","callId":"home","floorVersion":2,"id":"p2","t":"call.present"}"#)
        XCTAssertNil(display.control(.resume, for: live))
        display.swap()
        XCTAssertEqual(display.main, frozen)
        XCTAssertEqual(display.drawing(for: frozen)?.sheet.layers.first?.id, "lo")
        XCTAssertEqual(display.thumbnail, live)
        let paused = demo.replacingOccurrences(of: "false", with: "true")
        _ = display.receive(try frame(paused, on: b, rev: 7, id: "p2", kind: "demo"))
        _ = display.receive(try frame(demo, on: b, rev: 6, id: "p2", kind: "demo"))
        XCTAssertTrue(try XCTUnwrap(display.demo(for: live)).paused)
        display.swap()
        XCTAssertEqual(display.main, live)
        XCTAssertEqual(display.control(.resume, for: live), b.control(.resume, id: "p2"))
        XCTAssertEqual(display.control(.stop, for: live), b.control(.stop, id: "p2"))
        _ = display.receive(try frame(#""demo":null"#, on: b, rev: 8, id: "p2", kind: "demo", event: "end"))
        XCTAssertEqual(display.main, frozen)
        _ = display.receive(try frame(demo, on: b, rev: 9, id: "p2", kind: "demo", event: "snapshot"))
        XCTAssertNil(display.demo)
        _ = display.bind(nil)
        XCTAssertNil(display.main)
        XCTAssertNil(display.thumbnail)
        XCTAssertNil(display.drawing)
    }

    @MainActor
    func testRemoteSwitchAndReturnKeepOnlyLocalFrozenContent() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(demo, on: a, rev: 1, kind: "demo", event: "start"))
        let old = try XCTUnwrap(display.main)
        let remote = RoomSeat(agentId: "a", name: "Remote", environment: CallEnvironment(name: "Other", url: "https://other.invalid"), state: .here)
        let second = PresentationRoute(callId: "home", presenter: remote, floorVersion: 2)
        XCTAssertEqual(display.bind(second), second.control(.sync))
        XCTAssertNil(display.control(.stop, for: old))
        XCTAssertNil(display.bind(a))
        _ = display.receive(try frame(sheet, on: a, rev: 4, id: "late", event: "start"))
        XCTAssertNil(display.drawing)
        _ = display.receive(try frame(sheet, on: second, rev: 1, id: "remote", event: "start"))
        XCTAssertEqual(display.main?.presenter.environment?.name, "Other")
        let returned = PresentationRoute(callId: "home", presenter: a.presenter, floorVersion: 3)
        XCTAssertEqual(display.bind(returned), returned.control(.sync))
        _ = display.receive(try frame(demo, on: a, rev: 6, kind: "demo", event: "snapshot"))
        XCTAssertEqual(display.main?.id, "remote")
        _ = display.receive(try frame(demo, on: returned, rev: 1, id: "new", kind: "demo", event: "start"))
        XCTAssertEqual(display.thumbnail?.id, "remote")
        XCTAssertNil(display.demo(for: old))
        XCTAssertNil(display.control(.stop, for: old))
        let different = PresentationRoute(callId: "different", presenter: a.presenter, floorVersion: 1)
        XCTAssertEqual(display.bind(different), different.control(.sync))
        XCTAssertNil(display.main)
        XCTAssertNil(display.thumbnail)
        XCTAssertNil(display.demo)
    }

    @MainActor
    func testNewDrawingBySameBirdAndRoomBoundary() async throws {
        let display = PresentationDisplay()
        var route = a
        route.roomId = "room1"
        _ = display.bind(route)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "start"))
        _ = display.receive(try frame(sheet, on: a, rev: 1, id: "p2", event: "start"))
        XCTAssertEqual(display.thumbnail?.id, "p1")
        XCTAssertTrue(try XCTUnwrap(display.thumbnail).frozen)
        display.swap()
        _ = display.receive(try frame(sheet, on: a, rev: 1, id: "p3", event: "start"))
        XCTAssertEqual(display.main?.id, "p3")
        XCTAssertEqual(display.thumbnail?.id, "p2")
        route.roomId = "room2"
        XCTAssertEqual(display.bind(route), route.control(.sync))
        XCTAssertNil(display.main)
        XCTAssertNil(display.thumbnail)
    }

    @MainActor
    func testOversizedLayerAndMissingReplacementRequestOneRecovery() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "start"))
        let payload = String(repeating: "a", count: 16 * 1024 + 1)
        let extra = #""op":{"kind":"add","layer":{"id":"extra","svg":"\#(payload)"}}"#
        let missing = #""op":{"kind":"replace","layer":{"id":"bad","svg":"<rect/>"}}"#
        XCTAssertEqual(display.receive(try frame(extra, on: a, rev: 2)), a.control(.sync))
        XCTAssertNil(display.receive(try frame(missing, on: a, rev: 2)))
        XCTAssertEqual(display.drawing?.sheet.layers.count, 1)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "snapshot"))
        XCTAssertEqual(display.receive(try frame(missing, on: a, rev: 2)), a.control(.sync))
        XCTAssertEqual(display.drawing?.rev, 1)
    }

    @MainActor
    func testEmptySyncClearsOnlyTheCurrentFloor() async throws {
        let display = PresentationDisplay()
        let raw = #"{"t":"call.presentation","callId":"home","floorVersion":2,"agentId":"","id":"","kind":"drawing","title":"","rev":0,"event":"end"}"#
        guard case .callPresentation(let empty) = ServerFrame.decode(raw) else { return XCTFail("No empty sync frame") }
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "start"))
        _ = display.receive(empty)
        XCTAssertEqual(display.main?.id, "p1")
        _ = display.bind(b)
        _ = display.receive(empty)
        XCTAssertEqual(display.main?.id, "p1")
        XCTAssertTrue(try XCTUnwrap(display.main).frozen)
        _ = display.receive(try frame(demo, on: b, rev: 1, id: "p2", kind: "demo", event: "start"))
        var lost = b
        lost.online = false
        _ = display.bind(lost)
        _ = display.bind(b)
        _ = display.receive(empty)
        XCTAssertEqual(display.main?.id, "p1")
        XCTAssertNil(display.demo)
        XCTAssertNil(display.thumbnail)
    }

    func testPresentationBypassesPersistentSnapshotAndPreservesAudio() async throws {
        let connection = CrewConnection(url: URL(string: "ws://test.invalid/ws")!)
        var events = connection.events.makeAsyncIterator()
        let before = await connection.state
        await connection.receive(.text(#"{"t":"call.audio","callId":"home","seq":5,"mime":"audio/mpeg"}"#))
        await connection.receive(.text(wire(demo, on: b, rev: 3, kind: "demo", event: "start")))
        await connection.receive(.data(Data([0x22])))
        await connection.receive(.text(#"{"t":"call.stopAudio","callId":"home"}"#))
        guard case .frame(.callPresentation(let frame)) = await events.next() else {
            return XCTFail("Missing presentation frame")
        }
        XCTAssertEqual(frame.demo?.action, "Save")
        guard case .audio(let header, let bytes) = await events.next() else {
            return XCTFail("The audio header lost its bytes or the presentation published the chat state")
        }
        XCTAssertEqual(header.seq, 5)
        XCTAssertEqual(bytes, Data([0x22]))
        let after = await connection.state
        XCTAssertEqual(after, before)
    }

    @MainActor
    func testMachineFollowsActiveSpeakerAndWaitsForRebindAfterReconnect() async throws {
        let now = Date()
        var machine = CallMachine()
        let display = PresentationDisplay()
        let floor = #"{"roomId":"room","revision":4,"floorVersion":2,"activeSpeaker":{"agentId":"b","name":"Beta","state":"here"},"pendingSpeaker":null,"participants":[{"agentId":"b","name":"Beta","state":"here"}]}"#
        let call = #"{"id":"home","agentId":"a","direction":"in","status":"active","startedAt":"","floor":\#(floor)}"#
        let snapshot = #"{"t":"snapshot","agents":[],"messages":{"a":[{"id":7,"agentId":"a","role":"system","kind":"call","body":{"callId":"home","direction":"in","status":"active","startedAt":"","floor":\#(floor)},"createdAt":""}]}}"#
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: [], messages: [:]), now: now)
        _ = machine.start(agentId: "a", now: now)
        _ = machine.receive(try XCTUnwrap(ServerFrame.decode(#"{"t":"call","call":\#(call)}"#)), now: now)
        XCTAssertEqual(machine.session?.agentId, "a")
        XCTAssertEqual(machine.presentationRoute?.presenter.agentId, "b")
        XCTAssertEqual(display.bind(machine.presentationRoute), b.control(.sync))
        _ = display.receive(try frame(sheet, on: b, rev: 1, event: "start"))
        _ = machine.connection(.offline)
        XCTAssertNil(display.bind(machine.presentationRoute))
        XCTAssertTrue(try XCTUnwrap(display.main).frozen)
        _ = machine.connection(.open)
        XCTAssertNil(display.bind(machine.presentationRoute))
        let effects = machine.receive(try XCTUnwrap(ServerFrame.decode(snapshot)), now: now)
        XCTAssertTrue(effects.contains(.send(.callAccept(callId: "home"), nil)))
        XCTAssertEqual(display.bind(machine.presentationRoute), b.control(.sync))
        XCTAssertTrue(try XCTUnwrap(display.main).frozen)
        _ = display.receive(try frame(sheet, on: b, rev: 1, event: "snapshot"))
        XCTAssertFalse(try XCTUnwrap(display.main).frozen)
        _ = machine.hangUp(now: now)
        XCTAssertNil(display.bind(machine.presentationRoute))
        XCTAssertNil(display.main)
    }
}
