import Foundation
import XCTest
@testable import CrewKit

final class PanelAndRowTests: XCTestCase {
    var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    func extraState() throws -> CrewState {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-extra.json"))
        state.apply(try Fixture.frame("voices.json"))
        return state
    }

    func testPanelFromTheServerSnapshot() throws {
        let state = try extraState()
        let now = try XCTUnwrap(CrewDate.parse("2026-12-01T20:04:41.570Z"))
        let panel = try XCTUnwrap(state.panel(agentId: "rvn", now: now, calendar: utc))
        XCTAssertEqual(panel.status, ["1 question", "1 sub-agent"])
        XCTAssertEqual(panel.active.map(\.title), ["Миграция отчётов"])
        XCTAssertEqual(panel.active.first?.tone, .wait)
        XCTAssertEqual(panel.active.first?.activity, "Переносит эндпоинты")
        XCTAssertEqual(panel.active.first?.meta, "needs you · 26 min")
        XCTAssertEqual(panel.active.first?.link?.host, "app.t3.codes")
        XCTAssertEqual(panel.finished.map(\.title), ["Письмо клиенту"])
        XCTAssertEqual(panel.finished.first?.tone, .done)
        XCTAssertEqual(panel.finished.first?.activity, "done")
        XCTAssertEqual(panel.finished.first?.meta, "done")
        XCTAssertEqual(panel.modelLabel, "Opus 5.5")
        XCTAssertEqual(panel.contextLabel, "Context size not known yet")
        let agent = try XCTUnwrap(state.agent("rvn"))
        XCTAssertEqual(panel.voice?.id, agent.voiceId)
        XCTAssertNotNil(panel.link)
        XCTAssertNil(state.panel(agentId: "nobody", now: now, calendar: utc))
    }

    func testSubTonesAndOrder() {
        func sub(_ id: String, _ state: SubState, run: String? = nil) -> SubView {
            SubView(id: id, title: id, state: state, runStatus: run, link: "https://app.t3.codes/threads/\(id)")
        }
        XCTAssertEqual(SubTone.of(sub("a", .active, run: "running"), waiting: false), .run)
        XCTAssertEqual(SubTone.of(sub("a", .active, run: "completed"), waiting: false), .idle)
        XCTAssertEqual(SubTone.of(sub("a", .active), waiting: false), .idle)
        XCTAssertEqual(SubTone.of(sub("a", .active, run: "failed"), waiting: false), .fail)
        XCTAssertEqual(SubTone.of(sub("a", .active, run: "cancelled"), waiting: false), .warn)
        XCTAssertEqual(SubTone.of(sub("a", .active, run: "running"), waiting: true), .wait)
        XCTAssertEqual(SubTone.of(sub("a", .queued), waiting: true), .queued)
        XCTAssertEqual(SubTone.of(sub("a", .stopped), waiting: true), .stopped)

        var state = CrewState()
        state.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", subagents: [sub("q", .queued), sub("idle", .active), sub("done", .done), sub("busy", .active, run: "running")])], messages: [:]))
        let panel = state.panel(agentId: "rvn", now: Date(), calendar: utc)
        XCTAssertEqual(panel?.active.map(\.id), ["idle", "busy", "q"])
        XCTAssertNil(panel?.active.last?.link)
        XCTAssertEqual(panel?.active.last?.activity, "Starts when a slot frees up")
        XCTAssertEqual(panel?.status, ["3 sub-agents"])
        XCTAssertEqual(panel?.finished.map(\.id), ["done"])
    }

    func testLabels() {
        XCTAssertEqual(AgentPanelModel.modelLabel("claude-sonnet-4-5"), "Sonnet 4.5")
        XCTAssertEqual(AgentPanelModel.modelLabel("gpt-x"), "gpt-x")
        XCTAssertEqual(AgentPanelModel.contextLabel(128_400), "128k tokens in context")
        XCTAssertEqual(AgentPanelModel.contextLabel(900), "900 tokens in context")
        XCTAssertEqual(AgentPanelModel.statusParts(AgentView(id: "a", name: "A", status: .working)), ["working"])
        XCTAssertEqual(AgentPanelModel.statusParts(AgentView(id: "a", name: "A", status: .waitingForYou, attention: 1)), ["waiting for you"])
        XCTAssertEqual(AgentPanelModel.statusParts(AgentView(id: "a", name: "A", status: .refreshing)), ["refreshing memory"])
        XCTAssertNil(AgentPanelModel.safeURL("javascript:alert(1)"))
        XCTAssertNil(AgentPanelModel.safeURL(nil))
        XCTAssertNotNil(AgentPanelModel.safeURL("HTTPS://app.t3.codes/x"))
    }

