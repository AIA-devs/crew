import Foundation
import XCTest
@testable import CrewKit

final class CallStageTests: XCTestCase {
    let all: [CallStagePhase] = [.offline, .connecting, .listening, .thinking, .speaking, .muted, .noMicrophone]

    func testThePillShowsWhatTheAgentIsDoingOnlyWhileThinking() {
        let notes = AgentActivity(kind: .memory, at: "2026-12-02T10:00:00.000Z")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: notes), "Thinking · Checking notes")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: AgentActivity(kind: .web, at: "")), "Thinking · Searching the web")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: AgentActivity(kind: .agents, at: "")), "Thinking · Messaging sub-agents")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: AgentActivity(kind: .tools, at: "")), "Thinking · Running a command")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: AgentActivity(kind: .thinking, at: "")), "Thinking")
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: nil), "Thinking")
        XCTAssertEqual(CallStagePhase.listening.pillText(activity: notes), "Listening")
        XCTAssertEqual(CallStagePhase.speaking.pillText(activity: notes), "Speaking")
        XCTAssertEqual(CallStagePhase.muted.pillText(activity: nil), "Muted")
        XCTAssertEqual(CallStagePhase.noMicrophone.pillText(activity: nil), "No microphone")
        XCTAssertEqual(CallStagePhase.offline.pillText(activity: nil), "Offline")
        XCTAssertEqual(CallStagePhase.connecting.pillText(activity: nil), "Connecting…")
    }

    func testThePillTintsOnlyWhatTheAgentIsDoingWhileThinking() {
        XCTAssertEqual(CallStagePhase.thinking.pillActivity(AgentActivity(kind: .web, at: "")), .web)
        XCTAssertEqual(CallStagePhase.thinking.pillActivity(AgentActivity(kind: .memory, at: ""))?.tone, .pink)
        XCTAssertNil(CallStagePhase.thinking.pillActivity(AgentActivity(kind: .thinking, at: "")))
        XCTAssertNil(CallStagePhase.thinking.pillActivity(AgentActivity(kind: ActivityKind(rawValue: "dreaming"), at: "")))
        XCTAssertNil(CallStagePhase.thinking.pillActivity(nil))
        XCTAssertNil(CallStagePhase.listening.pillActivity(AgentActivity(kind: .tools, at: "")))
        XCTAssertNil(CallStagePhase.speaking.pillActivity(AgentActivity(kind: .agents, at: "")))
    }

    func testAnUnknownActivityKindReadsAsThinking() throws {
        let data = Data(#"{"kind":"dreaming","at":"2026-12-02T10:00:00.000Z"}"#.utf8)
        let activity = try JSONDecoder().decode(AgentActivity.self, from: data)
        XCTAssertEqual(CallStagePhase.thinking.pillText(activity: activity), "Thinking")
    }

    func testVoiceOverHearsWhoDoesWhat() {
        XCTAssertEqual(CallStagePhase.listening.accessibility(agentName: "RVN", activity: nil), "RVN is listening")
        XCTAssertEqual(CallStagePhase.thinking.accessibility(agentName: "RVN", activity: AgentActivity(kind: .memory, at: "")), "RVN is thinking: Checking notes")
        XCTAssertEqual(CallStagePhase.thinking.accessibility(agentName: "RVN", activity: nil), "RVN is thinking")
        XCTAssertEqual(CallStagePhase.speaking.accessibility(agentName: "RVN", activity: nil), "RVN is speaking")
        XCTAssertEqual(CallStagePhase.muted.accessibility(agentName: "RVN", activity: nil), "Your microphone is muted")
        XCTAssertEqual(CallStagePhase.connecting.accessibility(agentName: "RVN", activity: nil), "Connecting to RVN")
    }

    func testEachPhaseHasItsGlyphToneAndLevel() {
        XCTAssertEqual(all.map(\.glyph), [.offline, .connecting, .microphone, .dots, .speaker, .muted, .noMicrophone])
        XCTAssertEqual(all.map(\.tone), [.warn, .quiet, .live, .agent, .agent, .quiet, .alert])
        XCTAssertEqual(all.map(\.levelSource), [.silent, .silent, .microphone, .silent, .playback, .silent, .silent])
    }

    func testTheFigureFollowsThePhaseAndFallsBackToTheIdleArt() {
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", phase: .listening), ["rvn-listening", "rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "RVN", phase: .thinking), ["rvn-thinking", "rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "claude-workers", phase: .speaking), ["claude-workers-speaking", "claude-workers", "claude-workers-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", phase: .muted), ["rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", phase: .noMicrophone), ["rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", phase: .connecting), ["rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", phase: nil), ["rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: "rvn", state: "idle"), ["rvn", "rvn-avatar"])
        XCTAssertEqual(CallArt.figureNames(agentId: " ", phase: .listening), [])
        XCTAssertEqual(all.map(\.artState), [nil, nil, "listening", "thinking", "speaking", nil, nil])
    }

    func testTheTintIsTheBirdsBodyColourOrTheAccent() {
        XCTAssertEqual(CallArt.tint(agentId: "rvn"), 0x3B82F6)
        XCTAssertEqual(CallArt.tint(agentId: "RVN"), 0x3B82F6)
        XCTAssertEqual(CallArt.tint(agentId: "claude-workers"), 0x8B5CF6)
        XCTAssertEqual(CallArt.tint(agentId: "heartbit"), 0xFF5C7A)
        XCTAssertEqual(CallArt.tint(agentId: "recapp"), 0x14B8A6)
        XCTAssertEqual(CallArt.tint(agentId: "chats"), 0xFF9F1C)
        XCTAssertEqual(CallArt.tint(agentId: "yourproblemsuka"), 0x2FBF71)
        XCTAssertEqual(CallArt.tint(agentId: "someone-new"), CallArt.defaultTint)
        XCTAssertEqual(CallArt.defaultTint, 0x5B5BD6)
    }

    func testCaptionsShowTheLatestLineAndTheOtherSidesLastLine() {
        let transcript: [TranscriptLine] = [
            TranscriptLine(who: "agent", text: "Привет, это RVN.", at: "1"),
            TranscriptLine(who: "andrei", text: "Отзывай доступ", at: "2"),
            TranscriptLine(who: "andrei", text: "  Отзывай сейчас, только запиши это в аудит. ", at: "3"),
        ]
        let captions = CallCaptions(transcript: transcript, unspoken: [], agentName: "RVN", linked: true)
        XCTAssertEqual(captions.latest, CallCaption(who: "You", text: "Отзывай сейчас, только запиши это в аудит.", mine: true, heard: true))
        XCTAssertEqual(captions.previous, CallCaption(who: "RVN", text: "Привет, это RVN.", mine: false, heard: true))
        XCTAssertNil(captions.hint)
        XCTAssertEqual(captions.count, 3)
        XCTAssertEqual(captions.accessibility, "RVN: Привет, это RVN.. You: Отзывай сейчас, только запиши это в аудит.")

        var answered = transcript
        answered.append(TranscriptLine(who: "agent", text: "Отозвал.", at: "4"))
        let next = CallCaptions(transcript: answered, unspoken: [3], agentName: "RVN", linked: true)
        XCTAssertEqual(next.latest, CallCaption(who: "RVN", text: "Отозвал. (not heard)", mine: false, heard: false))
        XCTAssertEqual(next.previous?.text, "Отзывай сейчас, только запиши это в аудит.")
        XCTAssertEqual(next.previous?.who, "You")
    }

    func testOneSidedCaptionsHaveNoPreviousLineAndBlankLinesAreSkipped() {
        let transcript: [TranscriptLine] = [
            TranscriptLine(who: "andrei", text: "Алло", at: "1"),
            TranscriptLine(who: "agent", text: "   ", at: "2"),
        ]
        let captions = CallCaptions(transcript: transcript, unspoken: [], agentName: "RVN", linked: true)
        XCTAssertEqual(captions.latest?.text, "Алло")
        XCTAssertNil(captions.previous)
        XCTAssertEqual(captions.accessibility, "You: Алло")
    }

    func testAnEmptyCallGivesAHint() {
        let linked = CallCaptions(transcript: [], unspoken: [], agentName: "RVN", linked: true)
        XCTAssertNil(linked.latest)
        XCTAssertEqual(linked.hint, "Speak any time. You can interrupt.")
        XCTAssertEqual(linked.accessibility, "Speak any time. You can interrupt.")
        let connecting = CallCaptions(transcript: [], unspoken: [], agentName: "RVN", linked: false)
        XCTAssertEqual(connecting.hint, "You can start talking, RVN will catch up")
    }

    func testTheIncomingReasonFallsBackToWantsToTalk() {
        let call = CallView(id: "c1", agentId: "rvn", direction: .outgoing, status: .ringing, reason: "  Показать дизайн ", startedAt: "2026-12-02T10:00:00.000Z")
        XCTAssertEqual(CallReason.of(call), "Показать дизайн")
        var silent = call
        silent.reason = "  "
        XCTAssertEqual(CallReason.of(silent), "Wants to talk")
        silent.reason = nil
        XCTAssertEqual(CallReason.of(silent), "Wants to talk")
    }
}
