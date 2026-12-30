import Foundation
import XCTest
@testable import CrewKit

final class MeetingLayoutTests: XCTestCase {
    let host = #"{"agentId":"owl","name":"Owl","state":"left"}"#
    let guest = #"{"agentId":"owl","name":"Night owl","state":"here","environment":{"name":"East","url":"https://east.test"}}"#
    let early = #"{"agentId":"finch","name":"Finch","state":"left","handRaised":true,"handOrder":5}"#
    let late = #"{"agentId":"lark","name":"Lark","state":"left","handRaised":true,"handOrder":11}"#

    func layout(_ active: String, _ participants: [String], pending: String = "null", pressed: String? = nil, offline: Bool = false) throws -> MeetingLayout {
        let json = #"{"roomId":"r","revision":6,"floorVersion":3,"activeSpeaker":\#(active),"pendingSpeaker":\#(pending),"participants":[\#(participants.joined(separator: ","))]}"#
        let floor = try JSONDecoder().decode(MeetingFloor.self, from: Data(json.utf8))
        return MeetingLayout(floor: floor, anchor: "owl", home: "Home", agents: [AgentView(id: "owl", name: "Local owl")], pressed: pressed, offline: offline)
    }

    func testRemoteParticipantMayHaveTheSameIDAsTheHost() throws {
        let room = try layout(guest, [guest, host, guest, host])
        XCTAssertEqual(room.birds.map(\.name), ["Night owl", "Local owl"])
        XCTAssertEqual(room.active.identity, "Night owl · East")
        XCTAssertFalse(room.active.host)
        XCTAssertFalse(room.active.tile.press)
        XCTAssertTrue(room.others[0].host)
        XCTAssertEqual(room.others[0].tile.to, .agent("owl"))
        let home = try layout(host, [guest, host])
        XCTAssertEqual(home.active.id, room.others.first?.id)
        XCTAssertEqual(home.others[0].tile.to, .server("East", agentId: "owl"))
        XCTAssertEqual(home.others[0].id, room.active.id)
    }

    func testRaisedHandsUseServerOrderAndOnlyTheChosenOneLeavesTheQueue() throws {
        let room = try layout(guest, [guest, host, late, early])
        XCTAssertEqual(room.others.map(\.name), ["Finch", "Lark", "Local owl"])
        XCTAssertEqual(room.others.map(\.position), [1, 2, nil])
        XCTAssertEqual(room.others[1].tile.to, .agent("lark"))
        let next = try layout(late, [late, host, guest, early])
        XCTAssertFalse(next.active.tile.hand)
        XCTAssertEqual(next.others[0].name, "Finch")
        XCTAssertEqual(next.others[0].handLabel, "Raised hand")
        XCTAssertNil(next.others[0].position)
    }

    func testPendingOrOfflineKeepsOtherTilesDisabled() throws {
        let room = try layout(guest, [guest, host, early], pending: host)
        XCTAssertEqual(room.active.name, "Night owl")
        XCTAssertEqual(room.pending, "Local owl · Home")
        XCTAssertTrue(room.birds.allSatisfy { !$0.tile.press })
        let tapped = try layout(guest, [guest, host, early], pressed: room.others[0].id)
        XCTAssertTrue(tapped.others[0].tile.pending)
        XCTAssertTrue(tapped.birds.allSatisfy { !$0.tile.press })
        XCTAssertTrue(try layout(host, [guest, host], offline: true).locked)
        XCTAssertTrue(try layout(host, [guest, host]).others[0].tile.press)
    }

    func testDirectoryOffersNewTargetsSeparately() throws {
        let room = try layout(guest, [guest, host, early])
        let east = EnvironmentChoice(name: "East", socket: URL(string: "wss://east.test/ws")!, front: EnvironmentFront(agentId: "owl", name: "Night owl"))
        let west = EnvironmentChoice(name: "West", socket: URL(string: "wss://west.test/ws")!)
        let agents = [AgentView(id: "owl", name: "Local owl"), AgentView(id: "finch", name: "Finch"), AgentView(id: "cat", name: "Cat")]
        let input = RoomInput(room: nil, onLine: RoomOnLine(agentId: "owl", name: "Local owl"), agents: agents, servers: [east, west], current: "Home", now: Date())
        XCTAssertEqual(room.directory(input).flatMap(\.tiles).map(\.to), [.agent("cat"), .server("West", agentId: nil)])
    }