    func testRowPreviewAndCounterRules() throws {
        var state = try extraState()
        state.apply(.agent(AgentView(id: "rvn", name: "RVN", status: .waitingForYou, unread: 3, openQuestions: 1, attention: 1)))
        var row = try XCTUnwrap(state.agentRows().first { $0.id == "rvn" })
        XCTAssertEqual(row.preview, "Выкатывать новую выгрузку?")
        XCTAssertEqual(row.counter, 1)
        XCTAssertTrue(row.counterIsAttention)
        XCTAssertEqual(row.dot, .wait)
        XCTAssertFalse(row.previewIsVoice)
        let lastAt = try XCTUnwrap(state.messages(for: "rvn").last?.createdDate)
        XCTAssertEqual(row.time, lastAt)

        var plain = CrewState()
        plain.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", status: .idle, unread: 2)], messages: ["rvn": [try Fixture.message("message-voice-reply.json")]]))
        row = try XCTUnwrap(plain.agentRows().first)
        XCTAssertEqual(row.preview, "You: voice message")
        XCTAssertTrue(row.previewIsVoice)
        XCTAssertEqual(row.counter, 2)
        XCTAssertFalse(row.counterIsAttention)
        XCTAssertEqual(row.dot, .quiet)

        plain.apply(.call(CallView(id: "c1", agentId: "rvn", direction: .outgoing, status: .ringing, reason: nil, startedAt: "2026-12-01T10:00:00.000Z")))
        row = try XCTUnwrap(plain.agentRows().first)
        XCTAssertTrue(row.ringing)
        XCTAssertEqual(row.preview, "is calling you")
        XCTAssertEqual(row.dot, .call)
        XCTAssertFalse(row.previewIsVoice)
        plain.apply(.call(CallView(id: "c1", agentId: "rvn", direction: .outgoing, status: .active, startedAt: "2026-12-01T10:00:00.000Z")))
        row = try XCTUnwrap(plain.agentRows().first)
        XCTAssertFalse(row.ringing)
        XCTAssertEqual(row.callStartedAt, CrewDate.parse("2026-12-01T10:00:00.000Z"))
        XCTAssertEqual(row.preview, "In a call")
    }

    func testCallRows() throws {
        let now = try XCTUnwrap(CrewDate.parse("2026-12-01T18:00:00.000Z"))
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-empty.json"))
        let message = try Fixture.message("message-call.json")
        state.upsert(message)
        var row = try XCTUnwrap(state.callRow(for: message, agentName: "RVN", now: now, calendar: utc))
        XCTAssertEqual(row.title, "Ringing")
        XCTAssertEqual(row.status, "ringing…")
        XCTAssertTrue(row.live)
        XCTAssertEqual(row.icon, .live)
        XCTAssertEqual(row.extra, "")
        state.apply(.callPhase(callId: row.call.id, phase: .speaking))
        row = try XCTUnwrap(state.callRow(for: message, agentName: "RVN", now: now, calendar: utc))
        XCTAssertEqual(row.subtitle, "ringing… · RVN is speaking")

        state.apply(try Fixture.frame("call-declined.json"))
        row = try XCTUnwrap(state.callRow(for: message, agentName: "RVN", now: now, calendar: utc))
        XCTAssertEqual(row.title, "Declined call")
        XCTAssertTrue(row.bad)
        XCTAssertFalse(row.mine)
        XCTAssertFalse(row.live)
        XCTAssertEqual(row.extra, "Нужно решение по выгрузке")
        XCTAssertTrue(row.expandable)

        let mine = CallView(id: "c2", agentId: "rvn", direction: .incoming, status: .ended, startedAt: "2026-12-01T17:00:00.000Z", endedAt: "2026-12-01T17:03:42.000Z", transcript: [TranscriptLine(who: "andrei", text: "Привет", at: "")])
        let ended = CallRowModel(call: mine, agentName: "RVN", phase: nil, now: now, calendar: utc)
        XCTAssertEqual(ended.title, "Outgoing call")
        XCTAssertEqual(ended.subtitle, "3:42 · transcript")
        XCTAssertTrue(ended.mine)
        XCTAssertEqual(ended.icon, .outgoing)
        XCTAssertEqual(ended.speaker(mine.transcript[0], agentName: "RVN"), "You")
        let active = CallRowModel(call: CallView(id: "c3", agentId: "rvn", direction: .incoming, status: .active, startedAt: "2026-12-01T17:59:00.000Z"), agentName: "RVN", phase: .listening, now: now, calendar: utc)
        XCTAssertEqual(active.title, "Call in progress")
        XCTAssertEqual(active.subtitle, "1:00 · RVN is listening")
        XCTAssertFalse(active.expandable)
    }

    func testVoiceWaveIsStablePerSeed() {
        XCTAssertEqual(VoiceWave.heights(seed: "12", count: 28), VoiceWave.heights(seed: "12", count: 28))
        XCTAssertEqual(VoiceWave.heights(seed: "12", count: 28).count, 28)
        XCTAssertNotEqual(VoiceWave.heights(seed: "12", count: 28), VoiceWave.heights(seed: "13", count: 28))
    }
}
