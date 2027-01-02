import Foundation
import XCTest
@testable import CrewKit

final class LivePresentationTests: XCTestCase {
    let a = PresentationRoute(callId: "home", presenter: RoomSeat(agentId: "a", name: "Alpha", state: .here), floorVersion: 1)
    let b = PresentationRoute(callId: "home", presenter: RoomSeat(agentId: "b", name: "Beta", state: .here), floorVersion: 2)
    let sheet = #""sheet":{"kind":"drawing","title":"Search","layers":[{"id":"lo","svg":"<rect/>","at":1}],"focus":"lo"}"#
    let demo = #""demo":{"jpeg":"/9j/2Q==","cursor":{"x":120,"y":490,"click":1},"paused":false,"action":"Save"}"#
    let interactive = #""demo":{"jpeg":"/9j/2Q==","paused":false,"action":"Live","epoch":7,"caller":false}"#
    let typing = #""demo":{"jpeg":"/9j/2Q==","paused":false,"action":"Your turn","epoch":8,"caller":true,"field":24}"#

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

    private func pick(_ rev: Int = 1, layer: JSONValue = "lo", object: JSONValue = 0) -> JSONValue {
        ["crewSheet": 1, "type": "select", "rev": .number(Double(rev)), "layer": layer, "object": object]
    }

