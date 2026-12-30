import Foundation
import XCTest
@testable import CrewKit

final class RoomLayoutTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let studio = EnvironmentChoice(name: "Studio", socket: URL(string: "wss://studio.example.test/ws")!, front: EnvironmentFront(agentId: "hb", name: "HeartBit"))
    let mac = EnvironmentChoice(name: "Mac", socket: URL(string: "wss://mac.example.test/ws")!, front: EnvironmentFront(agentId: "front", name: "Global"))
    let work = EnvironmentChoice(name: "Work", socket: URL(string: "wss://work.example.test/ws")!)
    let pink = Look(shape: "round", color: "pink", crest: "heart")
    let blue = Look(shape: "tall", color: "blue", crest: "tuft")

    var agents: [AgentView] {
        [
            AgentView(id: "hb", name: "HeartBit", model: "claude-opus-5-5", subagents: [
                SubView(id: "t-hb-1", title: "Onboarding", state: .active, runStatus: "running", activityAt: stamp(-60), callable: true),
                SubView(id: "t-hb-2", title: "Push", state: .active, runStatus: "failed", activityAt: stamp(-2520), callable: true),
                SubView(id: "pending-1", title: "Queued", state: .queued, activityAt: stamp(-5), callable: false),
            ], look: pink),
            AgentView(id: "rvn", name: "RVN", status: .working, subagents: [
                SubView(id: "t-rvn-1", title: "Reports", state: .active, runStatus: "completed", activityAt: stamp(-180), linked: true, callable: true),
                SubView(id: "t-rvn-2", title: "Letter", state: .active, runStatus: "completed", activityAt: stamp(-30)),
            ], look: blue),
            AgentView(id: "recapp", name: "RECAPP"),
        ]
    }

    func stamp(_ seconds: TimeInterval) -> String {
        CrewDate.format(now.addingTimeInterval(seconds))
    }

    func ms(_ seconds: TimeInterval) -> Double {
        now.addingTimeInterval(seconds).timeIntervalSince1970 * 1000
    }

    func input(room: [RoomSeat]?, onLine: RoomOnLine, busy: Set<String> = [], servers: [EnvironmentChoice]? = nil, current: String? = "Studio", movedAt: Date? = nil, pending: String? = nil, locked: Bool = false, reports: Set<String> = [], presenting: String? = nil) -> RoomInput {
        RoomInput(room: room, onLine: onLine, agents: agents, busy: busy, tasks: RoomTaskEntry.of(agents), servers: servers ?? [studio, mac, work], current: current, movedAt: movedAt, pending: pending, locked: locked, presenting: presenting, reports: reports, now: now)
    }

    func layout(_ input: RoomInput) -> RoomLayout {
        RoomLayout.of(input)
    }

    func group(_ layout: RoomLayout, _ id: RoomGroupId) -> RoomGroup? {
        layout.groups.first { $0.id == id }
    }

    func testAPlainCallHasOneSeatAndTheRestOfTheServerBelow() {
        let room = layout(input(room: nil, onLine: RoomOnLine(agentId: "hb", name: "HeartBit")))
        XCTAssertEqual(room.label, "Studio")
        XCTAssertEqual(room.count, 1)
        XCTAssertEqual(room.countText, "1 in the room")
        XCTAssertEqual(room.large.agentId, "hb")
        XCTAssertEqual(room.large.name, "HeartBit")
        XCTAssertEqual(room.large.look, pink)
        XCTAssertEqual(room.large.under, "Studio · Opus 5.5")
        XCTAssertEqual(room.groups.map(\.id), [.here, .servers])
        XCTAssertEqual(room.groups.map(\.heading), ["On Studio", "Other servers"])
        let here = group(room, .here)!.tiles
        XCTAssertEqual(here.map(\.key), ["agent:rvn", "agent:recapp", "task:t-hb-1", "task:t-rvn-1", "task:t-hb-2"])
        XCTAssertEqual(here.map(\.caption), ["Working · 2 sub-agents", "Idle", "working", "idle", "failed"])
        XCTAssertEqual(here.map(\.to), [.agent("rvn"), .agent("recapp"), .thread("t-hb-1"), .thread("t-rvn-1"), .thread("t-hb-2")])
        XCTAssertEqual(here.map(\.label), ["Bring RVN in", "Bring RECAPP in", "Bring Onboarding in", "Bring Reports in", "Bring Push in"])
        XCTAssertEqual(here[2].owner, "HeartBit")
        let servers = group(room, .servers)!.tiles
        XCTAssertEqual(servers.map(\.name), ["Mac", "Work"])
        XCTAssertEqual(servers.map(\.caption), ["Global", ""])
        XCTAssertEqual(servers.map(\.label), ["Go to Mac", "Go to Work"])
        XCTAssertEqual(servers.map(\.to), [.server("Mac", agentId: nil), .server("Work", agentId: nil)])
        XCTAssertTrue(room.tiles.allSatisfy { $0.press && !$0.pending })
    }

    func testAfterATransferTheOneWhoLeftIsInWereHereNewestFirst() {
        let seats = [
            RoomSeat(agentId: "hb", name: "HeartBit", state: .here),
            RoomSeat(agentId: "recapp", name: "RECAPP", state: .left, leftAt: ms(-700)),
            RoomSeat(agentId: "rvn", name: "Raven (old name)", look: pink, state: .left, leftAt: ms(-5)),
            RoomSeat(agentId: "front", name: "Global", look: blue, environment: CallEnvironment(name: "Mac", url: "https://mac.example.test"), state: .left, leftAt: ms(-65)),
            RoomSeat(agentId: "gone", name: "Gone agent", state: .left, leftAt: nil),
        ]
        let room = layout(input(room: seats, onLine: RoomOnLine(agentId: "hb", name: "HeartBit")))
        XCTAssertEqual(room.count, 5)
        XCTAssertEqual(room.groups.map(\.id), [.left, .here, .servers])
        let left = group(room, .left)!.tiles
        XCTAssertEqual(left.map(\.name), ["RVN", "Global", "RECAPP", "Gone agent"])
        XCTAssertEqual(left.map(\.caption), ["left 0:05 ago", "Mac · left 1:05 ago", "left 11 min ago", "left"])
        XCTAssertEqual(left.map(\.brief), ["left 0:05 ago", "Mac · 1:05", "left 11 min ago", "left"])
        XCTAssertEqual(left.map { $0.caption(in: .strip) }, ["left 0:05 ago", "Mac · 1:05", "left 11 min ago", "left"])
        XCTAssertEqual(left.map(\.to), [.agent("rvn"), .server("Mac", agentId: "front"), .agent("recapp"), .agent("gone")])
        XCTAssertEqual(left[0].look, blue)
        XCTAssertTrue(left[0].local)
        XCTAssertEqual(left[1].look, blue)
        XCTAssertFalse(left[1].local)
        XCTAssertEqual(left[1].place, "Mac")
        XCTAssertTrue(left.allSatisfy(\.dim))
        XCTAssertEqual(group(room, .here)!.tiles.filter { $0.kind == .agent }.map(\.key), [])
    }

    func testASeatWhoseAgentIsInAnotherCallSaysSoAndTakesNoPress() {
        let seats = [RoomSeat(agentId: "hb", name: "HeartBit", state: .here), RoomSeat(agentId: "rvn", name: "RVN", state: .left, leftAt: ms(-5))]
        let room = layout(input(room: seats, onLine: RoomOnLine(agentId: "hb", name: "HeartBit"), busy: ["rvn", "recapp"]))
        let seat = group(room, .left)!.tiles[0]
        XCTAssertEqual(seat.caption, "in another call")
        XCTAssertEqual(seat.brief, "in another call")
        XCTAssertTrue(seat.busy)
        XCTAssertFalse(seat.press)
        let recapp = group(room, .here)!.tiles.first { $0.key == "agent:recapp" }
        XCTAssertEqual(recapp?.caption, "In a call")
        XCTAssertEqual(recapp?.dot, .call)
        XCTAssertEqual(recapp?.press, true)
    }

    func testTheArrivingAgentTakesTheLargePlaceAtOnceAndTheOldOneLeaves() {
        let seats = [RoomSeat(agentId: "rvn", name: "RVN", state: .here), RoomSeat(agentId: "hb", name: "HeartBit", task: SeatTask(threadId: "t-hb-1", title: "Onboarding"), state: .left, leftAt: ms(-300))]
        let moved = now.addingTimeInterval(-2)
        let room = layout(input(room: seats, onLine: RoomOnLine(agentId: "hb", name: "HeartBit"), movedAt: moved))
        XCTAssertEqual(room.large.agentId, "hb")
        XCTAssertEqual(room.large.task, "Onboarding")
        XCTAssertEqual(room.large.under, "task · Studio · Opus 5.5")
        XCTAssertEqual(room.count, 2)
        XCTAssertEqual(group(room, .left)!.tiles.map(\.caption), ["left 0:02 ago"])
        XCTAssertFalse(group(room, .here)!.tiles.contains { $0.key == "task:t-hb-1" })

        let remote = layout(input(room: seats, onLine: RoomOnLine(agentId: "front", name: "Global", server: "Mac", look: blue), movedAt: moved))
        XCTAssertEqual(remote.large.name, "Global")
        XCTAssertEqual(remote.large.look, blue)
        XCTAssertTrue(remote.large.remote)
        XCTAssertEqual(remote.large.under, "Mac")
        XCTAssertEqual(remote.count, 3)
        XCTAssertEqual(group(remote, .left)!.tiles.map(\.name), ["RVN", "HeartBit"])
    }

    func testTheSeatsAreTheServerOnesWhenItsHereSeatIsTheAgentOnTheLine() {
        let seats = [RoomSeat(agentId: "front", name: "Global", state: .here), RoomSeat(agentId: "rvn", name: "RVN", environment: CallEnvironment(name: "Studio", url: ""), state: .left, leftAt: ms(-3))]
        let room = layout(input(room: seats, onLine: RoomOnLine(agentId: "front", name: "Global"), current: "Mac"))
        XCTAssertEqual(room.label, "Mac")
        XCTAssertEqual(room.groups.map(\.heading), ["Were here", "On Mac", "Other servers"])
        XCTAssertEqual(room.large.under, "Mac")
        XCTAssertEqual(group(room, .left)!.tiles.map(\.caption), ["Studio · left 0:03 ago"])
        XCTAssertEqual(group(room, .left)!.tiles.map(\.to), [.server("Studio", agentId: "rvn")])
        XCTAssertEqual(group(room, .servers)!.tiles.map(\.name), ["Studio", "Work"])
    }

    func testTheServerNameIsInTheUnderLineOnlyWhenMoreThanOneServerIsKnown() {
        let alone = layout(input(room: nil, onLine: RoomOnLine(agentId: "recapp", name: "RECAPP"), servers: [], current: nil))
        XCTAssertEqual(alone.large.under, "")
        XCTAssertNil(alone.label)
        XCTAssertEqual(alone.groups.map(\.heading), ["On this server"])
    }

    func testTasksAreTheCallableOnesLatestFirstAtMostSixAndAReportComesFirst() {
        var many: [SubView] = []
        for index in 0..<9 {
            many.append(SubView(id: "t-\(index)", title: "Task \(index)", state: .active, runStatus: "running", activityAt: stamp(-Double(index) * 60), callable: true))
        }
        let owner = AgentView(id: "x", name: "X", subagents: many)
        let tasks = RoomTaskEntry.of([owner])
        var given = input(room: nil, onLine: RoomOnLine(agentId: "x", name: "X"), reports: ["t-8"])
        given.agents = [owner]
        given.tasks = tasks
        let here = group(layout(given), .here)!.tiles
        XCTAssertEqual(here.map(\.key), ["task:t-8", "task:t-0", "task:t-1", "task:t-2", "task:t-3", "task:t-4", "task:t-5"])
        XCTAssertEqual(here[0].caption, "report ready")
        XCTAssertTrue(here[0].hand)
        XCTAssertEqual(RoomTaskEntry.of(agents, waiting: ["t-hb-1"]).first { $0.threadId == "t-hb-1" }?.tone, .wait)
    }

    func testWhilePendingThePressedTileSaysJoiningAndNoTileTakesAPress() {
        let room = layout(input(room: nil, onLine: RoomOnLine(agentId: "hb", name: "HeartBit"), pending: "agent:rvn"))
        let pressed = room.tile("agent:rvn")!
        XCTAssertTrue(pressed.pending)
        XCTAssertEqual(pressed.caption(in: .columns), "joining…")
        XCTAssertEqual(pressed.caption(in: .strip), "joining…")
        XCTAssertTrue(room.tiles.allSatisfy { !$0.press })
        let locked = layout(input(room: nil, onLine: RoomOnLine(agentId: "hb", name: "HeartBit"), locked: true))
        XCTAssertTrue(locked.tiles.allSatisfy { !$0.press && !$0.pending })
    }

    func testTheGroupsArrangeByTheStageWidth() {
        XCTAssertEqual(RoomArrangement.of(width: 1280), .columns)
        XCTAssertEqual(RoomArrangement.of(width: 720), .columns)
        XCTAssertEqual(RoomArrangement.of(width: 719), .rows)
        XCTAssertEqual(RoomArrangement.of(width: 480), .rows)
        XCTAssertEqual(RoomArrangement.of(width: 479), .strip)
        XCTAssertEqual(RoomArrangement.of(width: 390), .strip)
    }

    func testFocusOnATileTheMoveTookAwayGoesToTheTileOfTheAgentWhoLeft() {
        let before = layout(input(room: [RoomSeat(agentId: "hb", name: "HeartBit", state: .here)], onLine: RoomOnLine(agentId: "hb", name: "HeartBit")))
        let after = layout(input(room: [RoomSeat(agentId: "rvn", name: "RVN", state: .here), RoomSeat(agentId: "hb", name: "HeartBit", state: .left, leftAt: ms(-1))], onLine: RoomOnLine(agentId: "rvn", name: "RVN")))
        XCTAssertEqual(RoomLayout.focus(after: "agent:rvn", before: before, now: after), "seat:/hb")
        XCTAssertEqual(RoomLayout.focus(after: "agent:recapp", before: before, now: after), "agent:recapp")
        XCTAssertNil(RoomLayout.focus(after: nil, before: before, now: after))
        XCTAssertNil(RoomLayout.focus(after: "agent:gone", before: after, now: after))
    }

    func testTheTopLineSaysWhoIsPresentingWhenASheetIsOpen() {
        let room = layout(input(room: nil, onLine: RoomOnLine(agentId: "hb", name: "HeartBit"), presenting: "hb"))
        XCTAssertEqual(room.label, "HeartBit is presenting")
    }

    func testBusyAgentsAreThoseInAnActiveCallThatIsNotThisOne() {
        let calls: [String: CallView] = [
            "c1": CallView(id: "c1", agentId: "rvn", direction: .incoming, status: .active, startedAt: ""),
            "c2": CallView(id: "c2", agentId: "hb", direction: .incoming, status: .active, startedAt: ""),
            "c3": CallView(id: "c3", agentId: "recapp", direction: .incoming, status: .ended, startedAt: ""),
        ]
        XCTAssertEqual(RoomInput.busy(calls, own: ["c2"]), ["rvn"])
    }

    func testTheLeftTimeReadsMinutesOnlyFromTenMinutesOn() {
        XCTAssertEqual(RoomText.ago(now.addingTimeInterval(-59), now: now), "0:59")
        XCTAssertEqual(RoomText.ago(now.addingTimeInterval(-599), now: now), "9:59")
        XCTAssertEqual(RoomText.ago(now.addingTimeInterval(-600), now: now), "10 min")
        XCTAssertEqual(RoomText.ago(now.addingTimeInterval(5), now: now), "0:00")
        XCTAssertEqual(RoomText.leftAgo(nil, now: now), "left")
    }
}
