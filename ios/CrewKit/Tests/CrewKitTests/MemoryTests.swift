import Foundation
import XCTest
@testable import CrewKit

final class MemoryTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func view() throws -> MemoryView {
        guard case .memory(let agentId, let view) = try Fixture.frame("memory.json"), let view else { throw XCTSkip("memory.json is not a memory frame") }
        XCTAssertEqual(agentId, "rvn")
        return view
    }

    func fastSettings() -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        return settings
    }

    func testDecodesTheMemoryFrame() throws {
        let view = try view()
        XCTAssertEqual(view.agentId, "rvn")
        XCTAssertEqual(view.updatedAt, "2026-12-02T09:29:00.000Z")
        XCTAssertNotNil(view.updatedDate)
        XCTAssertEqual(view.sections.map(\.key), [.rules, .tasks, .other, .now, .decisions])
        XCTAssertEqual(view.sections.map(\.title), ["Standing rules", "Open tasks", "Facts", "Now", "Recent decisions"])
        XCTAssertEqual(view.sections.map(\.file), ["index.md", "index.md", "index.md", "index.md", "decisions.md"])
        XCTAssertEqual(view.sections.map(\.items.count), [2, 2, 0, 1, 2])
        guard view.sections.map(\.items.count) == [2, 2, 0, 1, 2] else { return XCTFail("unexpected sections") }

        let rules = view.sections[0].items
        XCTAssertEqual(rules[0], MemoryItem(id: "m3f2a9c1d4b5e", text: "Отвечать по-русски, коротко"))
        XCTAssertEqual(rules[1].pending, MemoryPending(action: .forget, text: nil, at: "2026-12-02T09:28:00.000Z"))

        let task = view.sections[1].items[0]
        XCTAssertEqual(task.task, "export")
        XCTAssertEqual(task.title, "Новая выгрузка")
        XCTAssertEqual(task.state, "ждёт сверки")
        XCTAssertEqual(view.sections[1].items[1].pending, MemoryPending(action: .correct, text: "Разобрать старые отчёты до пятницы", at: "2026-12-02T08:30:00.000Z"))

        let decision = view.sections[4].items[0]
        XCTAssertEqual(decision.date, "2026-12-02 09:28")
        XCTAssertEqual(decision.text, "Выкатываем новую выгрузку в 19:00")
        XCTAssertNil(view.sections[4].items[1].date)
        XCTAssertEqual(view.item("m2b4d6f8a0c1e-2")?.text, "Без даты: оставили старый API до января")
        XCTAssertNil(view.item("nope"))
        XCTAssertEqual(ServerFrame.memory(agentId: "rvn", view: nil).type, "memory")
    }

    func testTheFormWithoutAMemoryAndTheState() throws {
        XCTAssertEqual(try Fixture.frame("memory-null.json"), .memory(agentId: "nobody", view: nil))
        var state = CrewState()
        state.apply(try Fixture.frame("memory-null.json"))
        XCTAssertEqual(state.memoryMissing, ["nobody"])
        XCTAssertNil(state.memory["nobody"])

        state.apply(try Fixture.frame("memory.json"))
        XCTAssertEqual(state.memory["rvn"], try view())
        state.apply(.memory(agentId: "nobody", view: MemoryView(agentId: "nobody")))
        XCTAssertEqual(state.memoryMissing, [])
        XCTAssertEqual(state.memory["nobody"]?.sections, [])
        state.apply(.memory(agentId: "rvn", view: nil))
        XCTAssertNil(state.memory["rvn"])
        XCTAssertEqual(state.memoryMissing, ["rvn"])

        state.apply(try Fixture.frame("memory.json"))
        state.apply(try Fixture.frame("snapshot-v17.json"))
        XCTAssertNotNil(state.memory["rvn"])
    }

    func testBrokenAndNewerMemoryIsTolerated() throws {
        let text = #"""
        {"t":"memory","memory":{"agentId":"rvn","updatedAt":null,"sections":[
          {"key":"facts2","title":"Facts","items":[{"text":"no id"},{"id":"m1","text":"ok","pending":{"text":"x"}},{"id":"m2","pending":{"action":"forget"}},5]},
          {"title":"No key","file":7,"items":"none"},
          3
        ]}}
        """#
        guard case .memory(let agentId, let view) = try XCTUnwrap(ServerFrame.decode(text)), let view else { return XCTFail("not a memory frame") }
        XCTAssertEqual(agentId, "rvn")
        XCTAssertNil(view.updatedAt)
        XCTAssertEqual(view.sections.count, 2)
        guard view.sections.count == 2, view.sections[0].items.count == 2 else { return XCTFail("unexpected sections \(view.sections)") }
        XCTAssertEqual(view.sections[0].key.rawValue, "facts2")
        XCTAssertEqual(view.sections[0].items.map(\.id), ["m1", "m2"])
        XCTAssertNil(view.sections[0].items[0].pending)
        XCTAssertEqual(view.sections[0].items[1].text, "")
        XCTAssertEqual(view.sections[0].items[1].pending, MemoryPending(action: .forget, text: nil, at: ""))
        XCTAssertEqual(view.sections[1].key, .other)
        XCTAssertEqual(view.sections[1].file, "")
        XCTAssertEqual(view.sections[1].items, [])

        XCTAssertEqual(ServerFrame.decode(#"{"t":"memory","memory":{"sections":[]}}"#), .unknown(type: "memory"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"memory"}"#), .unknown(type: "memory"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"memory","agentId":"rvn","memory":{"sections":[]}}"#), .memory(agentId: "rvn", view: MemoryView(agentId: "rvn")))
    }

    func testClientFrames() {
        XCTAssertEqual(ClientFrame.memoryGet(agentId: "rvn").encoded(), #"{"agentId":"rvn","t":"memory.get"}"#)
        XCTAssertEqual(ClientFrame.memoryGet(agentId: nil).encoded(), #"{"agentId":null,"t":"memory.get"}"#)
        XCTAssertNil(ClientFrame.memoryGet(agentId: "rvn").clientId)

        let forget = ClientFrame.memoryFix(agentId: "rvn", itemId: "m1", action: .forget, text: "ignored", clientId: "c1")
        XCTAssertEqual(forget.encoded(), #"{"action":"forget","agentId":"rvn","clientId":"c1","itemId":"m1","t":"memory.fix"}"#)
        XCTAssertEqual(forget.clientId, "c1")
        let correct = ClientFrame.memoryFix(agentId: "rvn", itemId: "m1", action: .correct, text: "new line", clientId: "c2")
        XCTAssertEqual(correct.encoded(), #"{"action":"correct","agentId":"rvn","clientId":"c2","itemId":"m1","t":"memory.fix","text":"new line"}"#)
        XCTAssertEqual(correct.with(clientId: "c3").clientId, "c3")
        XCTAssertEqual(jsonObject(correct.with(clientId: "c3").encoded())["text"] as? String, "new line")
    }

    func testAFixGoesThroughTheOutboxLikeAnAnswer() throws {
        var outbox = Outbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let item = outbox.addMemoryFix(agentId: "rvn", itemId: "m3f2a9c1d4b5e", action: .forget, text: "dropped", now: start)
        XCTAssertEqual(item.kind, .memory)
        XCTAssertEqual(item.frame.clientId, item.clientId)
        XCTAssertEqual(item.memoryFix, MemoryFix(agentId: "rvn", itemId: "m3f2a9c1d4b5e", action: .forget, text: nil))
        XCTAssertEqual(outbox.memoryFixes(agentId: "rvn").map(\.clientId), [item.clientId])
        XCTAssertEqual(outbox.memoryFixes(agentId: "heartbit"), [])
        XCTAssertEqual(CrewState.chatPending(outbox.items, agentId: "rvn"), [])
        XCTAssertEqual(CrewState().chatItems(agentId: "rvn", outbox: outbox.items), [])

        XCTAssertEqual(outbox.prepareResend(now: start).map(\.clientId), [item.clientId])
        outbox.markSent([item.clientId], now: start)
        outbox.settle(with: [Message(id: 90, agentId: "rvn", role: .system, kind: .notice, body: ["text": "Asked RVN to forget: «…»", "clientId": .string(item.clientId)], createdAt: "")])
        XCTAssertNotNil(outbox.item(item.clientId))

        outbox.tick(now: start.addingTimeInterval(46))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .notDelivered)
        XCTAssertEqual(outbox.prepareResend(now: start.addingTimeInterval(47)).map(\.clientId), [item.clientId])

        outbox.ack(clientId: item.clientId, error: nil, answered: false, now: start.addingTimeInterval(48))
        XCTAssertEqual(outbox.item(item.clientId)?.status, .delivered)
        XCTAssertEqual(outbox.prepareResend(now: start.addingTimeInterval(49)), [])
        outbox.tick(now: start.addingTimeInterval(48 + 16))
        XCTAssertNil(outbox.item(item.clientId))
    }

    func testAMemoryFrameSettlesAnAckedFix() throws {
        var outbox = Outbox()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let pending = outbox.addMemoryFix(agentId: "rvn", itemId: "m8c1e0b7a2d94", action: .forget, text: nil, now: now)
        let gone = outbox.addMemoryFix(agentId: "rvn", itemId: "m-gone", action: .correct, text: "x", now: now)
        let still = outbox.addMemoryFix(agentId: "rvn", itemId: "m3f2a9c1d4b5e", action: .forget, text: nil, now: now)
        let unacked = outbox.addMemoryFix(agentId: "rvn", itemId: "m7e9d1c3b5a20", action: .forget, text: nil, now: now)
        let other = outbox.addMemoryFix(agentId: "heartbit", itemId: "m-gone", action: .forget, text: nil, now: now)
        for item in [pending, gone, still, other] {
            outbox.ack(clientId: item.clientId, error: nil, answered: false, now: now)
        }
        outbox.settleMemory(try view())
        XCTAssertEqual(Set(outbox.items.map(\.clientId)), [still.clientId, unacked.clientId, other.clientId])
    }

    func testARefusedFixKeepsItsErrorUntilANewFixOrLeaving() {
        var outbox = Outbox()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let first = outbox.addMemoryFix(agentId: "rvn", itemId: "m1", action: .correct, text: "a", now: now)
        outbox.ack(clientId: first.clientId, error: "This line has changed. Look again.", answered: false, now: now)
        XCTAssertEqual(outbox.item(first.clientId)?.error, "This line has changed. Look again.")
        XCTAssertEqual(outbox.item(first.clientId)?.status, .notDelivered)
        outbox.tick(now: now.addingTimeInterval(600))
        XCTAssertNotNil(outbox.item(first.clientId))

        let second = outbox.addMemoryFix(agentId: "rvn", itemId: "m1", action: .forget, text: nil, now: now)
        XCTAssertNil(outbox.item(first.clientId))
        outbox.ack(clientId: second.clientId, error: "Write the corrected line, up to 1000 characters.", answered: false, now: now)
        let timedOut = outbox.addMemoryFix(agentId: "rvn", itemId: "m2", action: .forget, text: nil, now: now)
        outbox.markSent([timedOut.clientId], now: now)
        outbox.tick(now: now.addingTimeInterval(46))
        let elsewhere = outbox.addMemoryFix(agentId: "heartbit", itemId: "m3", action: .forget, text: nil, now: now)
        outbox.ack(clientId: elsewhere.clientId, error: "No such agent.", answered: false, now: now)

        outbox.dropRejectedMemoryFixes(agentId: "rvn")
        XCTAssertEqual(Set(outbox.items.map(\.clientId)), [timedOut.clientId, elsewhere.clientId])
    }

    func testAFixIsSentAckedResentAfterReconnectAndTheWatchIsReplayed() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        let offline = await connection.watchMemory(agentId: "rvn")
        XCTAssertFalse(offline)
        let watched = await connection.memoryWatch
        XCTAssertEqual(watched, "rvn")
        await connection.start()
        let first = await eventually { pool.transports.first?.sentTexts.contains { jsonObject($0)["t"] as? String == "memory.get" && jsonObject($0)["agentId"] as? String == "rvn" } ?? false }
        XCTAssertTrue(first)

        let clientId = await connection.fixMemory(agentId: "rvn", itemId: "m3f2a9c1d4b5e", action: .correct, text: "Отвечать по-русски")
        let sent = await eventually { pool.transports.first?.sentTexts.contains { jsonObject($0)["clientId"] as? String == clientId && jsonObject($0)["t"] as? String == "memory.fix" } ?? false }
        XCTAssertTrue(sent)
        let status = await connection.outbox.item(clientId)?.status
        XCTAssertEqual(status, .sent)

        pool.transports.first?.close()
        let resent = await eventually {
            guard pool.transports.count >= 2, let last = pool.transports.last else { return false }
            let types = last.sentTexts.map { jsonObject($0) }
            return types.contains { $0["t"] as? String == "memory.fix" && $0["clientId"] as? String == clientId && $0["text"] as? String == "Отвечать по-русски" }
                && types.contains { $0["t"] as? String == "memory.get" && $0["agentId"] as? String == "rvn" }
        }
        XCTAssertTrue(resent)

        let transport = try XCTUnwrap(pool.transports.last)
        transport.deliver(text: #"{"t":"ack","clientId":"\#(clientId)"}"#)
        let acked = await eventually { await connection.outbox.item(clientId)?.status == .delivered }
        XCTAssertTrue(acked)
        let ackResult = await connection.waitForAck(clientId: clientId, timeout: 1)
        XCTAssertEqual(ackResult, .delivered)

        transport.deliver(text: #"{"t":"memory","memory":{"agentId":"rvn","sections":[{"key":"rules","title":"Standing rules","file":"index.md","items":[{"id":"m3f2a9c1d4b5e","text":"Отвечать по-русски, коротко","pending":{"action":"correct","text":"Отвечать по-русски","at":"2026-12-02T09:30:00.000Z"}}]}],"updatedAt":"2026-12-02T09:30:00.000Z"}}"#)
        let settled = await eventually { await connection.outbox.item(clientId) == nil }
        XCTAssertTrue(settled)
        let shown = await connection.state.memory["rvn"]?.item("m3f2a9c1d4b5e")?.pending?.action
        XCTAssertEqual(shown, .correct)

        let refreshed = await connection.refreshMemory()
        XCTAssertTrue(refreshed)
        let stop = await connection.watchMemory(agentId: nil)
        XCTAssertTrue(stop)
        let stopped = await eventually { transport.sentTexts.contains { jsonObject($0)["t"] as? String == "memory.get" && jsonObject($0)["agentId"] is NSNull } }
        XCTAssertTrue(stopped)
        let none = await connection.refreshMemory()
        XCTAssertFalse(none)
        transport.close()
        let third = await eventually { pool.transports.count >= 3 }
        XCTAssertTrue(third)
        _ = await eventually { await connection.state.connection == .open }
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertFalse(pool.transports.last?.sentTypes.contains("memory.get") ?? true)
        await connection.stop()
    }

    func testARefusedFixIsNotDeliveredWithItsError() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: fastSettings(), factory: { pool.make($0) })
        await connection.start()
        _ = await eventually { await connection.state.connection == .open }
        await connection.watchMemory(agentId: "rvn")
        let clientId = await connection.fixMemory(agentId: "rvn", itemId: "m1", action: .forget)
        let transport = try XCTUnwrap(pool.transports.first)
        _ = await eventually { transport.sentTexts.contains { $0.contains(clientId) } }
        transport.deliver(text: #"{"t":"ack","clientId":"\#(clientId)","error":"This line has changed. Look again."}"#)
        let result = await connection.waitForAck(clientId: clientId, timeout: 2)
        XCTAssertEqual(result, .rejected("This line has changed. Look again."))
        await connection.watchMemory(agentId: "heartbit")
        let dropped = await connection.outbox.item(clientId)
        XCTAssertNil(dropped)
        await connection.stop()
    }

    func testThePageTexts() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("memory.json"))
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T09:30:00.000Z"))
        let page = state.memoryPage(agentId: "rvn", outbox: [], now: now, calendar: utc)
        XCTAssertEqual(page.state, .loaded)
        XCTAssertEqual(page.sections.map(\.title), ["Standing rules", "Open tasks", "Facts", "Now", "Recent decisions"])
        XCTAssertEqual(page.sections.map(\.detail), ["2", "2", "0", "1", "2"])
        guard page.sections.map(\.rows.count) == [2, 2, 0, 1, 2] else { return XCTFail("unexpected sections") }
        XCTAssertEqual(page.sections[2].isEmpty, true)
        XCTAssertEqual(Set(page.sections.map(\.id)).count, 5)
        XCTAssertEqual(page.updated, "Updated today at 09:29")

        let rules = page.sections[0].rows
        XCTAssertEqual(rules[0].primary, "Отвечать по-русски, коротко")
        XCTAssertEqual(rules[0].status, .normal)
        XCTAssertTrue(rules[0].canChange)
        XCTAssertEqual(rules[1].status, .pending("Forgetting… · asked 2 min ago"))
        XCTAssertFalse(rules[1].canChange)
        XCTAssertTrue(rules[1].status.faded)

        let tasks = page.sections[1].rows
        XCTAssertEqual(tasks[0].primary, "Новая выгрузка")
        XCTAssertEqual(tasks[0].secondary, "ждёт сверки")
        XCTAssertTrue(tasks[0].emphasized)
        XCTAssertEqual(tasks[1].primary, "Разобрать старые отчёты")
        XCTAssertNil(tasks[1].secondary)
        XCTAssertFalse(tasks[1].emphasized)
        XCTAssertEqual(tasks[1].status, .pending("Correcting to «Разобрать старые отчёты до пятницы» · asked 1 h ago"))

        let decisions = page.sections[4].rows
        XCTAssertEqual(decisions[0].date, "2026-12-02 09:28")
        XCTAssertEqual(decisions[0].primary, "Выкатываем новую выгрузку в 19:00")
        XCTAssertNil(decisions[1].date)
        XCTAssertEqual(decisions[0].sectionTitle, "Recent decisions")
        XCTAssertEqual(MemoryText.empty, "Nothing here")
    }

    func testFixesNotAckedYetShowOnTheirRows() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("memory.json"))
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T09:30:00.000Z"))
        var outbox = Outbox()
        _ = outbox.addMemoryFix(agentId: "rvn", itemId: "m3f2a9c1d4b5e", action: .forget, text: nil, now: now.addingTimeInterval(-10))
        let correct = outbox.addMemoryFix(agentId: "rvn", itemId: "m7e9d1c3b5a20", action: .correct, text: "Жду ответа по доступам до вечера", now: now.addingTimeInterval(-120))
        outbox.markSent([correct.clientId], now: now.addingTimeInterval(-120))
        outbox.tick(now: now.addingTimeInterval(-60))
        let refused = outbox.addMemoryFix(agentId: "rvn", itemId: "m51d7c2e9f0a3", action: .forget, text: nil, now: now)
        outbox.ack(clientId: refused.clientId, error: "This line has changed. Look again.", answered: false, now: now)
        _ = outbox.addMemoryFix(agentId: "rvn", itemId: "m8c1e0b7a2d94", action: .correct, text: "x", now: now)
        _ = outbox.addMemoryFix(agentId: "heartbit", itemId: "m2b4d6f8a0c1e", action: .forget, text: nil, now: now)

        let page = state.memoryPage(agentId: "rvn", outbox: outbox.items, now: now, calendar: utc)
        guard page.sections.map(\.rows.count) == [2, 2, 0, 1, 2] else { return XCTFail("unexpected sections") }
        XCTAssertEqual(page.sections[0].rows[0].status, .pending("Forgetting… · waiting for connection…"))
        XCTAssertEqual(page.sections[3].rows[0].status, .notDelivered("Correcting to «Жду ответа по доступам до вечера» · asked 2 min ago", clientId: correct.clientId))
        XCTAssertFalse(page.sections[3].rows[0].canChange)
        XCTAssertEqual(page.sections[1].rows[0].status, .refused("This line has changed. Look again.", clientId: refused.clientId))
        XCTAssertTrue(page.sections[1].rows[0].canChange)
        XCTAssertEqual(page.sections[0].rows[1].status, .pending("Forgetting… · asked 2 min ago"))
        XCTAssertEqual(page.sections[4].rows[0].status, .normal)

        state.connection = .open
        let online = state.memoryPage(agentId: "rvn", outbox: outbox.items, now: now, calendar: utc)
        XCTAssertEqual(online.sections.first?.rows.first?.status, .pending("Forgetting… · sending…"))
        let acked = try XCTUnwrap(outbox.items.first { $0.memoryFix?.itemId == "m3f2a9c1d4b5e" })
        outbox.ack(clientId: acked.clientId, error: nil, answered: false, now: now)
        let confirmed = state.memoryPage(agentId: "rvn", outbox: outbox.items, now: now, calendar: utc)
        XCTAssertEqual(confirmed.sections.first?.rows.first?.status, .pending("Forgetting… · asked just now"))
    }

    func testLoadingAndMissing() {
        var state = CrewState()
        XCTAssertEqual(state.memoryPage(agentId: "rvn", outbox: [], now: Date(), calendar: utc).state, .loading)
        state.apply(.memory(agentId: "rvn", view: nil))
        let missing = state.memoryPage(agentId: "rvn", outbox: [], now: Date(), calendar: utc)
        XCTAssertEqual(missing.state, .missing)
        XCTAssertEqual(missing.sections, [])
        XCTAssertNil(missing.updated)
        state.apply(.memory(agentId: "rvn", view: MemoryView(agentId: "rvn", sections: [MemorySection(key: .rules, title: "Standing rules")])))
        let empty = state.memoryPage(agentId: "rvn", outbox: [], now: Date(), calendar: utc)
        XCTAssertEqual(empty.state, .loaded)
        XCTAssertEqual(empty.sections.first?.isEmpty, true)
        XCTAssertEqual(empty.updated, "No memory files yet")
    }

    func testAskedAndUpdatedTexts() throws {
        let now = try XCTUnwrap(CrewDate.parse("2026-12-02T10:00:00.000Z"))
        XCTAssertEqual(MemoryText.asked("2026-12-02T09:59:30.000Z", now: now, calendar: utc), "asked just now")
        XCTAssertEqual(MemoryText.asked("2026-12-02T09:58:00.000Z", now: now, calendar: utc), "asked 2 min ago")
        XCTAssertEqual(MemoryText.asked("2026-12-02T07:00:00.000Z", now: now, calendar: utc), "asked 3 h ago")
        XCTAssertEqual(MemoryText.asked("2026-11-28T07:00:00.000Z", now: now, calendar: utc), "asked on Nov 28")
        XCTAssertEqual(MemoryText.asked("", now: now, calendar: utc), "asked just now")
        XCTAssertEqual(MemoryText.pending(action: .forget, text: nil, when: "sending…"), "Forgetting… · sending…")
        XCTAssertEqual(MemoryText.pending(action: .forget, text: nil, at: "2026-12-02T09:58:00.000Z", now: now, calendar: utc), "Forgetting… · asked 2 min ago")
        XCTAssertEqual(MemoryText.pending(action: .correct, text: "  новая\n строка ", at: "2026-12-02T09:58:00.000Z", now: now, calendar: utc), "Correcting to «новая строка» · asked 2 min ago")
        let long = String(repeating: "a", count: 300)
        let quoted = MemoryText.quote(long)
        XCTAssertEqual(quoted.count, 80)
        XCTAssertTrue(quoted.hasSuffix("…"))

        XCTAssertEqual(MemoryText.updated("2026-12-02T08:05:00.000Z", now: now, calendar: utc), "Updated today at 08:05")
        XCTAssertEqual(MemoryText.updated("2026-12-01T23:10:00.000Z", now: now, calendar: utc), "Updated yesterday at 23:10")
        XCTAssertEqual(MemoryText.updated("2026-11-28T08:05:00.000Z", now: now, calendar: utc), "Updated November 28 at 08:05")
        XCTAssertEqual(MemoryText.updated("2025-11-28T08:05:00.000Z", now: now, calendar: utc), "Updated November 28, 2025 at 08:05")
        XCTAssertEqual(MemoryText.updated(nil, now: now, calendar: utc), "No memory files yet")
        XCTAssertNil(MemoryText.updated("later", now: now, calendar: utc))
    }

    func testCorrectionCheck() {
        XCTAssertEqual(MemoryCorrection.check(original: "Отвечать коротко", text: "   "), .empty)
        XCTAssertEqual(MemoryCorrection.check(original: "Отвечать коротко", text: " Отвечать коротко \n"), .same)
        XCTAssertEqual(MemoryCorrection.check(original: "a", text: String(repeating: "b", count: 1001)), .tooLong)
        XCTAssertEqual(MemoryCorrection.check(original: "a", text: String(repeating: "b", count: 1000)).text?.count, 1000)
        XCTAssertEqual(MemoryCorrection.check(original: "a", text: "  Отвечать по делу "), .ok("Отвечать по делу"))
        XCTAssertTrue(MemoryCorrection.ok("x").canSave)
        XCTAssertFalse(MemoryCorrection.same.canSave)
        XCTAssertEqual(MemoryCorrection.tooLong.message, "Write the corrected line, up to 1000 characters.")
        XCTAssertNil(MemoryCorrection.empty.message)
    }
}