    @MainActor
    func testDrawingSelectionIsBoundToCurrentLayerAndRevision() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "start"))
        let live = try XCTUnwrap(display.main)
        let select = display.selectDrawing(pick(), for: live)
        XCTAssertEqual(select?.encoded(), #"{"action":"select","callId":"home","floorVersion":1,"id":"p1","layer":"lo","object":0,"rev":1,"t":"call.present"}"#)
        for invalid in [pick(2), pick(layer: "other"), pick(layer: .null), pick(object: .null),
                        pick(object: -1), pick(object: 400), pick(object: 0.5), pick(object: true),
                        ["crewSheet": 1, "type": "select", "rev": 1, "layer": "lo", "object": 1, "id": "p2"]] {
            XCTAssertNil(display.selectDrawing(invalid, for: live))
        }
        let extra = #""op":{"kind":"add","layer":{"id":"other","svg":"<circle/>"}}"#
        _ = display.receive(try frame(extra, on: a, rev: 2))
        XCTAssertEqual(display.drawing?.selection?.layer, "lo")
        XCTAssertEqual(display.drawing?.selection?.object, 0)
        XCTAssertNil(display.selectDrawing(pick(), for: live))
        let clear = display.selectDrawing(pick(2, layer: .null, object: .null), for: live)
        XCTAssertEqual(clear?.encoded(), #"{"action":"select","callId":"home","floorVersion":1,"id":"p1","layer":null,"object":null,"rev":2,"t":"call.present"}"#)
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNotNil(display.selectDrawing(pick(2), for: live))
        let replacement = #""op":{"kind":"replace","layer":{"id":"lo","svg":"<text>new</text>"}}"#
        _ = display.receive(try frame(replacement, on: a, rev: 3))
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNotNil(display.selectDrawing(pick(3), for: live))
        _ = display.receive(try frame(#""op":{"kind":"erase","ids":["lo"]}"#, on: a, rev: 4))
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNil(display.selectDrawing(pick(4), for: live))
        XCTAssertNotNil(display.selectDrawing(pick(4, layer: "other"), for: live))
        _ = display.receive(try frame(#""op":{"kind":"clear"}"#, on: a, rev: 5))
        XCTAssertNil(display.drawing?.selection)
    }

    @MainActor
    func testPresentationSelectionCannotCrossServersThumbnailsOrReconnect() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(sheet, on: a, rev: 1, event: "start"))
        let first = try XCTUnwrap(display.main)
        XCTAssertNotNil(display.selectDrawing(pick(), for: first))
        let seat = RoomSeat(agentId: "a", name: "Remote", environment: CallEnvironment(name: "Other", url: "https://other.invalid"), state: .here)
        let second = PresentationRoute(callId: "home", presenter: seat, floorVersion: 2)
        _ = display.bind(second)
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNil(display.selectDrawing(pick(), for: first))
        _ = display.receive(try frame(sheet, on: second, rev: 1, id: "p2", event: "start"))
        let remote = try XCTUnwrap(display.main)
        XCTAssertNil(display.selectDrawing(pick(), for: first))
        let selected = display.selectDrawing(pick(), for: remote)
        XCTAssertEqual(selected?.json["floorVersion"], 2)
        XCTAssertEqual(selected?.json["id"], "p2")
        display.swap()
        XCTAssertNil(display.selectDrawing(pick(), for: remote))
        XCTAssertNil(display.selectDrawing(pick(), for: try XCTUnwrap(display.main)))
        display.swap()
        XCTAssertEqual(display.drawing(for: remote)?.selection?.layer, "lo")
        var lost = second
        lost.online = false
        _ = display.bind(lost)
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNil(display.selectDrawing(pick(), for: remote))
        _ = display.bind(second)
        XCTAssertNil(display.selectDrawing(pick(), for: remote))
        _ = display.receive(try frame(sheet, on: second, rev: 1, id: "p2", event: "snapshot"))
        XCTAssertNil(display.drawing?.selection)
        XCTAssertNotNil(display.selectDrawing(pick(), for: try XCTUnwrap(display.main)))
        _ = display.receive(try frame(#""op":{"kind":"clear"}"#, on: second, rev: 3, id: "p2"))
        XCTAssertNil(display.selectDrawing(pick(), for: remote))
        _ = display.receive(try frame(sheet, on: second, rev: 3, id: "p2", event: "snapshot"))
        XCTAssertEqual(display.drawing?.selection?.layer, "lo")
        let changed = sheet.replacingOccurrences(of: "<rect/>", with: "<circle/>")
        _ = display.receive(try frame(changed, on: second, rev: 4, id: "p2", event: "snapshot"))
        XCTAssertNil(display.drawing?.selection)
    }

    @MainActor
    func testDemoInputUsesTheShownFloorEpochAndFieldWithoutAnOutboxEntry() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(interactive, on: a, rev: 1, kind: "demo", event: "start"))
        let shown = try XCTUnwrap(display.main)
        let click = try XCTUnwrap(display.input(.click(x: 959, y: 0), epoch: 7, for: shown))
        XCTAssertEqual(click.encoded(), #"{"action":"demo","callId":"home","floorVersion":1,"id":"p1","input":{"epoch":7,"op":"click","x":959,"y":0},"t":"call.present"}"#)
        XCTAssertEqual(display.input(.take, epoch: 7, for: shown)?.json["input"], ["op": "take", "epoch": 7])
        XCTAssertNil(display.input(.release, epoch: 7, for: shown))
        XCTAssertNil(display.input(.click(x: 960, y: 0), epoch: 7, for: shown))
        XCTAssertNil(display.input(.scroll(x: 10, y: 20, dy: -1201), epoch: 7, for: shown))
        XCTAssertNil(display.input(.scroll(x: 10, y: 20, dy: 0), epoch: 7, for: shown))
        let text = DemoInput.fill(field: 24, value: SecretValue("example-only"))
        XCTAssertNil(display.input(text, epoch: 7, for: shown))
        _ = display.receive(try frame(typing, on: a, rev: 4, kind: "demo"))
        XCTAssertNil(display.input(text, epoch: 7, for: shown))
        XCTAssertNil(display.input(.take, epoch: 8, for: shown))
        XCTAssertNil(display.input(.fill(field: 23, value: SecretValue("stale")), epoch: 8, for: shown))
        XCTAssertNil(display.input(.fill(field: 24, value: SecretValue("a\0b")), epoch: 8, for: shown))
        XCTAssertNil(display.input(.fill(field: 24, value: SecretValue(String(repeating: "🐦", count: 129))), epoch: 8, for: shown))
        let apply = try XCTUnwrap(display.input(text, epoch: 8, for: shown))
        XCTAssertEqual(apply.json["input"], ["op": "fill", "field": 24, "value": "example-only", "epoch": 8])
        XCTAssertFalse(String(reflecting: apply).contains("example-only"))
        XCTAssertNil(apply.clientId)
        let connection = CrewConnection(url: URL(string: "ws://test.invalid/ws")!)
        let sent = await connection.sendCallFrame(apply)
        let snapshot = await connection.snapshot
        XCTAssertFalse(sent)
        XCTAssertTrue(snapshot.outbox.isEmpty)
        XCTAssertEqual(display.input(.scroll(x: 100, y: 50, dy: -150), epoch: 8, for: shown)?.json["input"],
                       ["op": "scroll", "x": 100, "y": 50, "dy": -150, "epoch": 8])
        XCTAssertEqual(display.input(.release, epoch: 8, for: shown)?.json["input"], ["op": "release", "epoch": 8])
    }

    @MainActor
    func testDemoDraftSurvivesOnlyForCorrectionOnItsLiveField() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(typing, on: a, rev: 1, kind: "demo", event: "start"))
        let live = try XCTUnwrap(display.main)
        let field = try XCTUnwrap(display.demo?.field)
        var draft = DemoDraft()
        draft.editing = true
        draft.text = "abcd"
        var sent: [ClientFrame] = []
        func send(_ value: SecretValue) -> Bool {
            guard let frame = display.input(.fill(field: field, value: value), epoch: 8, for: live) else { return false }
            sent.append(frame)
            return true
        }
        draft.submit(using: .standard) { _ in false }
        XCTAssertTrue(draft.editing)
        XCTAssertEqual(draft.text, "abcd")
        draft.submit(using: .standard, apply: send)
        XCTAssertFalse(draft.editing)
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(sent.first?.clientId)
        XCTAssertFalse(String(reflecting: draft).contains("abcd"))
        let refusal = #""demo":{"jpeg":"/9j/2Q==","paused":false,"action":"Use at most 3 characters","epoch":8,"caller":true,"field":24,"fieldRules":{"maxLength":3,"numeric":false}}"#
        _ = display.receive(try frame(refusal, on: a, rev: 2, kind: "demo"))
        let rules = try XCTUnwrap(display.demo?.fieldRules)
        draft.editing = true
        XCTAssertEqual(draft.text, "abcd")
        XCTAssertNotNil(rules.problem(for: draft.text))
        draft.submit(using: rules, apply: send)
        XCTAssertTrue(draft.editing)
        XCTAssertEqual(sent.count, 1)
        XCTAssertFalse(send(SecretValue("AB🐦")))
        draft.text = "A🐦"
        draft.submit(using: rules, apply: send)
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent.last?.json["input"], ["op": "fill", "field": 24, "value": "A🐦", "epoch": 8])
        _ = display.receive(try frame(refusal.replacingOccurrences(of: "24", with: "25"), on: a, rev: 3, kind: "demo"))
        XCTAssertFalse(send(SecretValue("old")))
        _ = display.receive(try frame(refusal.replacingOccurrences(of: #""epoch":8"#, with: #""epoch":9"#), on: a, rev: 4, kind: "demo"))
        XCTAssertFalse(send(SecretValue("old")))
        _ = display.bind(b)
        _ = display.receive(try frame(typing, on: b, rev: 1, id: "p2", kind: "demo", event: "start"))
        XCTAssertFalse(send(SecretValue("old")))
        XCTAssertEqual(sent.count, 2)
    }

    func testDemoFieldLimitsMatchBrowserInputs() {
        let numeric = DemoFieldRules(maxLength: 256, numeric: true)
        for value in ["", "0", "-2", ".125", "1.25e+3"] { XCTAssertNil(numeric.problem(for: value)) }
        for value in ["e", "+12", "1.", "NaN", "1e999", "0x20", "2\n"] { XCTAssertNotNil(numeric.problem(for: value)) }
        let empty = DemoFieldRules(maxLength: 0, numeric: false)
        XCTAssertNil(empty.problem(for: ""))
        XCTAssertNotNil(empty.problem(for: "a"))
        XCTAssertNotNil(DemoFieldRules.standard.problem(for: "\0"))
        XCTAssertNil(DemoFieldRules.standard.problem(for: String(repeating: "🐦", count: 128)))
    }

    @MainActor
    func testOnlyResumeAdvertisesInteractiveHandback() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        let paused = interactive.replacingOccurrences(of: #""paused":false"#, with: #""paused":true"#)
        _ = display.receive(try frame(paused, on: a, rev: 1, kind: "demo", event: "snapshot"))
        let live = try XCTUnwrap(display.main)
        XCTAssertEqual(display.control(.resume, for: live)?.encoded(), #"{"action":"resume","callId":"home","floorVersion":1,"id":"p1","interactive":true,"t":"call.present"}"#)
        XCTAssertNil(display.control(.sync, for: live)?.json["interactive"])
        XCTAssertNil(display.control(.stop, for: live)?.json["interactive"])
        _ = display.receive(try frame(interactive, on: a, rev: 2, kind: "demo"))
        XCTAssertNil(display.control(.pause, for: live)?.json["interactive"])
        XCTAssertNil(display.input(.take, epoch: 7, for: live)?.json["interactive"])
    }

    @MainActor
    func testDemoControlsAreUnavailableOnLegacyPausedDisconnectedAndFrozenFrames() async throws {
        let display = PresentationDisplay()
        _ = display.bind(a)
        _ = display.receive(try frame(demo, on: a, rev: 1, kind: "demo", event: "start"))
        let shown = try XCTUnwrap(display.main)
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        let paused = interactive.replacingOccurrences(of: #""paused":false"#, with: #""paused":true"#)
        _ = display.receive(try frame(paused, on: a, rev: 2, kind: "demo"))
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        _ = display.receive(try frame(interactive, on: a, rev: 3, kind: "demo"))
        XCTAssertEqual(display.input(.back, epoch: 7, for: shown)?.json["input"], ["epoch": 7, "op": "back"])
        XCTAssertTrue(display.canSendDemoInput(for: shown))
        XCTAssertNil(display.bind(a, switching: true))
        XCTAssertFalse(display.canSendDemoInput(for: shown))
        XCTAssertNil(display.control(.pause, for: shown))
        XCTAssertNil(display.control(.stop, for: shown))
        XCTAssertNotNil(display.control(.sync, for: shown))
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        XCTAssertNil(display.bind(a, switching: false))
        XCTAssertTrue(display.canSendDemoInput(for: shown))
        XCTAssertNotNil(display.input(.back, epoch: 7, for: shown))
        var lost = a
        lost.online = false
        _ = display.bind(lost)
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        _ = display.bind(a)
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        _ = display.receive(try frame(typing, on: a, rev: 4, kind: "demo", event: "snapshot"))
        XCTAssertNil(display.input(.back, epoch: 7, for: shown))
        XCTAssertEqual(display.input(.forward, epoch: 8, for: shown)?.json["input"], ["epoch": 8, "op": "forward"])
        _ = display.bind(b)
        _ = display.receive(try frame(interactive, on: b, rev: 1, id: "p2", kind: "demo", event: "start"))
        let live = try XCTUnwrap(display.main)
        XCTAssertEqual(display.demo(for: shown)?.jpeg, "/9j/2Q==")
        XCTAssertNil(display.input(.fill(field: 24, value: SecretValue("stale")), epoch: 8, for: shown))
        display.swap()
        XCTAssertNil(display.input(.back, epoch: 7, for: live))
        display.swap()
        XCTAssertEqual(display.input(.back, epoch: 7, for: live)?.json["floorVersion"], 2)
    }

    func testDemoCoordinatesAreRelativeToTheFittedImage() {
        let size = CGSize(width: 320, height: 200)
        XCTAssertEqual(DemoInput.pointer(at: CGPoint(x: 160, y: 100), in: size), .click(x: 480, y: 300))
        XCTAssertEqual(DemoInput.pointer(at: CGPoint(x: 319.9, y: 199.9), in: size), .click(x: 959, y: 599))
        XCTAssertEqual(DemoInput.pointer(at: .zero, in: size, scroll: 50), .scroll(x: 0, y: 0, dy: 150))
        XCTAssertEqual(DemoInput.pointer(at: .zero, in: size, scroll: -600), .scroll(x: 0, y: 0, dy: -1200))
        XCTAssertNil(DemoInput.pointer(at: .zero, in: size, scroll: 0))
        XCTAssertNil(DemoInput.pointer(at: CGPoint(x: -1, y: 10), in: size))
        XCTAssertNil(DemoInput.pointer(at: CGPoint(x: 0, y: 200), in: size))
        XCTAssertNil(DemoInput.pointer(at: .zero, in: .zero))
    }

    @MainActor
    func testIncrementalDrawingKeepsOrderAndFocus() async throws {
        let display = PresentationDisplay()
        XCTAssertEqual(display.bind(a)?.encoded(), #"{"action":"sync","callId":"home","floorVersion":1,"localDemo":1,"t":"call.present"}"#)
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