    func testCaptionsKeepTheOriginalSpeakerDuringASwitch() throws {
        let data = Data(#"[{"who":"agent","text":"Local line","speaker":\#(host)},{"who":"agent","text":"Remote line","speaker":\#(guest)},{"who":"andrei","text":"   "}]"#.utf8)
        let transcript = try JSONDecoder().decode([TranscriptLine].self, from: data)
        let lines = MeetingLayout.captions(transcript, unspoken: [1], anchorName: "Host")
        XCTAssertEqual(lines.map(\.who), ["Owl", "Night owl · East"])
        XCTAssertTrue(lines[0].heard)
        XCTAssertFalse(lines[1].heard)
        let utterance = TranscriptLine(who: "andrei", text: "Next", at: "")
        let next = MeetingLayout.captions(transcript + [utterance], unspoken: [], anchorName: "Host")
        XCTAssertEqual(next.map(\.who), ["Night owl · East", "You"])
    }

    func testCompactAndWideControlsLeaveRoomForCaptionsAndStage() {
        for (width, height) in [(320.0, 480.0), (390, 763), (568, 280), (760, 343), (680, 720), (1280, 800)] {
            let g = MeetingGeometry(width: width, height: height)
            XCTAssertGreaterThanOrEqual(g.control, 44)
            XCTAssertLessThanOrEqual(g.gutter * 2 + g.control * 4 + g.endWidth + g.gap * 4, width)
            let rail = g.sideRail ? 0 : g.railSize + 8
            let stage = height - 48 - rail - g.captionHeight - 4 - g.control - (g.control == 44 ? 12 : 24)
            XCTAssertGreaterThanOrEqual(stage, 120)
            XCTAssertEqual(g.sideRail, width >= 720 || height < 400)
        }
    }

    func testLandscapeExpansionReservesTheControlColumnAndMoreSpaceForTheDemo() {
        let g = MeetingGeometry(width: 568, height: 280, expanded: true)
        XCTAssertTrue(g.verticalControls)
        XCTAssertLessThanOrEqual(5 * g.control + 4 * g.gap + 12, 280)
        let picture = 280 - 48 - g.captionHeight - 4 - 44
        XCTAssertGreaterThanOrEqual(picture, 150)
        XCTAssertFalse(MeetingGeometry(width: 320, height: 480, expanded: true).verticalControls)
    }

    func testHistoryAndLiveRowAttributeRemoteSpeechToTheActualSpeaker() throws {
        let data = Data(#"{"id":"c","agentId":"owl","status":"active","startedAt":"","floor":{"roomId":"c","revision":2,"floorVersion":2,"activeSpeaker":\#(guest),"participants":[\#(guest),\#(host)]},"transcript":[{"who":"agent","text":"Local line","speaker":\#(host)},{"who":"agent","text":"Remote line","speaker":\#(guest)}]}"#.utf8)
        let call = try JSONDecoder().decode(CallView.self, from: data)
        let row = CallRowModel(call: call, agentName: "Host", phase: .speaking, now: Date(), calendar: .current)
        XCTAssertEqual(row.extra, "Night owl · East is speaking")
        XCTAssertEqual(call.transcript.map { row.speaker($0, agentName: "Host") }, ["Owl", "Night owl · East"])
    }

    func testTileSwitchAndVoiceReturnStayInOneCall() throws {
        let now = Date()
        var machine = CallMachine()
        _ = machine.connection(.open)
        _ = machine.receive(.snapshot(agents: [], messages: [:]), now: now)
        _ = machine.start(agentId: "owl", now: now)
        let local = RoomSeat(agentId: "owl", name: "Owl", state: .here)
        let remote = try JSONDecoder().decode(RoomSeat.self, from: Data(guest.utf8))
        var floor = MeetingFloor(roomId: "r", floorVersion: 1, revision: 1, activeSpeaker: local, participants: [local, remote])
        var call = CallView(id: "r", agentId: "owl", direction: .incoming, status: .active, startedAt: CrewDate.format(now),
                            transcript: [TranscriptLine(who: "andrei", text: "private to host", at: "")], floor: floor)
        _ = machine.receive(.call(call), now: now)
        let original = try XCTUnwrap(machine.session)
        let tile = try XCTUnwrap(MeetingLayout(floor: floor, anchor: "owl", home: "Home", agents: [], pressed: nil, offline: false).others.first?.tile)
        let request = machine.press(key: tile.key, name: tile.name, to: tile.to, clientId: "pick", now: now)
        XCTAssertEqual(request, [.send(.callSwitch(callId: "r", to: .server("East", agentId: "owl"), clientId: "pick"), nil)])
        for speaker in [remote, local] {
            floor.activeSpeaker = speaker
            floor.floorVersion += 1
            floor.revision += 1
            call.floor = floor
            let effects = machine.receive(.call(call), now: now.addingTimeInterval(Double(floor.floorVersion)))
            XCTAssertTrue(effects.contains(.stopPlayback))
            XCTAssertFalse(effects.contains(.closeMic))
            XCTAssertNil(machine.press)
            XCTAssertEqual(machine.session?.callId, original.callId)
            XCTAssertEqual(machine.session?.since, original.since)
            XCTAssertEqual(machine.session?.agentId, original.agentId)
            XCTAssertEqual(machine.calls["r"]?.floor?.activeSpeaker, speaker)
        }
    }

    func testNamedScopeSelectsItsDesignatedBirdEvenAfterAnotherBirdSpoke() throws {
        let hostSeat = try JSONDecoder().decode(RoomSeat.self, from: Data(host.utf8))
        let other = try JSONDecoder().decode(RoomSeat.self, from: Data(guest.utf8))
        let lead = RoomSeat(agentId: "lead", name: "Lead", environment: other.environment, state: .left)
        let east = MeetingScope(kind: "server", name: "East", environment: "East", agentId: "lead", agentName: "Lead")
        let app = MeetingScope(kind: "project", name: "App", environment: "East", agentId: "owl", agentName: "Night owl")
        let home = MeetingScope(kind: "server", name: "Home", environment: "Home", agentId: "local", agentName: "Local", local: true)
        var floor = MeetingFloor(roomId: "r", floorVersion: 2, revision: 4, activeSpeaker: other, participants: [other, hostSeat, lead], scopes: [app, east, home])
        func screen() -> MeetingLayout {
            MeetingLayout(floor: floor, anchor: "owl", home: nil, agents: [], pressed: nil, offline: false)
        }
        let current = screen()
        let rows = try XCTUnwrap(current.orchestrators)
        XCTAssertEqual(rows.map(\.name), ["East", "Home", "App · East"])
        XCTAssertEqual(rows[0].tile?.to, .server("East", agentId: "lead"))
        XCTAssertEqual(rows[1].tile?.to, .agent("local"))
        XCTAssertEqual(rows[2].tile?.to, .server("East", agentId: "owl"))
        XCTAssertTrue(rows[2].active)
        XCTAssertFalse(try XCTUnwrap(rows[2].tile).press)
        XCTAssertTrue(try XCTUnwrap(rows[0].tile).press)
        XCTAssertEqual(current.active.roles, "Orchestrator")
        XCTAssertEqual(current.others.first?.roles, "Host")
        floor.activeSpeaker = lead
        let switched = try XCTUnwrap(screen().orchestrators)
        XCTAssertTrue(switched[0].active)
        XCTAssertTrue(try XCTUnwrap(switched[2].tile).press)
        XCTAssertEqual(switched[2].tile?.to, .server("East", agentId: "owl"))
    }

    func testMissingAndAmbiguousScopesOfferNoFallbackWhileDirectChoicesRemain() throws {
        let hostSeat = try JSONDecoder().decode(RoomSeat.self, from: Data(host.utf8))
        let first = MeetingScope(kind: "server", name: "East", environment: "East", agentId: "lead", agentName: "Lead")
        let second = MeetingScope(kind: "server", name: "EAST", environment: "east", agentId: "other", agentName: "Other")
        let missing = MeetingScope(kind: "project", name: "Client", environment: "East", agentId: nil, agentName: nil, error: "No orchestrator configured")
        let malformed = MeetingScope(kind: "project", name: "Backend", environment: nil, agentId: "unknown", agentName: nil, local: false)
        let floor = MeetingFloor(roomId: "r", floorVersion: 1, revision: 1, activeSpeaker: hostSeat, participants: [hostSeat], scopes: [first, second, missing, malformed])
        let screen = MeetingLayout(floor: floor, anchor: "owl", home: "Home", agents: [], pressed: nil, offline: false)
        let rows = try XCTUnwrap(screen.orchestrators)
        XCTAssertEqual(rows.count, 3)
        XCTAssertTrue(rows.allSatisfy { $0.tile == nil && $0.error != nil })
        XCTAssertEqual(rows[1].error, "No orchestrator configured")
        let east = EnvironmentChoice(name: "East", socket: URL(string: "wss://east.test/ws")!, front: EnvironmentFront(agentId: "owl", name: "Owl"))
        let agents = [AgentView(id: "cat", name: "Cat", subagents: [SubView(id: "t", title: "Work", state: .active, callable: true)])]
        let input = RoomInput(room: nil, onLine: RoomOnLine(agentId: "owl", name: "Owl"), agents: agents, tasks: RoomTaskEntry.of(agents), servers: [east], current: "Home", now: Date())
        XCTAssertEqual(screen.directory(input).flatMap(\.tiles).map(\.to), [.agent("cat"), .thread("t")])
    }

    func testCompactPeopleKeepsServerLabelsAndAssignmentsAcrossReconnect() throws {
        let body = #"{"callId":"r","status":"active","floor":{"roomId":"r","revision":6,"floorVersion":3,"activeSpeaker":\#(guest),"participants":[\#(guest),\#(host)],"scopes":[{"kind":"server","name":"Home","environment":"Home","local":true,"agentId":"owl","agentName":"Owl"},{"kind":"project","name":"Dashboard","environment":"East","agentId":"dev","agentName":"Finch"},{"kind":"project","name":"Dashboard","environment":"Home","agentId":"dev","agentName":"Lark"}]}}"#
        let message = Message(id: 1, agentId: "owl", role: .system, kind: .call, body: try JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)), createdAt: "")
        var state = CrewState()
        state.apply(.snapshot(agents: [], messages: ["owl": [message]]))
        let floor = try XCTUnwrap(state.calls["r"]?.floor)
        let screen = MeetingLayout(floor: floor, anchor: "owl", home: nil, agents: [], pressed: nil, offline: false)
        let rows = try XCTUnwrap(screen.orchestrators)
        XCTAssertEqual(rows.map(\.name), ["Home", "Dashboard · East", "Dashboard · Home"])
        XCTAssertEqual(rows[1].tile?.to, .server("East", agentId: "dev"))
        XCTAssertEqual(rows[2].tile?.to, .agent("dev"))
        XCTAssertEqual(screen.others.first?.roles, "Host · Orchestrator")
        XCTAssertEqual(screen.others.first?.server, "Home")
        XCTAssertFalse(screen.active.orchestrator)
        let pending = MeetingLayout(floor: floor, anchor: "owl", home: nil, agents: [], pressed: rows[1].tile?.key, offline: false)
        XCTAssertEqual(pending.pending, "Finch")
        XCTAssertTrue(try XCTUnwrap(pending.orchestrators).allSatisfy { $0.tile?.press == false })
        XCTAssertNil(MeetingGeometry(width: 320, height: 480).directoryWidth)
        let narrow = MeetingGeometry(width: 568, height: 280, expanded: true)
        let panel = try XCTUnwrap(narrow.directoryWidth)
        XCTAssertGreaterThanOrEqual(panel, 224)
        XCTAssertGreaterThanOrEqual(568 - panel - narrow.endWidth - 14, 240)
    }
}
