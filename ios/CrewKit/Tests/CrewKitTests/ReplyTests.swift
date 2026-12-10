import Foundation
import XCTest
@testable import CrewKit

final class ReplyTests: XCTestCase {
    func object(_ frame: ClientFrame) -> [String: Any] {
        jsonObject(frame.encoded())
    }

    func testSendAndVoiceFramesCarryReplyTo() {
        let send = object(.send(agentId: "rvn", text: "Да", clientId: "c1", replyTo: 9))
        XCTAssertEqual(send["t"] as? String, "send")
        XCTAssertEqual(send["replyTo"] as? Int, 9)
        XCTAssertEqual(ClientFrame.send(agentId: "rvn", text: "Да", clientId: "c1", replyTo: 9).encoded(), #"{"agentId":"rvn","clientId":"c1","replyTo":9,"t":"send","text":"Да"}"#)
        XCTAssertNil(object(.send(agentId: "rvn", text: "Да", clientId: "c1"))["replyTo"])

        let voice = object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c2", questionId: nil, replyTo: 1))
        XCTAssertEqual(voice["t"] as? String, "voice.message")
        XCTAssertEqual(voice["replyTo"] as? Int, 1)
        let voiceAnswer = object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c3", questionId: "q1", replyTo: 1))
        XCTAssertEqual(voiceAnswer["questionId"] as? String, "q1")
        XCTAssertNil(voiceAnswer["replyTo"])
    }

    func testWithClientIdKeepsReplyTo() {
        let frame = ClientFrame.send(agentId: "rvn", text: "t", clientId: "old", replyTo: 4).with(clientId: "new")
        XCTAssertEqual(frame, .send(agentId: "rvn", text: "t", clientId: "new", replyTo: 4))
        XCTAssertEqual(frame.replyTo, 4)
        let voice = ClientFrame.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "old", questionId: nil, replyTo: 5).with(clientId: "new")
        XCTAssertEqual(voice.replyTo, 5)
        XCTAssertEqual(voice.clientId, "new")
        XCTAssertNil(ClientFrame.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "x", questionId: "q1", replyTo: 5).replyTo)
    }

    func testQuoteMatchesTheServerSnapshotOfTheOriginal() throws {
        let original = try Fixture.message("message-agent-markdown.json")
        let reply = try Fixture.message("message-andrei-reply.json")
        let fromServer = try XCTUnwrap(reply.replyTo)
        let local = try XCTUnwrap(ReplyRef.of(original))
        XCTAssertEqual(local, fromServer)
        XCTAssertEqual(fromServer.id, original.id)
        XCTAssertEqual(fromServer.role, .agent)
        XCTAssertFalse(fromServer.isVoice)
        XCTAssertEqual(fromServer.author(agentName: "RVN"), "RVN")
        XCTAssertEqual(fromServer.composerTitle(agentName: "RVN"), "Reply to RVN")
    }

    func testVoiceReplyAndOwnMessageQuote() throws {
        let voice = try Fixture.message("message-voice-reply.json")
        XCTAssertTrue(voice.isVoice)
        let ref = try XCTUnwrap(voice.replyTo)
        XCTAssertEqual(ref.role, .andrei)
        XCTAssertEqual(ref.text, "Привет! Как дела с выгрузкой?")
        XCTAssertEqual(ref.author(agentName: "RVN"), "You")
        XCTAssertEqual(ref.composerTitle(agentName: "RVN"), "Reply to yourself")
        let own = try Fixture.message("message-andrei-text.json")
        XCTAssertEqual(ReplyRef.of(own), ReplyRef(id: own.id, role: .andrei, text: "Привет! Как дела с выгрузкой?"))
        let target = try XCTUnwrap(ReplyRef.of(try Fixture.message("message-voice-result.json")))
        XCTAssertTrue(target.isVoice)
        XCTAssertNil(try Fixture.message("message-andrei-text.json").replyTo)
    }

    func testOnlyTextBubblesAreReplyTargets() throws {
        XCTAssertNil(ReplyRef.of(try Fixture.message("message-question-open.json")))
        XCTAssertNil(ReplyRef.of(try Fixture.message("message-call.json")))
        XCTAssertNil(ReplyRef.of(try Fixture.message("message-notice.json")))
        XCTAssertNil(ReplyRef.of(Message(id: 3, agentId: "rvn", role: .agent, kind: .text, body: ["text": "  **  "], createdAt: "")))
        XCTAssertTrue(try Fixture.message("message-agent-text.json").canBeReplyTarget)
    }

    func testQuoteIsCutAt280Characters() {
        let long = String(repeating: "слово ", count: 100)
        let ref = ReplyRef.of(Message(id: 7, agentId: "rvn", role: .agent, kind: .text, body: ["text": .string(long)], createdAt: ""))
        XCTAssertEqual(ref?.text.count, 280)
        XCTAssertEqual(ref?.text.hasSuffix("…"), true)
        XCTAssertEqual(PlainText.truncate("abc", to: 3), "abc")
        XCTAssertEqual(PlainText.truncate("ab cd", to: 4), "ab…")
    }

    func testReturnKeyIsOneTypedLineBreak() {
        XCTAssertEqual(ReturnKey.typed(old: "Привет", new: "Привет\n"), "Привет")
        XCTAssertEqual(ReturnKey.typed(old: "one two", new: "one\n two"), "one two")
        XCTAssertEqual(ReturnKey.typed(old: "", new: "\n"), "")
        XCTAssertEqual(ReturnKey.typed(old: "a\n", new: "a\n\n"), "a\n")
        XCTAssertNil(ReturnKey.typed(old: "one", new: "one!"))
        XCTAssertNil(ReturnKey.typed(old: "one", new: "one\ntwo"))
        XCTAssertNil(ReturnKey.typed(old: "one\n", new: "one"))
        XCTAssertNil(ReturnKey.typed(old: "one", new: "on\n"))
    }

    func testTargetsAndDraftsAreKeptPerAgent() throws {
        var targets = ReplyTargets()
        XCTAssertTrue(targets.set(try Fixture.message("message-agent-text.json")))
        XCTAssertFalse(targets.set(try Fixture.message("message-question-open.json")))
        targets.set(Message(id: 50, agentId: "heartbit", role: .andrei, kind: .text, body: ["text": "мой"], createdAt: ""))
        XCTAssertEqual(targets.reply(for: "rvn")?.id, 3)
        XCTAssertEqual(targets.reply(for: "heartbit")?.id, 50)
        targets.clear(agentId: "rvn")
        XCTAssertNil(targets.reply(for: "rvn"))
        XCTAssertEqual(targets.reply(for: "heartbit")?.id, 50)

        let asked: Int? = targets.request(for: "heartbit")
        let before: ReplyTargets = targets
        targets.set(Message(id: 50, agentId: "heartbit", role: .andrei, kind: .text, body: ["text": "мой"], createdAt: ""))
        XCTAssertEqual(targets.reply(for: "heartbit")?.id, 50)
        XCTAssertNotEqual(targets.request(for: "heartbit"), asked)
        XCTAssertNotEqual(targets, before)
        XCTAssertEqual(targets.request(for: "rvn"), 1)
        XCTAssertNil(targets.request(for: "recapp"))

        var drafts = ComposerDrafts()
        drafts.set("черновик", for: "rvn")
        drafts.set("другой", for: "heartbit")
        XCTAssertEqual(drafts.text(for: "rvn"), "черновик")
        XCTAssertEqual(drafts.text(for: "heartbit"), "другой")
        drafts.set("", for: "rvn")
        XCTAssertEqual(drafts.text(for: "rvn"), "")
        XCTAssertEqual(drafts.text(for: "recapp"), "")
    }

    func testANewSendWithTheTargetClearsIt() throws {
        var targets = ReplyTargets()
        targets.set(try Fixture.message("message-agent-text.json"))
        targets.set(Message(id: 50, agentId: "heartbit", role: .agent, kind: .text, body: ["text": "x"], createdAt: ""))
        var outbox = Outbox()
        var seen = SeenOutbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        outbox.addText(agentId: "rvn", text: "plain", now: start)
        targets.clearSent(seen.fresh(outbox.items))
        XCTAssertEqual(targets.reply(for: "rvn")?.id, 3)
        outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: nil, replyToId: 3, now: start)
        targets.clearSent(seen.fresh(outbox.items))
        XCTAssertNil(targets.reply(for: "rvn"))
        XCTAssertEqual(targets.reply(for: "heartbit")?.id, 50)
        targets.set(try Fixture.message("message-agent-text.json"))
        targets.clearSent(seen.fresh(outbox.items))
        XCTAssertEqual(targets.reply(for: "rvn")?.id, 3)
    }

    func testOutboxKeepsTheQuoteForThePendingBubbleAndRetry() throws {
        let original = try Fixture.message("message-agent-text.json")
        let ref = try XCTUnwrap(ReplyRef.of(original))
        var outbox = Outbox()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let item = outbox.addText(agentId: "rvn", text: "Да", replyTo: ref, now: start)
        XCTAssertEqual(item.replyTo, ref)
        XCTAssertEqual(item.frame.replyTo, original.id)
        outbox.markSent([item.clientId], now: start)
        outbox.ack(clientId: item.clientId, error: "agent is busy", answered: false, now: start)
        let retried = try XCTUnwrap(outbox.retry(clientId: item.clientId, now: start))
        XCTAssertNotEqual(retried.clientId, item.clientId)
        XCTAssertEqual(retried.replyTo, ref)
        XCTAssertEqual(retried.frame, .send(agentId: "rvn", text: "Да", clientId: retried.clientId, replyTo: original.id))

        let answer = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: "q1", replyTo: ref, now: start)
        XCTAssertNil(answer.replyTo)
        XCTAssertNil(answer.frame.replyTo)
    }

    func testConnectionSendsReplyToAndResolvesTheQuote() async throws {
        let snapshot = try Fixture.text("snapshot-full.json")
        let pool = TransportPool { transport in
            transport.deliver(text: snapshot)
        }
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        let loaded = await connection.state.messages(for: "rvn")
        let target = try XCTUnwrap(loaded.first { $0.role == .agent && $0.kind == .text })
        let clientId = await connection.sendText(agentId: "rvn", text: "Да", replyTo: target.id)
        let voiceId = await connection.sendVoice(agentId: "rvn", mime: "audio/wav", data: Data([1, 2]), replyTo: 9999)
        let sent = await eventually { (pool.transports.first?.sentTypes ?? []).filter { $0 == "send" || $0 == "voice.message" }.count == 2 }
        XCTAssertTrue(sent)
        let frames = (pool.transports.first?.sentTexts ?? []).map(jsonObject)
        let send = try XCTUnwrap(frames.first { $0["clientId"] as? String == clientId })
        XCTAssertEqual(send["replyTo"] as? Int, target.id)
        let voice = try XCTUnwrap(frames.first { $0["clientId"] as? String == voiceId })
        XCTAssertEqual(voice["replyTo"] as? Int, 9999)
        let outbox = await connection.outbox
        XCTAssertEqual(outbox.item(clientId)?.replyTo, ReplyRef.of(target))
        XCTAssertNil(outbox.item(voiceId)?.replyTo)
        await connection.stop()
    }
}
