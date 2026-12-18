import Foundation
import XCTest
@testable import CrewKit

final class InboxTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func items() throws -> [InboxItem] {
        guard case .inbox(let items) = try Fixture.frame("inbox.json") else { throw XCTSkip("inbox.json is not an inbox frame") }
        return items
    }

    func state() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v17.json"))
        state.apply(try Fixture.frame("inbox.json"))
        return state
    }

    func testDecodesTheInboxFrame() throws {
        let items = try items()
        XCTAssertEqual(items.map(\.id), ["q17", "s20", "pturn-item:approval:thread-sub-2:7", "q4", "c30", "a3", "a5"])
        XCTAssertEqual(items.map(\.kind), [.question, .secret, .prompt, .question, .missedCall, .agenda, .agenda])
        XCTAssertEqual(items.map(\.agentId), ["rvn", "rvn", "claude-workers", "heartbit", "recapp", "claude-workers", "claude-workers"])
        XCTAssertEqual(items.map(\.urgent), [true, false, false, false, false, false, false])
        guard items.count == 7 else { return XCTFail("expected 7 items, got \(items.count)") }
        XCTAssertEqual(items[0].at, "2026-12-02T09:31:00.000Z")
        XCTAssertNotNil(items[0].date)

        let question = try XCTUnwrap(items[0].message?.question)
        XCTAssertEqual(items[0].message?.id, 17)
        XCTAssertEqual(question.questionId, "q8")
        XCTAssertTrue(question.urgent)
        XCTAssertTrue(question.isOpen)

        let secret = try XCTUnwrap(items[1].message?.secret)
        XCTAssertEqual(secret.label, "GitHub token")
        XCTAssertTrue(secret.isPending)

        XCTAssertEqual(items[2].prompt, InboxPrompt(text: "Sub-agent “vw-311 · Fix the login form” is waiting in T3: a command to approve: npm publish", kind: "command", link: "https://app.t3.codes/threads/fake-env/thread-sub-2"))
        XCTAssertNil(items[2].message)

        let call = try XCTUnwrap(items[4].message?.call)
        XCTAssertEqual(call.status, .missed)
        XCTAssertEqual(call.reason, "Сборка упала на шаге тестов")

        XCTAssertEqual(items[5].agenda, AgendaItem(id: "a3", text: "Новая выгрузка готова к выкатке", task: "export", createdAt: "2026-12-02T07:05:00.000Z", updatedAt: "2026-12-02T07:40:00.000Z"))
        XCTAssertNil(items[6].agenda?.task)
        XCTAssertTrue(items.allSatisfy(\.isShowable))
        XCTAssertEqual(ServerFrame.inbox([]).type, "inbox")
    }

    func testTheSnapshotCarriesTheInboxAndAnOlderOneDoesNot() throws {
        guard case .snapshot(_, _, _, _, let inbox, _, _, _, _) = try Fixture.frame("snapshot-v19.json") else { return XCTFail("not a snapshot") }
        XCTAssertEqual(inbox?.map(\.id), ["q17", "s20", "pturn-item:approval:thread-sub-2:7"])
        guard case .snapshot(_, _, _, _, let old, _, _, _, _) = try Fixture.frame("snapshot-v17.json") else { return XCTFail("not a snapshot") }
        XCTAssertNil(old)

        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v19.json"))
        XCTAssertEqual(state.inbox.count, 3)
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertEqual(state.inbox, [])
    }

    func testBrokenAndNewerItemsAreTolerated() throws {
        let text = #"""
        {"t":"inbox","items":[
          {"agentId":"rvn","kind":"question"},
          {"id":"x1","kind":"review","agentId":"rvn","at":"2026-12-02T09:00:00.000Z","extra":{"a":1}},
          {"id":"q9","kind":"question","message":{"id":9,"agentId":"heartbit","role":"agent","kind":"question","body":{"questionId":"q9","question":"Ок?","status":"open"},"createdAt":"2026-12-02T08:00:00.000Z"}},
          {"id":"q10","agentId":"rvn","kind":"question","message":"broken"},
          {"id":"a9","agentId":"rvn","kind":"agenda","urgent":"yes","agenda":{"id":"a9","text":"Обсудить"}},
          {"id":"p2","agentId":"rvn","kind":"prompt","prompt":{"text":"RVN is waiting in T3: a question","link":7}},
          {"id":"c2","kind":"missed-call"},
          7
        ]}
        """#
        guard case .inbox(let items) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not an inbox frame") }
        XCTAssertEqual(items.map(\.id), ["x1", "q9", "q10", "a9", "p2"])
        guard items.count == 5 else { return XCTFail("expected 5 items, got \(items.count)") }
        XCTAssertEqual(items[0].kind.rawValue, "review")
        XCTAssertFalse(items[0].isShowable)
        XCTAssertEqual(items[1].agentId, "heartbit")
        XCTAssertEqual(items[1].at, "2026-12-02T08:00:00.000Z")
        XCTAssertTrue(items[1].isShowable)
        XCTAssertNil(items[2].message)
        XCTAssertFalse(items[2].isShowable)
        XCTAssertFalse(items[3].urgent)
        XCTAssertEqual(items[3].agenda?.text, "Обсудить")
        XCTAssertEqual(items[4].prompt, InboxPrompt(text: "RVN is waiting in T3: a question", kind: "", link: ""))

        XCTAssertEqual(ServerFrame.decode(#"{"t":"inbox"}"#), .unknown(type: "inbox"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"inbox","items":{}}"#), .unknown(type: "inbox"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"inbox","items":[]}"#), .inbox([]))
    }

    func testTheStateKeepsTheNewestList() throws {
        var state = try state()
        XCTAssertEqual(state.inbox.count, 7)
        state.apply(.inbox([InboxItem(id: "a5", agentId: "claude-workers", kind: .agenda, agenda: AgendaItem(id: "a5", text: "x"))]))
        XCTAssertEqual(state.inbox.map(\.id), ["a5"])
        state.apply(ServerFrame.decode(#"{"t":"inbox"}"#) ?? .ping)
        XCTAssertEqual(state.inbox.map(\.id), ["a5"])
        state.apply(.inbox([]))
        XCTAssertEqual(state.inbox, [])
    }

    func testThePageHasThreeSectionsInTheServersOrder() throws {
        let state = try state()
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T09:35:00.000Z"))
        let page = state.inboxPage(now: now, calendar: utc)
        XCTAssertEqual(page.sections.map(\.kind), [.needsAnswer, .missedCalls, .toDiscuss])
        XCTAssertEqual(page.sections.map(\.title), ["Needs an answer", "Missed calls", "To discuss"])
        guard page.sections.map(\.entries.count) == [4, 1, 2] else { return XCTFail("unexpected sections \(page.sections.map(\.title)) \(page.sections.map(\.entries.count))") }
        XCTAssertEqual(page.sections[0].entries.map(\.id), ["q17", "s20", "pturn-item:approval:thread-sub-2:7", "q4"])
        XCTAssertEqual(page.sections[1].entries.map(\.id), ["c30"])
        XCTAssertEqual(page.sections[2].entries.map(\.id), ["a3", "a5"])
        XCTAssertEqual(page.sections.map(\.detail), ["4", "1", "2"])
        XCTAssertEqual(page.count, 7)
        XCTAssertFalse(page.isEmpty)
        XCTAssertEqual(page.summary, "2 questions · 1 secret · 1 prompt in T3 · 1 missed call · 2 to discuss")
        XCTAssertEqual(page.tone, .attention)
        XCTAssertEqual(page.agendaIds, ["a3", "a5"])

        let first = page.sections[0].entries[0]
        XCTAssertEqual(first.agentName, "RVN")
        XCTAssertEqual(first.age, "4 min ago")
        XCTAssertEqual(first.question?.questionId, "q8")
        XCTAssertEqual(page.sections[0].entries[1].secret?.label, "GitHub token")
        let prompt = page.sections[0].entries[2]
        XCTAssertEqual(prompt.agentName, "Кеша")
        XCTAssertEqual(prompt.promptLink, URL(string: "https://app.t3.codes/threads/fake-env/thread-sub-2"))
        XCTAssertTrue(prompt.promptText.hasPrefix("Sub-agent “vw-311"))
        XCTAssertEqual(page.sections[0].entries[3].age, "15 h ago")
        let missed = page.sections[1].entries[0]
        XCTAssertEqual(missed.agentName, "RECAPP")
        XCTAssertEqual(missed.callLine, "08:40 · Сборка упала на шаге тестов")
        XCTAssertEqual(page.sections[2].entries[1].agenda?.text, "Показать направление дизайна для iPhone")
        XCTAssertEqual(page.sections[2].entries[1].age, "1 h ago")
    }

    func testOnlyTheShownSectionsAreThereAndTheToneIsQuietForTheListToDiscuss() throws {
        var state = try state()
        state.apply(.inbox(try items().filter { $0.kind == .agenda }))
        let page = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(page.sections.map(\.kind), [.toDiscuss])
        XCTAssertEqual(page.summary, "2 to discuss")
        XCTAssertEqual(page.tone, .muted)

        state.apply(.inbox(try items().filter { $0.kind == .missedCall }))
        let missed = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(missed.sections.map(\.kind), [.missedCalls])
        XCTAssertEqual(missed.summary, "1 missed call")
        XCTAssertEqual(missed.tone, .attention)

        state.apply(.inbox([InboxItem(id: "x1", agentId: "rvn", kind: InboxKind(rawValue: "review"))]))
        let unknown = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertTrue(unknown.isEmpty)
        XCTAssertEqual(unknown.count, 0)
        XCTAssertEqual(unknown.sections, [])
        XCTAssertEqual(unknown.summary, "Nothing waits for you")
        XCTAssertEqual(unknown.tone, .muted)

        state.apply(.inbox([]))
        XCTAssertEqual(state.inboxPage(now: Date(), calendar: utc).summary, InboxText.empty)
    }

    func testSummaryWords() {
        func item(_ kind: InboxKind, _ n: Int) -> InboxItem {
            switch kind {
            case .agenda: return InboxItem(id: "a\(n)", agentId: "rvn", kind: kind, agenda: AgendaItem(id: "a\(n)", text: "t"))
            case .prompt: return InboxItem(id: "p\(n)", agentId: "rvn", kind: kind, prompt: InboxPrompt(text: "t"))
            default: return InboxItem(id: "c\(n)", agentId: "rvn", kind: kind)
            }
        }
        XCTAssertEqual(InboxText.summary([item(.prompt, 1)]), "1 prompt in T3")
        XCTAssertEqual(InboxText.summary([item(.prompt, 1), item(.prompt, 2), item(.missedCall, 1), item(.missedCall, 2), item(.agenda, 1)]), "2 prompts in T3 · 2 missed calls · 1 to discuss")
        XCTAssertEqual(InboxText.summary([]), "Nothing waits for you")
    }

    func testTheRowAndThePageAreCalledTasks() {
        XCTAssertEqual(InboxText.title, "Tasks")
        XCTAssertEqual(InboxText.empty, "Nothing waits for you")
        XCTAssertEqual(TodoText.sectionTitle, "To-do")
        XCTAssertEqual(TodoText.placeholder, "New task")
    }

    func testTheSummaryEndsWithTheOpenTodos() {
        let question = InboxItem(id: "q1", agentId: "rvn", kind: .question, message: Message(id: 1, agentId: "rvn", role: .agent, kind: .question, body: ["questionId": "q1", "question": "Ок?", "status": "open"], createdAt: ""))
        let missed = InboxItem(id: "c1", agentId: "rvn", kind: .missedCall)
        XCTAssertEqual(InboxText.summary([question, missed], todos: 3), "1 question · 1 missed call · 3 to do")
        XCTAssertEqual(InboxText.summary([question], todos: 1), "1 question · 1 to do")
        XCTAssertEqual(InboxText.summary([], todos: 1), "1 to do")
        XCTAssertEqual(InboxText.summary([], todos: 0), "Nothing waits for you")
        XCTAssertEqual(InboxText.summary([InboxItem(id: "x1", agentId: "rvn", kind: InboxKind(rawValue: "review"))], todos: 2), "2 to do")
    }

    func todos() -> [TodoItem] {
        [
            TodoItem(id: "t2", title: "Call the bank", createdAt: "2026-12-18T09:00:00.000Z"),
            TodoItem(id: "t5", title: "Buy a charger", createdAt: "2026-12-18T09:30:00.000Z"),
            TodoItem(id: "t9", title: "Book the flight", createdAt: "2026-12-18T10:00:00.000Z"),
            TodoItem(id: "t4", title: "Renew the domain", done: true, createdAt: "2026-12-17T09:00:00.000Z", doneAt: "2026-12-18T08:00:00.000Z"),
            TodoItem(id: "t1", title: "Pay rent", done: true, createdAt: "2026-12-16T09:00:00.000Z", doneAt: "2026-12-17T08:00:00.000Z"),
        ]
    }

    func testOpenTodosCountButNeverMakeTheRowAmber() throws {
        var state = try state()
        let attention = state.totalAttention
        let badge = DeskBadge.count(state)
        state.apply(.todos(todos()))
        XCTAssertEqual(state.totalAttention, attention)
        XCTAssertEqual(DeskBadge.count(state), badge)
        let page = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(page.count, 7 + 3)
        XCTAssertEqual(page.summary, "2 questions · 1 secret · 1 prompt in T3 · 1 missed call · 2 to discuss · 3 to do")
        XCTAssertEqual(page.tone, .attention)
        XCTAssertEqual(page.sections.map(\.kind), [.needsAnswer, .missedCalls, .toDiscuss])

        state.apply(.inbox(try items().filter { $0.kind == .agenda }))
        let quiet = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(quiet.count, 2 + 3)
        XCTAssertEqual(quiet.summary, "2 to discuss · 3 to do")
        XCTAssertEqual(quiet.tone, .muted)

        state.apply(.inbox([]))
        let only = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(only.count, 3)
        XCTAssertFalse(only.isEmpty)
        XCTAssertEqual(only.summary, "3 to do")
        XCTAssertEqual(only.tone, .muted)
        XCTAssertEqual(only.sections, [])

        state.apply(.todos(todos().filter(\.done)))
        let finished = state.inboxPage(now: Date(), calendar: utc)
        XCTAssertEqual(finished.count, 0)
        XCTAssertTrue(finished.isEmpty)
        XCTAssertEqual(finished.summary, "Nothing waits for you")
        XCTAssertEqual(finished.todo.rows.map(\.id), ["t4", "t1"])
        XCTAssertEqual(finished.todo.detail, "0")
    }

    func testTheTodoSectionKeepsTheServersOrderOpenFirst() throws {
        var state = CrewState()
        XCTAssertEqual(state.inboxPage(now: Date(), calendar: utc).todo, TodoSection())
        state.apply(.todos(todos()))
        let section = state.inboxPage(now: Date(), calendar: utc).todo
        XCTAssertEqual(section.title, "To-do")
        XCTAssertEqual(section.rows.map(\.id), ["t2", "t5", "t9", "t4", "t1"])
        XCTAssertEqual(section.rows.map(\.done), [false, false, false, true, true])
        XCTAssertEqual(section.rows.map(\.pending), [false, false, false, false, false])
        XCTAssertEqual(section.openCount, 3)
        XCTAssertEqual(section.detail, "3")
    }

    func testAToggleShowsAtOnceAndWaitsForTheTodosFrame() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        XCTAssertTrue(edits.isEmpty)
        XCTAssertNil(edits.deadline)
        edits.setDone("t5", true, at: sent)
        edits.setDone("t1", false, at: sent.addingTimeInterval(1))
        XCTAssertTrue(edits.isPending("t5"))
        XCTAssertTrue(edits.isPending("t1"))
        XCTAssertFalse(edits.isPending("t2"))
        XCTAssertEqual(edits.deadline, sent.addingTimeInterval(6))

        let rows = edits.rows(todos())
        XCTAssertEqual(rows.map(\.id), ["t1", "t2", "t9", "t5", "t4"])
        XCTAssertEqual(rows.map(\.done), [false, false, false, true, true])
        XCTAssertEqual(rows.map(\.pending), [true, false, false, true, false])
        XCTAssertEqual(rows[3].item.doneAt, CrewDate.format(sent))
        XCTAssertNil(rows[0].item.doneAt)

        var state = CrewState()
        state.apply(.todos(todos()))
        let page = state.inboxPage(now: sent, calendar: utc, todoEdits: edits)
        XCTAssertEqual(page.todo.rows, rows)
        XCTAssertEqual(page.count, 3)
        XCTAssertEqual(page.summary, "3 to do")

        edits.confirm(todos())
        XCTAssertTrue(edits.isPending("t5"))
        XCTAssertTrue(edits.isPending("t1"))
        var server = todos()
        server[1].done = true
        edits.confirm(server)
        XCTAssertFalse(edits.isPending("t5"))
        XCTAssertTrue(edits.isPending("t1"))
        server[4].done = false
        edits.confirm(server)
        XCTAssertTrue(edits.isEmpty)
        XCTAssertNil(edits.deadline)
        XCTAssertEqual(edits.rows(todos()).map(\.id), ["t2", "t5", "t9", "t4", "t1"])
    }

    func testAToggleBackAndForthWaitsForTheLastValue() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        edits.setDone("t2", true, at: sent)
        edits.setDone("t2", false, at: sent.addingTimeInterval(1))
        XCTAssertEqual(edits.deadline, sent.addingTimeInterval(7))
        var server = todos()
        server[0].done = true
        edits.confirm(server)
        XCTAssertTrue(edits.isPending("t2"))
        XCTAssertEqual(edits.rows(server).first?.id, "t2")
        XCTAssertEqual(edits.rows(server).first?.done, false)
        edits.confirm(todos())
        XCTAssertTrue(edits.isEmpty)
    }

    func testAnEditShowsAtOnceAndIsConfirmedFieldByField() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        edits.setTitle("t9", "Book the flight to Lisbon", at: sent)
        edits.setDone("t9", true, at: sent)
        let rows = edits.rows(todos())
        XCTAssertEqual(rows.map(\.id), ["t2", "t5", "t9", "t4", "t1"])
        XCTAssertEqual(rows[2].title, "Book the flight to Lisbon")
        XCTAssertTrue(rows[2].done)

        var server = todos()
        server[2].done = true
        edits.confirm(server)
        XCTAssertTrue(edits.isPending("t9"))
        XCTAssertEqual(edits.changes["t9"]?.done, nil)
        XCTAssertEqual(edits.changes["t9"]?.title, "Book the flight to Lisbon")
        server[2].title = "Book the flight to Lisbon"
        edits.confirm(server)
        XCTAssertTrue(edits.isEmpty)
    }

    func testADeleteHidesTheRowUntilTheTodosFrameDropsIt() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        XCTAssertTrue(edits.remove("t5", at: sent))
        XCTAssertFalse(edits.remove("t5", at: sent.addingTimeInterval(1)))
        edits.setDone("t5", true, at: sent.addingTimeInterval(2))
        edits.setTitle("t5", "x", at: sent.addingTimeInterval(2))
        XCTAssertEqual(edits.changes["t5"], TodoChange(removed: true, sentAt: sent))
        XCTAssertEqual(edits.rows(todos()).map(\.id), ["t2", "t9", "t4", "t1"])
        edits.confirm(todos())
        XCTAssertTrue(edits.isPending("t5"))
        edits.confirm(todos().filter { $0.id != "t5" })
        XCTAssertTrue(edits.isEmpty)
    }

    func testAChangeToATodoThatWentAwayIsDropped() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        edits.setDone("t2", true, at: sent)
        edits.setTitle("t9", "Book it", at: sent)
        edits.confirm(todos().filter { $0.id != "t2" && $0.id != "t9" })
        XCTAssertTrue(edits.isEmpty)
    }

    func testAnUnconfirmedChangeComesBackAfterSixSeconds() throws {
        let sent = try XCTUnwrap(CrewDate.parse("2026-12-18T10:00:00.000Z"))
        var edits = TodoEdits()
        edits.setDone("t2", true, at: sent)
        edits.remove("t4", at: sent.addingTimeInterval(4))
        edits.setTitle("t9", "Book the flight", at: sent.addingTimeInterval(1))
        XCTAssertEqual(edits.expire(now: sent.addingTimeInterval(5.9), current: todos()), [])
        XCTAssertTrue(edits.isPending("t2"))
        XCTAssertFalse(edits.isPending("t9"))
        XCTAssertEqual(edits.expire(now: sent.addingTimeInterval(6), current: todos()), ["t2"])
        XCTAssertFalse(edits.isPending("t2"))
        XCTAssertTrue(edits.isPending("t4"))
        XCTAssertEqual(edits.rows(todos()).map(\.id), ["t2", "t5", "t9", "t1"])
        XCTAssertEqual(edits.rows(todos()).first?.done, false)
        XCTAssertEqual(edits.deadline, sent.addingTimeInterval(10))
        XCTAssertEqual(edits.expire(now: sent.addingTimeInterval(10), current: todos()), ["t4"])
        XCTAssertTrue(edits.isEmpty)
        XCTAssertEqual(edits.rows(todos()), TodoEdits().rows(todos()))
        XCTAssertTrue(edits.remove("t4", at: sent.addingTimeInterval(11)))
        XCTAssertEqual(TodoEdits.confirmWindow, 6)
    }

    func testItemAgesUseTheThresholdsOfTheAgentPage() throws {
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        for seconds: TimeInterval in [0, 44, 45, 90, 3570, 7199, 86369, 86370, 400_000] {
            let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(now.addingTimeInterval(-seconds))
            XCTAssertEqual(InboxText.age(iso, now: now, calendar: utc), AgentPageText.age(iso, now: now, calendar: utc), "\(seconds) s")
        }
        XCTAssertEqual(InboxText.age("2026-12-02T09:56:00.000Z", now: now, calendar: utc), "4 min ago")
        XCTAssertEqual(InboxText.age("2026-11-28T08:00:00.000Z", now: now, calendar: utc), "since Nov 28")
    }

    func testAnAnsweredCardShowsAnsweredUntilTheNextInboxFrame() throws {
        var state = try state()
        let original = try XCTUnwrap(state.inbox.first?.message)
        var body = original.body.objectValue ?? [:]
        body["status"] = "answered"
        body["answer"] = "yes"
        var answered = original
        answered.body = .object(body)
        state.apply(.message(answered))
        let page = state.inboxPage(now: Date(), calendar: utc)
        let entry = try XCTUnwrap(page.sections.first?.entries.first)
        XCTAssertEqual(entry.id, "q17")
        XCTAssertEqual(entry.question?.isOpen, false)
        XCTAssertEqual(entry.item.message?.question?.isOpen, true)
    }

    func testTheOfflineCacheKeepsTheInbox() throws {
        let state = try state()
        XCTAssertEqual(state.inbox.count, 7)
        let cache = CachedCrew(state: state, savedAt: Date(timeIntervalSince1970: 1_800_000_000))
        let decoded = try SnapshotStore.decode(try SnapshotStore.encode(cache))
        XCTAssertEqual(decoded.restored().inbox, state.inbox)
        let older = #"{"version":1,"savedAt":1800000000,"agents":[],"voices":[],"messages":{}}"#
        let restored = try SnapshotStore.decode(Data(older.utf8)).restored()
        XCTAssertEqual(restored.inbox, [])
        XCTAssertTrue(restored.ready)
    }
}
