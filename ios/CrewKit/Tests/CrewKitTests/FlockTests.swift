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

    func busy() -> FlockTree {
        var nodes: [FlockNode] = []
        func bird(_ id: String, _ status: FlockStatus = .idle, more: Int = 0) {
            nodes.append(FlockNode(id: "agent:\(id)", agentId: id, kind: .bird, title: id.uppercased(), status: status, more: more))
        }
        func add(_ id: String, _ parent: String, _ agent: String, _ kind: FlockKind = .sub, _ status: FlockStatus = .running) {
            nodes.append(FlockNode(id: id, parent: parent, agentId: agent, kind: kind, title: "Task \(id) with a longer title", status: status))
        }
        bird("rvn", .running)
        bird("workers", .running)
        bird("heartbit", .waiting)
        bird("recapp", more: 2)
        bird("chats")
        add("r1", "agent:rvn", "rvn")
        add("r1a", "r1", "rvn", .helper)
        add("r1b", "r1", "rvn", .task)
        add("r2", "agent:rvn", "rvn", .sub, .idle)
        add("r3", "agent:rvn", "rvn", .outside, .idle)
        add("w1", "agent:workers", "workers")
        add("w1a", "w1", "workers", .delegate)
        add("w1a1", "w1a", "workers", .helper)
        add("w1b", "w1", "workers", .helper, .done)
        add("w1c", "w1", "workers", .task)
        add("h1", "agent:heartbit", "heartbit", .helper, .waiting)
        add("h2", "agent:heartbit", "heartbit", .helper, .failed)
        for n in 1...6 { add("c\(n)", "agent:recapp", "recapp", .helper, .done) }
        return FlockTree(nodes: nodes, links: [
            FlockLink(from: "agent:rvn", to: "agent:workers", kind: FlockLink.peer, count: 2, lastAt: "2026-12-11T13:58:00.000Z"),
            FlockLink(from: "agent:workers", to: "agent:rvn", kind: FlockLink.peer, count: 1, lastAt: "2026-12-11T13:20:00.000Z"),
            FlockLink(from: "r3", to: "r1", count: 3, lastAt: "2026-12-11T13:00:00.000Z"),
            FlockLink(from: "agent:workers", to: "r1", count: 1, lastAt: "2026-12-11T13:30:00.000Z"),
        ])
    }

    let order: [String] = ["rvn", "workers", "heartbit", "recapp", "chats"]

    func turn(_ p: FlockPoint, from start: Double) -> Double {
        var a = atan2(p.y, p.x) - start
        while a < 0 { a += 2 * Double.pi }
        while a >= 2 * Double.pi { a -= 2 * Double.pi }
        return a
    }

    func testBirdsSitOnARingInTheMiddleInChatListOrder() throws {
        let layout = FlockLayout.make(tree: busy(), order: order)
        let birds = layout.spots.filter(\.node.isBird)
        XCTAssertEqual(birds.map(\.node.agentId), order)
        let ring = birds[0].center.length
        XCTAssertGreaterThanOrEqual(ring, FlockGeometry.standard.firstRing)
        for bird in birds { XCTAssertEqual(bird.center.length, ring, accuracy: 0.001) }
        XCTAssertEqual(birds[0].center.x, 0, accuracy: 0.001)
        XCTAssertLessThan(birds[0].center.y, 0)
        let start = atan2(birds[0].center.y, birds[0].center.x) - 0.001
        let turns = birds.map { turn($0.center, from: start) }
        XCTAssertEqual(turns, turns.sorted())
        for (a, b) in zip(birds, birds.dropFirst() + [birds[0]]) {
            XCTAssertGreaterThanOrEqual(a.center.distance(to: b.center), FlockGeometry.standard.birdGap - 0.5)
        }
        let swapped = FlockLayout.make(tree: busy(), order: ["chats", "rvn"])
        XCTAssertEqual(swapped.spots.filter(\.node.isBird).first?.node.agentId, "chats")
        XCTAssertEqual(layout.birds.width, layout.birds.height, accuracy: 200)
        XCTAssertTrue(layout.bounds.contains(layout.birds.center))
    }

    func testAgentsFanOutwardFromTheirOwnBird() throws {
        let layout = FlockLayout.make(tree: busy(), order: order)
        for edge in layout.edges {
            let from = try XCTUnwrap(layout.spot(edge.from))
            let to: FlockPoint = layout.spot(edge.to)?.center ?? layout.chips.first { $0.id == edge.to }?.center ?? .zero
            XCTAssertGreaterThan(to.length, from.center.length + 100, edge.id)
        }
        let start = atan2(layout.spots[0].center.y, layout.spots[0].center.x) - 0.6
        let firsts = layout.spots.filter { $0.depth == 1 }.sorted { turn($0.center, from: start) < turn($1.center, from: start) }
        var runs: [String] = []
        for spot in firsts where runs.last != spot.node.agentId { runs.append(spot.node.agentId) }
        XCTAssertEqual(runs, ["rvn", "workers", "heartbit", "recapp"])
        let deep = try XCTUnwrap(layout.spot("w1a1"))
        XCTAssertEqual(deep.depth, 3)
        XCTAssertEqual(layout.chips.map(\.id), ["more:agent:recapp"])
        XCTAssertEqual(layout.chips.first?.count, 2)
    }

    func testNothingOverlapsOnTheBoard() {
        let geometry = FlockGeometry.standard
        var big = busy()
        for n in 1...14 { big.nodes.append(FlockNode(id: "x\(n)", parent: "w1a", agentId: "workers", kind: .helper, title: "Extra helper number \(n) with a title", status: .running)) }
        for tree in [busy(), big, try! tree()] {
            let layout = FlockLayout.make(tree: tree, order: order)
            let spots = layout.spots
            for (i, a) in spots.enumerated() {
                for b in spots[(i + 1)...] {
                    XCTAssertGreaterThanOrEqual(a.center.distance(to: b.center), a.radius + b.radius + 40, "\(a.id) and \(b.id)")
                    XCTAssertFalse(a.label(geometry).intersects(b.circle), "\(a.id)'s label covers \(b.id)")
                    XCTAssertFalse(b.label(geometry).intersects(a.circle), "\(b.id)'s label covers \(a.id)")
                    XCTAssertFalse(a.label(geometry).insetBy(4).intersects(b.label(geometry).insetBy(4)), "labels of \(a.id) and \(b.id)")
                }
            }
        }
    }

    func testOneBirdSitsInTheMiddleWithItsAgentsAllAround() throws {
        let tree = FlockTree(nodes: [
            FlockNode(id: "agent:a", agentId: "a", kind: .bird, title: "A"),
            FlockNode(id: "s1", agentId: "a", kind: .sub, title: "1"),
            FlockNode(id: "s2", agentId: "a", kind: .sub, title: "2"),
            FlockNode(id: "s3", agentId: "a", kind: .sub, title: "3"),
        ])
        let layout = FlockLayout.make(tree: tree)
        XCTAssertEqual(try XCTUnwrap(layout.spot("agent:a")).center, .zero)
        let subs = try ["s1", "s2", "s3"].map { try XCTUnwrap(layout.spot($0)) }
        for sub in subs { XCTAssertEqual(sub.center.length, FlockGeometry.standard.step, accuracy: 0.001) }
        XCTAssertEqual(subs[0].center.x, 0, accuracy: 0.001)
        XCTAssertLessThan(subs[0].center.y, 0)
        XCTAssertEqual(subs[0].center.distance(to: subs[1].center), subs[1].center.distance(to: subs[2].center), accuracy: 0.001)
    }

    func testAnEmptyBirdStandsAlone() {
        let layout = FlockLayout.make(tree: FlockTree(nodes: [FlockNode(id: "agent:a", agentId: "a", kind: .bird, title: "A")]))
        XCTAssertEqual(layout.spots.map(\.id), ["agent:a"])
        XCTAssertTrue(layout.edges.isEmpty)
        XCTAssertFalse(layout.animated(now: now))
        XCTAssertTrue(layout.bounds.contains(.zero))
        XCTAssertTrue(FlockLayout.make(tree: FlockTree()).spots.isEmpty)
    }

    func testBranchesRunFromRimToRimInTheBusiestColour() throws {
        let layout = FlockLayout.make(tree: try tree())
        let s1 = try XCTUnwrap(layout.spot("crew:s1"))
        let helper = try XCTUnwrap(layout.spot("thread:subagent:a1"))
        let edge = try XCTUnwrap(layout.edges.first { $0.to == helper.id })
        XCTAssertEqual(edge.from, s1.id)
        XCTAssertEqual(edge.curve.start.distance(to: s1.center), s1.radius, accuracy: 0.01)
        XCTAssertEqual(edge.curve.end.distance(to: helper.center), helper.radius, accuracy: 0.01)
        XCTAssertGreaterThan((helper.center - edge.curve.end).x * edge.curve.direction(at: 1).x + (helper.center - edge.curve.end).y * edge.curve.direction(at: 1).y, 0)
        XCTAssertEqual(edge.style, .background)
        XCTAssertTrue(edge.dotted)
        let toS1 = try XCTUnwrap(layout.edges.first { $0.to == "crew:s1" })
        XCTAssertEqual(toS1.from, "agent:rvn")
        XCTAssertEqual(toS1.style, .background)
        XCTAssertFalse(toS1.dotted)
        XCTAssertEqual(layout.edges.first { $0.to == "crew:s2" }?.style, .quiet)
        XCTAssertNil(layout.edges.first { $0.to.hasPrefix("more:") })
        let more = try XCTUnwrap(layout.chips.first)
        XCTAssertEqual(more.id, "more:crew:s1")
        XCTAssertEqual(more.count, 2)
        XCTAssertEqual(more.center.distance(to: s1.center), s1.radius, accuracy: 0.001)
        XCTAssertGreaterThan(more.center.x, s1.center.x)
        XCTAssertLessThan(more.center.y, s1.center.y)
        XCTAssertEqual(layout.edges.first { $0.to == "orphan" }?.from, "agent:chats")
        XCTAssertEqual(layout.edges.first { $0.to == "orphan" }?.dotted, true)
        XCTAssertEqual(layout.spot("agent:rvn")?.style, .live)
    }

    func testMessagesBothWaysGetTwoArrowsBowedApart() throws {
        let layout = FlockLayout.make(tree: try tree())
        XCTAssertEqual(layout.arrows.map(\.id), ["agent:chats>agent:rvn", "agent:rvn>agent:chats"])
        let back = layout.arrows[0]
        let there = layout.arrows[1]
        XCTAssertEqual(there.count, 3)
        XCTAssertEqual(back.count, 1)
        XCTAssertEqual(there.kind, FlockLink.peer)
        let rvn = try XCTUnwrap(layout.spot("agent:rvn"))
        let chats = try XCTUnwrap(layout.spot("agent:chats"))
        func side(_ p: FlockPoint) -> Double {
            let line = chats.center - rvn.center
            let off = p - rvn.center
            return line.x * off.y - line.y * off.x
        }
        XCTAssertLessThan(side(there.badge) * side(back.badge), 0)
        XCTAssertEqual(there.curve.start.distance(to: rvn.center), rvn.radius + 2, accuracy: 0.01)
        XCTAssertEqual(there.curve.end.distance(to: chats.center), chats.radius + 3, accuracy: 0.01)
        let into = chats.center - there.curve.end
        let heading = there.curve.direction(at: 1)
        XCTAssertGreaterThan(into.x * heading.x + into.y * heading.y, 0)
        XCTAssertTrue(FlockText.isFresh(there.link, now: now))
        XCTAssertFalse(FlockText.isFresh(back.link, now: now))
        XCTAssertTrue(layout.animated(now: now))
    }

    func testANodesNeighboursAreItsParentChildrenAndCorrespondents() {
        let layout = FlockLayout.make(tree: busy(), order: order)
        XCTAssertEqual(layout.neighbours(of: "r1"), ["r1", "agent:rvn", "r1a", "r1b", "r3", "agent:workers"])
        XCTAssertEqual(layout.neighbours(of: "agent:chats"), ["agent:chats"])
        XCTAssertEqual(layout.neighbours(of: "nowhere"), [])
    }

    func testArrowsNeedBothEndsAndMergeRepeats() throws {
        var tree = busy()
        tree.links = [
            FlockLink(from: "r1", to: "w1", count: 2, lastAt: "2026-12-11T13:00:00.000Z"),
            FlockLink(from: "r1", to: "w1", kind: FlockLink.peer, count: 3, lastAt: "2026-12-11T13:40:00.000Z"),
            FlockLink(from: "r1", to: "nowhere", count: 1, lastAt: ""),
            FlockLink(from: "agent:rvn", to: "r1", count: 1, lastAt: ""),
        ]
        let layout = FlockLayout.make(tree: tree, order: order)
        XCTAssertEqual(layout.arrows.map(\.id), ["agent:rvn>r1", "r1>w1"])
        XCTAssertEqual(layout.arrows[1].count, 5)
        XCTAssertEqual(layout.arrows[1].lastAt, "2026-12-11T13:40:00.000Z")
        XCTAssertEqual(layout.arrows[1].kind, FlockLink.peer)
        let rvn = try XCTUnwrap(layout.spot("agent:rvn"))
        let r1 = try XCTUnwrap(layout.spot("r1"))
        let middle = (rvn.center + r1.center) * 0.5
        XCTAssertGreaterThanOrEqual(layout.arrows[0].badge.distance(to: middle), 59)
    }

    func testLabelsGoWhereTheyHaveRoom() throws {
        let layout = FlockLayout.make(tree: busy(), order: order)
        let top = try XCTUnwrap(layout.spot("agent:rvn"))
        XCTAssertFalse(top.labelAbove)
        let lower = try XCTUnwrap(layout.spots.filter(\.node.isBird).max { $0.center.y < $1.center.y })
        XCTAssertTrue(lower.labelAbove)
        let leafUp = try XCTUnwrap(layout.spot("r1a"))
        XCTAssertLessThan(leafUp.center.y, 0)
        XCTAssertTrue(leafUp.labelAbove)
        let label = leafUp.label(FlockGeometry.standard)
        XCTAssertEqual(label.maxY, leafUp.center.y - leafUp.radius - FlockGeometry.standard.labelGap, accuracy: 0.001)
        XCTAssertEqual(label.midX, leafUp.center.x, accuracy: 0.001)
    }

    func testANewAgentLeavesEveryoneElseWhereTheyWere() throws {
        let before = FlockLayout.make(tree: busy(), order: order)
        var next = busy()
        next.nodes.removeAll { $0.id == "r2" }
        next.nodes.append(FlockNode(id: "r9", parent: "agent:rvn", agentId: "rvn", kind: .sub, title: "A new sub-agent", status: .running))
        next.nodes.append(FlockNode(id: "w1d", parent: "w1", agentId: "workers", kind: .helper, title: "A new helper", status: .running))
        next.nodes.append(FlockNode(id: "chats1", parent: "agent:chats", agentId: "chats", kind: .sub, title: "Chats wakes up", status: .running))
        let after = FlockLayout.make(tree: next, order: order, keeping: before)
        XCTAssertNil(after.spot("r2"))
        for spot in after.spots {
            if let old = before.spot(spot.id) { XCTAssertEqual(spot.center, old.center, spot.id) }
        }
        let geometry = FlockGeometry.standard
        for id in ["r9", "w1d", "chats1"] {
            let fresh = try XCTUnwrap(after.spot(id))
            let parent = try XCTUnwrap(after.spot(try XCTUnwrap(after.edges.first { $0.to == id }).from))
            XCTAssertLessThan(fresh.center.distance(to: parent.center), 3 * geometry.step, id)
            let box = fresh.circle.union(fresh.label(geometry))
            for other in after.spots where other.id != id {
                XCTAssertFalse(box.intersects(other.circle.union(other.label(geometry))), "\(id) lands on \(other.id)")
            }
        }
        let tidy = FlockLayout.make(tree: next, order: order)
        XCTAssertTrue(tidy.spots.contains { (spot: FlockSpot) in before.spot(spot.id).map { $0.center != spot.center } ?? false })
        let same = FlockLayout.make(tree: busy(), order: order, keeping: before)
        XCTAssertEqual(same.positions, before.positions)
    }

    func testCameraMapsTheBoardToTheScreenAndBack() {
        let size = FlockSize(width: 400, height: 300)
        let camera = FlockCamera(center: FlockPoint(x: 100, y: -50), zoom: 2)
        XCTAssertEqual(camera.screen(FlockPoint(x: 100, y: -50), in: size), FlockPoint(x: 200, y: 150))
        let p = FlockPoint(x: 37, y: 12)
        let back = camera.world(camera.screen(p, in: size), in: size)
        XCTAssertEqual(back.x, p.x, accuracy: 1e-9)
        XCTAssertEqual(back.y, p.y, accuracy: 1e-9)
        let moved = camera.panned(x: 40, y: -20).screen(p, in: size)
        XCTAssertEqual(moved.x - camera.screen(p, in: size).x, 40, accuracy: 1e-9)
        XCTAssertEqual(moved.y - camera.screen(p, in: size).y, -20, accuracy: 1e-9)
        let anchor = FlockPoint(x: 300, y: 100)
        let zoomed = camera.zoomed(by: 1.2, at: anchor, in: size)
        XCTAssertEqual(zoomed.zoom, 2.4, accuracy: 1e-9)
        XCTAssertEqual(zoomed.world(anchor, in: size).x, camera.world(anchor, in: size).x, accuracy: 1e-9)
        XCTAssertEqual(zoomed.world(anchor, in: size).y, camera.world(anchor, in: size).y, accuracy: 1e-9)
        XCTAssertEqual(camera.zoomed(by: 100, at: anchor, in: size).zoom, FlockCamera.zooms.upperBound)
        XCTAssertEqual(camera.zoomed(by: 0.0001, at: anchor, in: size).zoom, FlockCamera.zooms.lowerBound)
        XCTAssertEqual(camera.zoomed(by: .nan, at: anchor, in: size), camera)
        let view = camera.visible(in: size)
        XCTAssertEqual(view, FlockRect(x: 0, y: -125, width: 200, height: 150))
        let fit = FlockCamera.fit(FlockRect(x: -500, y: -300, width: 1000, height: 600), in: size, margin: 20)
        XCTAssertEqual(fit.zoom, 0.36, accuracy: 1e-9)
        XCTAssertEqual(fit.center, .zero)
        XCTAssertEqual(FlockCamera.fit(FlockRect(x: -500, y: -300, width: 1000, height: 600), in: size, margin: 20, zooms: 0.5...1).zoom, 0.5)
        XCTAssertEqual(FlockCamera.fit(FlockRect(x: 0, y: 0, width: 10, height: 10), in: size).zoom, 1)
        XCTAssertFalse(FlockCamera(zoom: 0.4).showsTitles)
        XCTAssertTrue(FlockCamera(zoom: 0.5).showsTitles)
        XCTAssertFalse(FlockCamera(zoom: 0.55).showsStates)
        XCTAssertTrue(FlockCamera(zoom: 0.6).showsStates)
        XCTAssertEqual(FlockCamera(zoom: 2).textScale, 2)
        XCTAssertEqual(FlockCamera(zoom: 1).textScale, 1)
        XCTAssertGreaterThan(FlockCamera(zoom: 0.5).textScale, 0.6)
        XCTAssertLessThan(FlockCamera(zoom: 0.5).textScale, 1)
        XCTAssertEqual(FlockCamera(zoom: 1.5).titleChars(19), 19)
        XCTAssertEqual(FlockCamera(zoom: 0.6).titleChars(19), 15)
        XCTAssertEqual(FlockCamera(zoom: 0.12).titleChars(19), 12)
        for zoom in stride(from: 0.45, through: 1, by: 0.05) {
            let camera = FlockCamera(zoom: zoom)
            let wide = Double(camera.titleChars(19)) * 0.58 * 13 * camera.textScale / zoom
            XCTAssertLessThanOrEqual(wide, FlockGeometry.standard.spacing + 4, "titles at \(zoom)")
        }
        XCTAssertFalse(FlockCamera(zoom: 1).showsDetails)
        XCTAssertTrue(FlockCamera(zoom: 1.5).showsDetails)
    }

    func testTitlesWrapIntoShortLines() {
        XCTAssertEqual(FlockText.wrap("Миграция отчётов на новый API", width: 19, lines: 2), ["Миграция отчётов на", "новый API"])
        XCTAssertEqual(FlockText.wrap("Hotfix 2.4.2: App Store review notes", width: 19, lines: 2), ["Hotfix 2.4.2: App", "Store review notes"])
        XCTAssertEqual(FlockText.wrap("Wait for CI on the migration branch now", width: 19, lines: 2), ["Wait for CI on the", "migration branch…"])
        XCTAssertEqual(FlockText.wrap("abcdefghijklmnopqrstuvwxyz", width: 10, lines: 2), ["abcdefghij", "klmnopqrs…"])
        XCTAssertEqual(FlockText.wrap("one two three", width: 7, lines: 1), ["one…"])
        XCTAssertEqual(FlockText.wrap("Review", width: 19, lines: 2), ["Review"])
        XCTAssertEqual(FlockText.wrap("", width: 19, lines: 2), [])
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
