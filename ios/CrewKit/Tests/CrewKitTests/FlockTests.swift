import Foundation
import XCTest
@testable import CrewKit

final class FlockTests: XCTestCase {
    let now: Date = CrewDate.parse("2026-12-11T14:00:00.000Z")!

    let frame: String = #"""
    {"t":"tree","tree":{"at":"2026-12-11T14:00:00.000Z","nodes":[
      {"id":"agent:rvn","parent":null,"agentId":"rvn","kind":"bird","title":"RVN","status":"running","background":false,"activity":"Reading the logs","link":"https://app.t3.codes/threads/env/mcp%3A1","startedAt":"2026-12-11T13:00:00.000Z","endedAt":null},
      {"id":"crew:s1","parent":"agent:rvn","agentId":"rvn","kind":"sub","title":"Migrate the reports\nto the new API","status":"idle","background":false,"activity":null,"link":"https://app.t3.codes/threads/env/crew%3As1","startedAt":"2026-12-11T13:10:00.000Z","endedAt":null,"more":2},
      {"id":"thread:subagent:a1","parent":"crew:s1","agentId":"rvn","kind":"helper","title":"Review the diff","status":"running","background":true,"activity":"Running npm test","link":"https://app.t3.codes/threads/env/thread%3Asubagent%3Aa1","startedAt":"2026-12-11T13:50:00.000Z","endedAt":null},
      {"id":"task:crew:s1:b7","parent":"crew:s1","agentId":"rvn","kind":"task","title":"Wait for CI","status":"running","background":true,"activity":"gh run watch","link":null,"startedAt":null,"endedAt":null},
      {"id":"crew:s2","parent":"agent:rvn","agentId":"rvn","kind":"monster","title":"Letter","status":"exploded","background":false,"link":"javascript:alert(1)","startedAt":null,"endedAt":null},
      {"id":"agent:chats","agentId":"chats","kind":"bird","title":"Chats","status":"idle"},
      {"id":"","agentId":"chats","kind":"sub","title":"no id"},
      {"id":"x","kind":"sub","title":"no agent"},
      {"id":"orphan","parent":"nowhere","agentId":"chats","kind":"outside","title":"RVN orchestrator","status":"idle"}
    ],"links":[
      {"from":"agent:rvn","to":"agent:chats","kind":"peer","count":3,"lastAt":"2026-12-11T13:55:00.000Z"},
      {"from":"agent:chats","to":"agent:rvn","kind":"peer","count":1,"lastAt":"2026-12-11T12:00:00.000Z"},
      {"from":"orphan","to":"orphan","kind":"thread","count":1,"lastAt":""},
      {"to":"agent:rvn","kind":"thread"}
    ]}}
    """#

    func tree() throws -> FlockTree {
        guard case .tree(let tree) = try XCTUnwrap(ServerFrame.decode(frame)) else {
            XCTFail("not a tree frame")
            return FlockTree()
        }
        return tree
    }

    func testDecodesTheTreeFrameTolerantly() throws {
        let tree = try tree()
        XCTAssertEqual(tree.nodes.map(\.id), ["agent:rvn", "crew:s1", "thread:subagent:a1", "task:crew:s1:b7", "crew:s2", "agent:chats", "orphan"])
        let sub = try XCTUnwrap(tree.nodes.first { $0.id == "crew:s1" })
        XCTAssertEqual(sub.title, "Migrate the reports to the new API")
        XCTAssertEqual(sub.more, 2)
        let odd = try XCTUnwrap(tree.nodes.first { $0.id == "crew:s2" })
        XCTAssertEqual(odd.status, .idle)
        XCTAssertEqual(odd.kind.rawValue, "monster")
        XCTAssertNil(odd.linkURL)
        XCTAssertEqual(tree.nodes.first?.linkURL?.host, "app.t3.codes")
        XCTAssertEqual(tree.links.count, 2)
        XCTAssertEqual(ServerFrame.decode(#"{"t":"tree","tree":{"links":[]}}"#), .unknown(type: "tree"))
    }

    func testStateKeepsTheLatestTree() throws {
        var state = CrewState()
        state.apply(try XCTUnwrap(ServerFrame.decode(frame)))
        XCTAssertEqual(state.tree?.nodes.count, 7)
    }

    func testWatchFrame() {
        XCTAssertEqual(ClientFrame.treeWatch(on: true).encoded(), #"{"on":true,"t":"tree.watch"}"#)
        XCTAssertEqual(ClientFrame.treeWatch(on: false).encoded(), #"{"on":false,"t":"tree.watch"}"#)
    }

    func testForestAttachesOrphansToTheirBirdAndBreaksLoops() throws {
        var tree = try tree()
        tree.nodes.append(FlockNode(id: "l1", parent: "l2", agentId: "chats", kind: .helper, title: "loop 1"))
        tree.nodes.append(FlockNode(id: "l2", parent: "l1", agentId: "chats", kind: .helper, title: "loop 2"))
        tree.nodes.append(FlockNode(id: "lost", parent: nil, agentId: "nobody", kind: .sub, title: "no bird"))
        let forest = FlockForest(tree)
        XCTAssertEqual(forest.birds.map(\.id), ["agent:rvn", "agent:chats"])
        XCTAssertEqual(forest.node("orphan")?.parent, "agent:chats")
        XCTAssertNil(forest.node("lost"))
        XCTAssertEqual(forest.children(of: "crew:s1").map(\.id), ["thread:subagent:a1", "task:crew:s1:b7"])
        XCTAssertEqual(forest.descendants(of: "agent:rvn").map(\.depth), [1, 2, 2, 1])
        let chats = forest.descendants(of: "agent:chats").map(\.node.id)
        XCTAssertTrue(chats.contains("l1") && chats.contains("l2"))
        XCTAssertEqual(Set(chats).count, chats.count)
    }

    func testCountsAndSummary() throws {
        let counts = FlockForest(try tree()).counts
        XCTAssertEqual(counts, FlockCounts(birds: 2, running: 1, background: 2, waiting: 0, helpers: 1))
        XCTAssertEqual(FlockText.summary(counts), "2 birds · 1 running · 2 in the background")
        XCTAssertEqual(FlockText.summary(FlockCounts(birds: 1)), "1 bird · all quiet")
        XCTAssertEqual(FlockText.summary(FlockCounts(birds: 3, waiting: 2)), "3 birds · 2 need you")
    }

    func testTexts() {
        let running = FlockNode(id: "h", agentId: "rvn", kind: .helper, title: "Review", status: .running, background: true, startedAt: "2026-12-11T13:46:00.000Z")
        XCTAssertEqual(FlockText.state(running, now: now), "In the background · 14 min")
        let done = FlockNode(id: "d", agentId: "rvn", kind: .delegate, title: "Dossier", status: .done, endedAt: "2026-12-11T12:00:00.000Z")
        XCTAssertEqual(FlockText.state(done, now: now), "Done 2 h ago")
        let fresh = FlockNode(id: "f", agentId: "rvn", kind: .sub, title: "Fix", status: .failed, endedAt: "2026-12-11T13:59:40.000Z")
        XCTAssertEqual(FlockText.state(fresh, now: now), "Failed just now")
        XCTAssertEqual(FlockText.state(FlockNode(id: "w", agentId: "rvn", kind: .sub, title: "W", status: .waiting), now: now), "Needs you")
        XCTAssertEqual(FlockText.kind(.helper), "Claude sub-agent")
        XCTAssertEqual(FlockText.kind(FlockKind(rawValue: "new")), "Thread")
        XCTAssertEqual(FlockText.more(1), "+1 finished")
        XCTAssertEqual(FlockText.link(FlockLink(from: "a", to: "b", count: 3, lastAt: "2026-12-11T13:55:00.000Z"), now: now), "3 messages · 5 min ago")
        XCTAssertTrue(FlockText.isFresh(FlockLink(from: "a", to: "b", lastAt: "2026-12-11T13:55:00.000Z"), now: now))
        XCTAssertFalse(FlockText.isFresh(FlockLink(from: "a", to: "b", lastAt: "2026-12-11T13:40:00.000Z"), now: now))
        XCTAssertEqual(FlockText.accessibility(running, now: now), "Review. Claude sub-agent. In the background · 14 min")
        XCTAssertTrue(FlockText.hint(desk: true).hasPrefix("Click"))
        XCTAssertTrue(FlockText.hint(desk: false).hasPrefix("Tap"))
    }

    func testTintComesFromTheLookElseIsStable() {
        let catalog = LookCatalog(shapes: [LookOption(id: "round", label: "Round")], colors: [LookColor(id: "pink", label: "Pink", base: "#ff3399", deep: "#aa0055", soft: "#ffd6e8")], crests: [LookOption(id: "heart", label: "Heart")], version: 1)
        let agent = AgentView(id: "heartbit", name: "HeartBit", look: Look(shape: "round", color: "pink", crest: "heart"))
        XCTAssertEqual(FlockTint.rgb(agent: agent, agentId: "heartbit", catalog: catalog), 0xFF3399)
        let first = FlockTint.rgb(agent: nil, agentId: "rvn", catalog: nil)
        XCTAssertEqual(first, FlockTint.rgb(agent: AgentView(id: "rvn", name: "RVN"), agentId: "rvn", catalog: catalog))
        XCTAssertTrue(FlockTint.fallback.contains(first))
    }

    func testBranchStylesFollowTheBusiestDescendant() throws {
        let forest = FlockForest(try tree())
        XCTAssertEqual(forest.strongest(under: "crew:s1"), .background)
        XCTAssertEqual(forest.strongest(under: "agent:chats"), .quiet)
        XCTAssertEqual(FlockBranchStyle.of(FlockNode(id: "q", agentId: "a", kind: .sub, title: "", status: .queued)), .background)
        XCTAssertTrue(FlockBranchStyle.background.flows)
        XCTAssertFalse(FlockBranchStyle.waiting.flows)
    }

    func testOneColumnOnThePhoneThreeOnAWideMac() {
        XCTAssertEqual(FlockLayout.columns(width: 402, metrics: .phone), 1)
        XCTAssertEqual(FlockLayout.columns(width: 760, metrics: .phone), 2)
        XCTAssertEqual(FlockLayout.columns(width: 1400, metrics: .desk), 3)
        XCTAssertEqual(FlockLayout.columns(width: 3000, metrics: .desk), 3)
        XCTAssertEqual(FlockLayout.columns(width: 200, metrics: .desk), 1)
    }

    func testOutlineLayoutOnThePhone() throws {
        let metrics = FlockMetrics.phone
        let layout = FlockLayout.make(tree: try tree(), width: 402, metrics: metrics, now: now)
        XCTAssertEqual(layout.columns, 1)
        XCTAssertEqual(layout.cards.map(\.id), ["agent:rvn", "agent:chats"])
        let rvn = layout.cards[0]
        XCTAssertEqual(rvn.frame.x, 16)
        XCTAssertEqual(rvn.frame.width, 370 - (metrics.laneRoom - metrics.outer))
        XCTAssertNil(rvn.empty)
        let s1 = try XCTUnwrap(layout.placement("crew:s1"))
        let helper = try XCTUnwrap(layout.placement("thread:subagent:a1"))
        let s2 = try XCTUnwrap(layout.placement("crew:s2"))
        XCTAssertEqual(s1.depth, 1)
        XCTAssertEqual(helper.depth, 2)
        XCTAssertEqual(helper.icon.x - s1.icon.x, metrics.indent)
        XCTAssertEqual(s1.icon.x - rvn.bird.icon.x, metrics.firstIndent)
        XCTAssertEqual(helper.frame.y, s1.frame.maxY)
        XCTAssertEqual(layout.more.first?.parentId, "crew:s1")
        XCTAssertEqual(layout.more.first?.count, 2)
        XCTAssertEqual(s2.frame.y, (layout.more.first?.frame.maxY ?? 0))
        XCTAssertEqual(rvn.frame.maxY, s2.frame.maxY + metrics.padding)
        XCTAssertLessThanOrEqual(helper.frame.maxX, rvn.frame.maxX - metrics.padding)
        let chats = layout.cards[1]
        XCTAssertEqual(chats.frame.y, rvn.frame.maxY + metrics.gap)
        XCTAssertNotNil(layout.placement("orphan"))
        XCTAssertNil(chats.empty)
        XCTAssertTrue(layout.animated)
        XCTAssertEqual(layout.size.height, chats.frame.maxY + metrics.outer)
    }

    func testBranchesCarryTheTrunkToTheBusiestSiblingBelow() throws {
        let layout = FlockLayout.make(tree: try tree(), width: 402, metrics: .phone, now: now)
        let toS1 = try XCTUnwrap(layout.branches.first { $0.childId == "crew:s1" })
        let toS2 = try XCTUnwrap(layout.branches.first { $0.childId == "crew:s2" })
        let rvn = layout.cards[0].bird
        XCTAssertEqual(toS1.trunkX, rvn.icon.x)
        XCTAssertEqual(toS1.trunkTop, rvn.icon.y + FlockMetrics.phone.avatar / 2)
        XCTAssertEqual(toS1.twig, .background)
        XCTAssertEqual(toS1.trunk, .background)
        XCTAssertEqual(toS2.trunkTop, try XCTUnwrap(layout.placement("crew:s1")).icon.y)
        XCTAssertEqual(toS2.twig, .quiet)
        XCTAssertEqual(toS2.trunk, .quiet)
        let toTask = try XCTUnwrap(layout.branches.first { $0.childId == "task:crew:s1:b7" })
        XCTAssertTrue(toTask.dotted)
        XCTAssertNotNil(layout.branches.first { $0.childId == "more:crew:s1" })
    }

    func testAnEmptyBirdGetsItsRestingRow() {
        let tree = FlockTree(nodes: [FlockNode(id: "agent:a", agentId: "a", kind: .bird, title: "A")])
        let layout = FlockLayout.make(tree: tree, width: 402, now: now)
        XCTAssertNotNil(layout.cards.first?.empty)
        XCTAssertFalse(layout.animated)
    }

    func testBirdOrderFollowsTheChatList() throws {
        let layout = FlockLayout.make(tree: try tree(), order: ["chats", "heartbit"], width: 402, now: now)
        XCTAssertEqual(layout.cards.map(\.id), ["agent:chats", "agent:rvn"])
    }

    func testLinksMergeBothDirectionsAndBracketInTheSameColumn() throws {
        let layout = FlockLayout.make(tree: try tree(), width: 402, metrics: .phone, now: now)
        XCTAssertEqual(layout.routes.count, 1)
        let route = layout.routes[0]
        XCTAssertEqual(route.count, 4)
        XCTAssertTrue(route.forward && route.backward)
        XCTAssertEqual(route.kind, FlockLink.peer)
        XCTAssertTrue(route.fresh)
        guard case .bracket(let points) = route.shape else { return XCTFail("not a bracket") }
        XCTAssertEqual(points.count, 4)
        XCTAssertEqual(points[1].x, layout.cards[0].frame.maxX + 4)
        XCTAssertEqual(route.a, "agent:chats")
        XCTAssertEqual(route.start.y, layout.cards[1].bird.icon.y)
        XCTAssertEqual(route.end.y, layout.cards[0].bird.icon.y)
        XCTAssertEqual(route.middle.x, points[1].x)
    }

    func testOverlappingBracketsTakeSeparateLanes() {
        let tree = FlockTree(nodes: [
            FlockNode(id: "agent:a", agentId: "a", kind: .bird, title: "A"),
            FlockNode(id: "s1", agentId: "a", kind: .sub, title: "1"),
            FlockNode(id: "s2", agentId: "a", kind: .sub, title: "2"),
            FlockNode(id: "s3", agentId: "a", kind: .sub, title: "3"),
        ], links: [
            FlockLink(from: "s1", to: "s3", lastAt: "2026-12-11T10:00:00.000Z"),
            FlockLink(from: "s1", to: "s2", lastAt: "2026-12-11T10:00:00.000Z"),
        ])
        let layout = FlockLayout.make(tree: tree, width: 402, now: now)
        let xs: [Double] = layout.routes.compactMap { route in
            if case .bracket(let points) = route.shape { return points[1].x }
            return nil
        }
        XCTAssertEqual(Set(xs).count, 2)
        XCTAssertFalse(layout.routes.contains { $0.fresh })
    }

    func testLinksAcrossColumnsRunThroughTheGapBetweenThem() {
        let tree = FlockTree(nodes: [
            FlockNode(id: "agent:a", agentId: "a", kind: .bird, title: "A"),
            FlockNode(id: "agent:b", agentId: "b", kind: .bird, title: "B"),
            FlockNode(id: "b1", agentId: "b", kind: .sub, title: "1"),
        ], links: [FlockLink(from: "b1", to: "agent:a", kind: FlockLink.thread, count: 2, lastAt: "2026-12-11T13:58:00.000Z")])
        let layout = FlockLayout.make(tree: tree, width: 1200, metrics: .desk, now: now)
        XCTAssertEqual(layout.columns, 2)
        let route = layout.routes[0]
        XCTAssertEqual(route.a, "agent:a")
        XCTAssertFalse(route.forward)
        XCTAssertTrue(route.backward)
        guard case .bracket(let points) = route.shape else { return XCTFail("not a bracket") }
        let left = layout.cards[0].frame
        let right = layout.cards[1].frame
        XCTAssertEqual(points.first, FlockPoint(x: left.maxX - 2, y: layout.cards[0].bird.icon.y))
        XCTAssertEqual(points.last, FlockPoint(x: right.x + 2, y: try! XCTUnwrap(layout.placement("b1")).icon.y))
        XCTAssertEqual(points.count, 4)
        XCTAssertGreaterThan(points[1].x, left.maxX)
        XCTAssertLessThan(points[1].x, right.x)
        XCTAssertEqual(points[1].x, points[2].x)
        XCTAssertEqual(route.middle.x, points[1].x)
    }

    func testALinkOverAColumnGoesAroundItsCards() throws {
        var nodes: [FlockNode] = ["a", "b", "c"].map { FlockNode(id: "agent:\($0)", agentId: $0, kind: .bird, title: $0.uppercased()) }
        for n in 1...6 { nodes.append(FlockNode(id: "b\(n)", agentId: "b", kind: .sub, title: "\(n)")) }
        nodes.append(FlockNode(id: "agent:d", agentId: "d", kind: .bird, title: "D"))
        nodes.append(FlockNode(id: "c1", agentId: "c", kind: .sub, title: "C1"))
        let tree = FlockTree(nodes: nodes, links: [
            FlockLink(from: "agent:a", to: "c1", count: 1, lastAt: "2026-12-11T13:00:00.000Z"),
            FlockLink(from: "agent:d", to: "c1", count: 1, lastAt: "2026-12-11T13:00:00.000Z"),
        ])
        let layout = FlockLayout.make(tree: tree, width: 1400, metrics: .desk, now: now)
        XCTAssertEqual(layout.columns, 3)
        let middle = layout.cards.filter { $0.bird.column == 1 }.map(\.frame)
        XCTAssertFalse(middle.isEmpty)
        XCTAssertEqual(layout.routes.count, 2)
        for route in layout.routes {
            guard case .bracket(let points) = route.shape else { return XCTFail("not a bracket") }
            for (p, q) in zip(points, points.dropFirst()) {
                for frame in layout.cards.map(\.frame) {
                    let crosses = p.y == q.y
                        ? p.y > frame.y && p.y < frame.maxY && min(p.x, q.x) < frame.maxX - 4 && max(p.x, q.x) > frame.x + 4
                        : p.x > frame.x + 4 && p.x < frame.maxX - 4 && min(p.y, q.y) < frame.maxY && max(p.y, q.y) > frame.y
                    XCTAssertFalse(crosses, "\(route.id) crosses the card at \(frame)")
                }
            }
            XCTAssertLessThanOrEqual(points.map(\.y).max() ?? 0, layout.size.height)
        }
    }

    func testLanesAndBadgesStayOnThePhoneScreen() throws {
        let layout = FlockLayout.make(tree: try tree(), width: 402, metrics: .phone, now: now)
        let lanes = FlockLayout.make(tree: FlockTree(nodes: (try tree()).nodes, links: (0..<3).map { FlockLink(from: "agent:rvn", to: "crew:s\($0 % 2 + 1)", count: 1, lastAt: "2026-12-11T13:00:00.000Z") }), width: 402, metrics: .phone, now: now)
        for route in layout.routes + lanes.routes {
            guard case .bracket(let points) = route.shape else { return XCTFail("not a bracket") }
            XCTAssertLessThanOrEqual((points.map(\.x).max() ?? 0) + 8, 402 - 4)
        }
        let plain = FlockLayout.make(tree: FlockTree(nodes: (try tree()).nodes), width: 402, metrics: .phone, now: now)
        XCTAssertEqual(plain.cards[0].frame.width, 370)
    }

    func testTheWatchIsReplayedAfterAReconnectUntilItStops() async throws {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.watchTree(true)
        XCTAssertFalse(offline)
        await connection.start()
        let watched = await eventually { pool.transports.first?.sentTexts.contains { jsonObject($0)["t"] as? String == "tree.watch" && jsonObject($0)["on"] as? Bool == true } ?? false }
        XCTAssertTrue(watched)
        pool.transports.first?.deliver(text: frame)
        let shown = await eventually { await connection.state.tree?.nodes.count == 7 }
        XCTAssertTrue(shown)
        pool.transports.first?.close()
        let again = await eventually { pool.transports.count >= 2 && pool.transports.last?.sentTexts.contains { jsonObject($0)["t"] as? String == "tree.watch" } == true }
        XCTAssertTrue(again)
        let stop = await connection.watchTree(false)
        XCTAssertTrue(stop)
        pool.transports.last?.close()
        let third = await eventually { pool.transports.count >= 3 }
        XCTAssertTrue(third)
        _ = await eventually { await connection.state.connection == .open }
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertFalse(pool.transports.last?.sentTypes.contains("tree.watch") ?? true)
        await connection.stop()
    }
}
