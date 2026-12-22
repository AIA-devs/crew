import Foundation
import XCTest
@testable import CrewKit

final class ProfileAgendaSleepTests: XCTestCase {
    func v17() throws -> (agents: [AgentView], messages: [String: [Message]], sleep: SleepState?) {
        guard case .snapshot(let agents, let messages, _, let sleep, _, _, _, _, _) = try Fixture.frame("snapshot-v17.json") else {
            throw XCTSkip("snapshot-v17.json is not a snapshot")
        }
        return (agents, messages, sleep)
    }

    func agent(_ id: String, status: AgentStatus = .idle, pinnedAt: String? = nil, lastMessageAt: String? = nil) -> AgentView {
        AgentView(id: id, name: id.uppercased(), status: status, pinnedAt: pinnedAt, lastMessageAt: lastMessageAt)
    }

    func testDecodesEverySectionSeventeenField() throws {
        let snapshot = try v17()
        let kesha = try XCTUnwrap(snapshot.agents.first { $0.id == "claude-workers" })
        XCTAssertEqual(kesha.name, "Кеша")
        XCTAssertEqual(kesha.projectName, "Claude Workers")
        XCTAssertEqual(kesha.alias, "Кеша")
        XCTAssertTrue(kesha.hasAlias)
        XCTAssertEqual(kesha.persona, "Спокойный, говорит коротко и по делу.")
        XCTAssertEqual(kesha.activity, AgentActivity(kind: .web, at: "2026-12-02T09:37:12.000Z"))
        XCTAssertEqual(kesha.activity?.label, "Searching the web")
        XCTAssertNotNil(kesha.activity?.date)
        XCTAssertEqual(kesha.agenda.map(\.id), ["a3", "a5"])
        XCTAssertEqual(kesha.agenda[0], AgendaItem(id: "a3", text: "Новая выгрузка готова к выкатке", task: "export", createdAt: "2026-12-02T07:05:00.000Z", updatedAt: "2026-12-02T07:40:00.000Z"))
        XCTAssertNil(kesha.agenda[1].task)
        XCTAssertNotNil(kesha.agenda[1].createdDate)
        XCTAssertEqual(kesha.pinnedAt, "2026-12-02T08:10:00.000Z")
        XCTAssertTrue(kesha.isPinned)
        XCTAssertNotNil(kesha.pinnedDate)
        XCTAssertEqual(kesha.lastMessageAt, "2026-12-02T09:30:00.000Z")
        XCTAssertNotNil(kesha.lastMessageDate)
        XCTAssertNil(kesha.deliveredUpTo)
        XCTAssertNil(kesha.readUpTo)

        let rvn = try XCTUnwrap(snapshot.agents.first { $0.id == "rvn" })
        XCTAssertEqual(rvn.projectName, "RVN")
        XCTAssertNil(rvn.alias)
        XCTAssertFalse(rvn.hasAlias)
        XCTAssertNil(rvn.persona)
        XCTAssertNil(rvn.activity)
        XCTAssertEqual(rvn.agenda, [])
        XCTAssertEqual(rvn.deliveredUpTo, 15)
        XCTAssertEqual(rvn.readUpTo, 13)

        let quiet = try XCTUnwrap(snapshot.agents.first { $0.id == "yourproblemsuka" })
        XCTAssertNil(quiet.lastMessageAt)
        XCTAssertNil(quiet.deliveredUpTo)

        XCTAssertEqual(snapshot.sleep, SleepState(since: "2026-12-02T01:12:00.000Z", by: "rvn"))
        XCTAssertFalse(snapshot.sleep?.byAndrei ?? true)
        XCTAssertNotNil(snapshot.sleep?.sinceDate)
    }

    func testAgentFrameWithNewFields() throws {
        guard case .agent(let bit) = try Fixture.frame("agent-v17.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(bit.name, "Бит")
        XCTAssertEqual(bit.projectName, "HeartBit")
        XCTAssertEqual(bit.activity?.kind, .agents)
        XCTAssertEqual(bit.agenda.count, 1)
        XCTAssertEqual(bit.deliveredUpTo, 40)
        XCTAssertEqual(bit.readUpTo, 38)
        XCTAssertEqual(bit.subagents.count, 1)
    }

    func testAnOlderServerStillDecodes() throws {
        guard case .agent(let old) = try Fixture.frame("agent.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(old.projectName, old.name)
        XCTAssertNil(old.alias)
        XCTAssertNil(old.persona)
        XCTAssertNil(old.activity)
        XCTAssertEqual(old.agenda, [])
        XCTAssertNil(old.pinnedAt)
        XCTAssertFalse(old.isPinned)
        XCTAssertNil(old.lastMessageAt)
        XCTAssertNil(old.deliveredUpTo)
        XCTAssertNil(old.readUpTo)
        guard case .snapshot(_, _, _, let sleep, _, _, _, _, _) = try Fixture.frame("snapshot-full.json") else { return XCTFail("not a snapshot") }
        XCTAssertNil(sleep)
    }

    func testBrokenNewFieldsAreTolerated() throws {
        let text = #"{"t":"agent","agent":{"id":"a","name":"A","projectName":7,"alias":"","activity":{"kind":"dreaming"},"agenda":[{"id":"a1","text":"ok"},{"text":"no id"},5],"pinnedAt":false,"deliveredUpTo":"x","readUpTo":3}}"#
        guard case .agent(let agent) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not an agent") }
        XCTAssertEqual(agent.projectName, "A")
        XCTAssertEqual(agent.alias, "")
        XCTAssertFalse(agent.hasAlias)
        XCTAssertEqual(agent.activity?.kind.rawValue, "dreaming")
        XCTAssertEqual(agent.activity?.label, "Thinking")
        XCTAssertEqual(agent.activity?.at, "")
        XCTAssertEqual(agent.agenda.map(\.id), ["a1"])
        XCTAssertEqual(agent.agenda.first?.updatedAt, "")
        XCTAssertNil(agent.pinnedAt)
        XCTAssertNil(agent.deliveredUpTo)
        XCTAssertEqual(agent.readUpTo, 3)
    }

    func testSleepFrames() throws {
        XCTAssertEqual(try Fixture.frame("sleep-on.json"), .sleep(SleepState(since: "2026-12-02T01:12:00.000Z", by: nil)))
        XCTAssertEqual(try Fixture.frame("sleep-off.json"), .sleep(nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"sleep"}"#), .sleep(nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"sleep","sleep":{"by":"rvn"}}"#), .sleep(nil))
        XCTAssertEqual(ServerFrame.sleep(nil).type, "sleep")

        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertTrue(state.isAsleep)
        XCTAssertEqual(state.sleep?.by, "rvn")
        state.apply(try Fixture.frame("sleep-off.json"))
        XCTAssertFalse(state.isAsleep)
        state.apply(try Fixture.frame("sleep-on.json"))
        XCTAssertEqual(state.sleep?.byAndrei, true)
        state.apply(try Fixture.frame("snapshot-full.json"))
        XCTAssertNil(state.sleep)
    }

    func testSleepSurvivesTheOfflineCache() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        let data = try SnapshotStore.encode(CachedCrew(state: state, savedAt: Date(timeIntervalSince1970: 1_800_000_000)))
        let restored = try SnapshotStore.decode(data).restored()
        XCTAssertEqual(restored.sleep, state.sleep)
        XCTAssertEqual(restored.agents, state.agents)
        XCTAssertEqual(restored.agent("rvn")?.readUpTo, 13)
        XCTAssertEqual(restored.agent("claude-workers")?.agenda.count, 2)
    }

    func testClientFrames() {
        let profile = jsonObject(ClientFrame.agentProfile(agentId: "rvn", alias: "Кеша", persona: "Спокойный").encoded())
        XCTAssertEqual(profile["t"] as? String, "agent.profile")
        XCTAssertEqual(profile["agentId"] as? String, "rvn")
        XCTAssertEqual(profile["alias"] as? String, "Кеша")
        XCTAssertEqual(profile["persona"] as? String, "Спокойный")
        XCTAssertEqual(ClientFrame.agentProfile(agentId: "rvn", alias: nil, persona: nil).encoded(), #"{"agentId":"rvn","alias":null,"persona":null,"t":"agent.profile"}"#)
        XCTAssertEqual(ClientFrame.agendaDone(agentId: "rvn", itemId: "a12").encoded(), #"{"agentId":"rvn","itemId":"a12","t":"agenda.done"}"#)
        XCTAssertEqual(ClientFrame.agentPin(agentId: "rvn", pinned: true).encoded(), #"{"agentId":"rvn","pinned":true,"t":"agent.pin"}"#)
        XCTAssertEqual(ClientFrame.agentPin(agentId: "rvn", pinned: false).encoded(), #"{"agentId":"rvn","pinned":false,"t":"agent.pin"}"#)
        XCTAssertEqual(ClientFrame.sleepSet(on: true).encoded(), #"{"on":true,"t":"sleep.set"}"#)
        XCTAssertEqual(ClientFrame.sleepSet(on: false).encoded(), #"{"on":false,"t":"sleep.set"}"#)
        XCTAssertNil(ClientFrame.sleepSet(on: true).clientId)
        XCTAssertNil(ClientFrame.agentPin(agentId: "rvn", pinned: true).clientId)
    }

    func testTodoFrames() {
        XCTAssertEqual(ClientFrame.todoAdd(title: "Call the bank / \"today\"").encoded(), #"{"t":"todo.add","title":"Call the bank / \"today\""}"#)
        XCTAssertEqual(ClientFrame.todoSet(id: "t12", done: true, title: nil).encoded(), #"{"done":true,"id":"t12","t":"todo.set"}"#)
        XCTAssertEqual(ClientFrame.todoSet(id: "t12", done: false, title: nil).encoded(), #"{"done":false,"id":"t12","t":"todo.set"}"#)
        XCTAssertEqual(ClientFrame.todoSet(id: "t12", done: nil, title: "Renew the domain").encoded(), #"{"id":"t12","t":"todo.set","title":"Renew the domain"}"#)
        XCTAssertEqual(ClientFrame.todoSet(id: "t12", done: true, title: "Renew").encoded(), #"{"done":true,"id":"t12","t":"todo.set","title":"Renew"}"#)
        XCTAssertEqual(ClientFrame.todoRemove(id: "t12").encoded(), #"{"id":"t12","t":"todo.remove"}"#)
        XCTAssertNil(ClientFrame.todoAdd(title: "x").clientId)
        XCTAssertNil(ClientFrame.todoSet(id: "t1", done: true, title: nil).clientId)
        XCTAssertNil(ClientFrame.todoRemove(id: "t1").clientId)
    }

    func testTodoTitlesAreFoldedAndLimited() {
        XCTAssertEqual(TodoText.clean("  Call\tthe \n bank  "), "Call the bank")
        XCTAssertEqual(TodoText.clean(" \n "), "")
        XCTAssertTrue(TodoText.fits(String(repeating: "a", count: 200)))
        XCTAssertTrue(TodoText.fits("  " + String(repeating: "a", count: 200) + "  "))
        XCTAssertFalse(TodoText.fits(String(repeating: "a", count: 201)))
        XCTAssertFalse(TodoText.fits("   "))
        XCTAssertFalse(TodoText.fits(String(repeating: "😀", count: 101)))
        XCTAssertEqual(TodoText.limited(String(repeating: "a", count: 250)), String(repeating: "a", count: 200))
        XCTAssertEqual(TodoText.limited("a" + String(repeating: "😀", count: 100)), "a" + String(repeating: "😀", count: 99))
        XCTAssertEqual(TodoText.limited("short"), "short")
    }

    func testConnectionSendsTheTodoFrames() async throws {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let snapshot = try Fixture.text("snapshot-v17.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.addTodo(title: "Written offline")
        XCTAssertTrue(offline)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let refused = await [
            connection.addTodo(title: "  \n "),
            connection.addTodo(title: String(repeating: "a", count: 201)),
            connection.setTodo(id: "t1"),
            connection.setTodo(id: "t1", title: "   "),
        ]
        XCTAssertEqual(refused, [false, false, false, false])
        let sent = await [
            connection.addTodo(title: "  Call   the bank \n"),
            connection.setTodo(id: "t1", done: true),
            connection.setTodo(id: "t2", title: " Renew  the domain "),
            connection.removeTodo(id: "t3"),
        ]
        XCTAssertEqual(sent, [true, true, true, true])
        let transport = try XCTUnwrap(pool.transports.first)
        let written = await eventually { transport.sentTypes.contains("todo.remove") }
        XCTAssertTrue(written)
        let ids = await connection.outbox.items.map(\.clientId)
        XCTAssertEqual(ids.count, 2)
        let todoTexts = transport.sentTexts.filter { $0.contains("\"todo.") }
        XCTAssertEqual(todoTexts, [
            #"{"clientId":"\#(ids[0])","t":"todo.add","title":"Written offline"}"#,
            #"{"clientId":"\#(ids[1])","t":"todo.add","title":"Call the bank"}"#,
            #"{"done":true,"id":"t1","t":"todo.set"}"#,
            #"{"id":"t2","t":"todo.set","title":"Renew the domain"}"#,
            #"{"id":"t3","t":"todo.remove"}"#,
        ])
        transport.deliver(text: #"{"t":"todos","items":[{"id":"t1","title":"Call the bank","done":true}]}"#)
        let applied = await eventually { await connection.state.todos.map(\.id) == ["t1"] }
        XCTAssertTrue(applied)
        await connection.stop()
    }

    func testProfileText() {
        XCTAssertNil(AgentProfileText.clean("   \n"))
        XCTAssertNil(AgentProfileText.clean(nil))
        XCTAssertEqual(AgentProfileText.clean("  Спокойный.\nКороткий.  "), "Спокойный.\nКороткий.")
        XCTAssertEqual(AgentProfileText.cleanAlias("  Кеша   Бот \t"), "Кеша Бот")
        XCTAssertTrue(AgentProfileText.fits(alias: String(repeating: "a", count: 32), persona: String(repeating: "p", count: 1500)))
        XCTAssertFalse(AgentProfileText.fits(alias: String(repeating: "a", count: 33), persona: nil))
        XCTAssertFalse(AgentProfileText.fits(alias: nil, persona: String(repeating: "p", count: 1501)))
        XCTAssertTrue(AgentProfileText.fits(alias: "  " + String(repeating: "a", count: 32) + "  ", persona: nil))
    }

    func testConnectionSendsTheNewFrames() async throws {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let snapshot = try Fixture.text("snapshot-v17.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.setSleep(true)
        XCTAssertFalse(offline)
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        let asleep = await connection.state.isAsleep
        XCTAssertTrue(asleep)
        let sent = await [
            connection.setProfile(agentId: "rvn", alias: "  Ворон  Кар ", persona: "   "),
            connection.removeAgendaItem(agentId: "claude-workers", itemId: "a3"),
            connection.setPinned(agentId: "recapp", pinned: true),
            connection.setSleep(false),
        ]
        XCTAssertEqual(sent, [true, true, true, true])
        let transport = try XCTUnwrap(pool.transports.first)
        let written = await eventually { transport.sentTypes.contains("sleep.set") }
        XCTAssertTrue(written)
        let texts = transport.sentTexts
        XCTAssertTrue(texts.contains(#"{"agentId":"rvn","alias":"Ворон Кар","persona":null,"t":"agent.profile"}"#))
        XCTAssertTrue(texts.contains(#"{"agentId":"claude-workers","itemId":"a3","t":"agenda.done"}"#))
        XCTAssertTrue(texts.contains(#"{"agentId":"recapp","pinned":true,"t":"agent.pin"}"#))
        XCTAssertTrue(texts.contains(#"{"on":false,"t":"sleep.set"}"#))
        transport.deliver(text: try Fixture.text("sleep-off.json"))
        let awake = await eventually { await connection.state.isAsleep == false }
        XCTAssertTrue(awake)
        await connection.stop()
    }
}

final class AgentOrderTests: XCTestCase {
    func agent(_ id: String, pinnedAt: String? = nil, lastMessageAt: String? = nil) -> AgentView {
        AgentView(id: id, name: id.uppercased(), pinnedAt: pinnedAt, lastMessageAt: lastMessageAt)
    }

    func testSnapshotFixtureIsAlreadyInListOrder() throws {
        guard case .snapshot(let agents, _, _, _, _, _, _, _, _) = try Fixture.frame("snapshot-v17.json") else { return XCTFail("not a snapshot") }
        let expected = ["claude-workers", "rvn", "recapp", "heartbit", "yourproblemsuka"]
        XCTAssertEqual(agents.map(\.id), expected)
        XCTAssertEqual(AgentOrder.sorted(agents.reversed()).map(\.id), expected)
        XCTAssertEqual(AgentOrder.sorted([agents[3], agents[1], agents[4], agents[0], agents[2]]).map(\.id), expected)
    }

    func testPinnedFirstNewestPinFirst() {
        let list = [
            agent("a", lastMessageAt: "2026-12-02T10:00:00.000Z"),
            agent("b", pinnedAt: "2026-12-01T09:00:00.000Z"),
            agent("c", pinnedAt: "2026-12-02T09:00:00.000Z", lastMessageAt: "2026-11-01T00:00:00.000Z"),
        ]
        XCTAssertEqual(AgentOrder.sorted(list).map(\.id), ["c", "b", "a"])
    }

    func testOthersByLastMessageNewestFirstAndNoneLast() {
        let list = [
            agent("none"),
            agent("old", lastMessageAt: "2026-11-30T10:00:00.000Z"),
            agent("new", lastMessageAt: "2026-12-02T10:00:00.000Z"),
            agent("none2"),
        ]
        XCTAssertEqual(AgentOrder.sorted(list).map(\.id), ["new", "old", "none", "none2"])
    }

    func testTiesKeepTheGivenOrder() {
        let same = "2026-12-02T10:00:00.000Z"
        let list = [agent("x", lastMessageAt: same), agent("y", lastMessageAt: same), agent("z", lastMessageAt: same), agent("p1", pinnedAt: same), agent("p2", pinnedAt: same)]
        XCTAssertEqual(AgentOrder.sorted(list).map(\.id), ["p1", "p2", "x", "y", "z"])
        let many = (0..<50).map { agent("n\($0)") }
        XCTAssertEqual(AgentOrder.sorted(many).map(\.id), many.map(\.id))
        XCTAssertNil(AgentOrder.precedes(list[0], list[1]))
        XCTAssertNil(AgentOrder.precedes(list[3], list[4]))
    }

    func testAnAgentFrameResortsTheList() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertEqual(state.agents.map(\.id), ["claude-workers", "rvn", "recapp", "heartbit", "yourproblemsuka"])
        state.apply(try Fixture.frame("agent-v17.json"))
        XCTAssertEqual(state.agents.map(\.id), ["heartbit", "claude-workers", "rvn", "recapp", "yourproblemsuka"])
        var rvn = try XCTUnwrap(state.agent("rvn"))
        rvn.pinnedAt = nil
        state.apply(.agent(rvn))
        XCTAssertEqual(state.agents.map(\.id), ["heartbit", "claude-workers", "recapp", "rvn", "yourproblemsuka"])
        var quiet = try XCTUnwrap(state.agent("yourproblemsuka"))
        quiet.lastMessageAt = "2026-12-02T11:00:00.000Z"
        state.apply(.agent(quiet))
        XCTAssertEqual(state.agents.map(\.id), ["heartbit", "claude-workers", "yourproblemsuka", "recapp", "rvn"])
        XCTAssertEqual(state.agentRows().map(\.id), state.agents.map(\.id))
    }

    func testSnapshotIsSortedEvenWhenTheServerDidNot() {
        var state = CrewState()
        state.apply(.snapshot(agents: [agent("a"), agent("b", lastMessageAt: "2026-12-02T10:00:00.000Z"), agent("c", pinnedAt: "2026-12-01T10:00:00.000Z")], messages: [:]))
        XCTAssertEqual(state.agents.map(\.id), ["c", "b", "a"])
    }

    func testRowsCarryPinStatusAndAgenda() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        let rows = state.agentRows()
        let kesha = try XCTUnwrap(rows.first { $0.id == "claude-workers" })
        XCTAssertEqual(kesha.name, "Кеша")
        XCTAssertTrue(kesha.pinned)
        XCTAssertEqual(kesha.agendaCount, 2)
        XCTAssertEqual(kesha.status, AgentStatusLine(tone: .work, text: "Searching the web", activity: .web))
        let heartbit = try XCTUnwrap(rows.first { $0.id == "heartbit" })
        XCTAssertFalse(heartbit.pinned)
        XCTAssertEqual(heartbit.status.text, "Idle")
    }
}

final class StatusLineTests: XCTestCase {
    func testActivityLabels() {
        XCTAssertEqual(ActivityKind.thinking.label, "Thinking")
        XCTAssertEqual(ActivityKind.agents.label, "Messaging sub-agents")
        XCTAssertEqual(ActivityKind.web.label, "Searching the web")
        XCTAssertEqual(ActivityKind.memory.label, "Checking notes")
        XCTAssertEqual(ActivityKind.tools.label, "Running a command")
        XCTAssertEqual(ActivityKind(rawValue: "later").label, "Thinking")
        XCTAssertEqual(AgentActivity(kind: .memory, at: "").label, "Checking notes")
    }

    func testEachActivityKindHasTheWebTone() {
        XCTAssertEqual(ActivityKind.thinking.tone, .accent)
        XCTAssertEqual(ActivityKind.agents.tone, .green)
        XCTAssertEqual(ActivityKind.web.tone, .blue)
        XCTAssertEqual(ActivityKind.memory.tone, .pink)
        XCTAssertEqual(ActivityKind.tools.tone, .grey)
        XCTAssertEqual(ActivityKind(rawValue: "later").tone, .accent)
        XCTAssertEqual(AgentActivity(kind: .memory, at: "").tone, .pink)

        let busy = AgentView(id: "rvn", name: "RVN", status: .working, activity: AgentActivity(kind: .web, at: ""))
        XCTAssertEqual(AgentStatusLine.of(busy).activityTone, .blue)
        XCTAssertNil(AgentStatusLine.of(AgentView(id: "rvn", name: "RVN", status: .working)).activityTone)
        let call = CallView(id: "c1", agentId: "rvn", direction: .outgoing, status: .active, startedAt: "")
        XCTAssertNil(AgentStatusLine.of(busy, call: call).activityTone)
    }

    func testListRowsCarryTheActivityTone() throws {
        var state = CrewState()
        state.agents = [
            AgentView(id: "tools", name: "Tools", status: .working, activity: AgentActivity(kind: .tools, at: ""), pinnedAt: "2026-12-02T09:00:00.000Z"),
            AgentView(id: "agents", name: "Agents", status: .working, activity: AgentActivity(kind: .agents, at: "")),
            AgentView(id: "bare", name: "Bare", status: .working),
        ]
        let page = state.chatList()
        let pinned = try XCTUnwrap(page.rows.first)
        XCTAssertEqual(pinned.id, "tools")
        XCTAssertEqual(pinned.row.status.text, "Running a command")
        XCTAssertEqual(pinned.row.status.activityTone, .grey)
        XCTAssertEqual(page.rows.first { $0.id == "agents" }?.row.status.activityTone, .green)
        XCTAssertNil(page.rows.first { $0.id == "bare" }?.row.status.activityTone)
    }

    func testStatusLines() {
        let waiting = AgentView(id: "rvn", name: "RVN", status: .waitingForYou, openQuestions: 2, attention: 2)
        XCTAssertEqual(AgentStatusLine.of(waiting), AgentStatusLine(tone: .wait, text: "Needs you · 2 questions"))
        let one = AgentView(id: "rvn", name: "RVN", status: .waitingForYou, openQuestions: 1, attention: 1)
        XCTAssertEqual(AgentStatusLine.of(one).text, "Needs you · 1 question")
        let blocked = AgentView(id: "rvn", name: "RVN", status: .waitingForYou, attention: 1)
        XCTAssertEqual(AgentStatusLine.of(blocked), AgentStatusLine(tone: .wait, text: "Needs you"))

        let busy = AgentView(id: "rvn", name: "RVN", status: .working, activity: AgentActivity(kind: .tools, at: "2026-12-02T09:00:00.000Z"))
        let line = AgentStatusLine.of(busy)
        XCTAssertEqual(line, AgentStatusLine(tone: .work, text: "Running a command", activity: .tools))
        XCTAssertTrue(line.isActivity)

        let subsOnly = AgentView(id: "rvn", name: "RVN", status: .working, subagents: [SubView(id: "s", title: "t", state: .active), SubView(id: "d", title: "t", state: .done)])
        XCTAssertEqual(AgentStatusLine.of(subsOnly), AgentStatusLine(tone: .work, text: "Working · 1 sub-agent"))
        XCTAssertFalse(AgentStatusLine.of(subsOnly).isActivity)
        XCTAssertEqual(AgentStatusLine.of(AgentView(id: "rvn", name: "RVN", status: .working)).text, "Working")

        XCTAssertEqual(AgentStatusLine.of(AgentView(id: "a", name: "A", status: .refreshing)), AgentStatusLine(tone: .refresh, text: "Refreshing memory"))
        XCTAssertEqual(AgentStatusLine.of(AgentView(id: "a", name: "A", status: .error)), AgentStatusLine(tone: .error, text: "Error"))
        XCTAssertEqual(AgentStatusLine.of(AgentView(id: "a", name: "A")), AgentStatusLine(tone: .quiet, text: "Idle"))
        XCTAssertEqual(AgentStatusLine.of(AgentView(id: "a", name: "A", status: AgentStatus(rawValue: "future"))).text, "Idle")
    }

    func testCallsWinOverStatus() {
        let agent = AgentView(id: "rvn", name: "RVN", status: .waitingForYou, openQuestions: 1, attention: 1)
        let active = CallView(id: "c1", agentId: "rvn", direction: .outgoing, status: .active, startedAt: "")
        XCTAssertEqual(AgentStatusLine.of(agent, call: active), AgentStatusLine(tone: .work, text: "In a call"))
        let agentRings = CallView(id: "c2", agentId: "rvn", direction: .outgoing, status: .ringing, startedAt: "")
        XCTAssertEqual(AgentStatusLine.of(agent, call: agentRings).text, "Calling you")
        let andreiRings = CallView(id: "c3", agentId: "rvn", direction: .incoming, status: .ringing, startedAt: "")
        XCTAssertEqual(AgentStatusLine.of(agent, call: andreiRings).text, "Ringing…")
        let other = CallView(id: "c4", agentId: "heartbit", direction: .outgoing, status: .active, startedAt: "")
        XCTAssertEqual(AgentStatusLine.of(agent, call: other).tone, .wait)
        let ended = CallView(id: "c5", agentId: "rvn", direction: .outgoing, status: .ended, startedAt: "")
        XCTAssertEqual(AgentStatusLine.of(agent, call: ended).tone, .wait)
    }

    func testStatusLineFromState() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertEqual(state.statusLine(agentId: "rvn"), AgentStatusLine(tone: .wait, text: "Needs you · 2 questions"))
        XCTAssertEqual(state.statusLine(agentId: "recapp")?.activity, .tools)
        XCTAssertNil(state.statusLine(agentId: "nobody"))
    }
}
