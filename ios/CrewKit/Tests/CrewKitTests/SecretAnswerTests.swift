import Foundation
import XCTest
@testable import CrewKit

final class SecretAnswerTests: XCTestCase {
    let value = "fake-test-value-Qz7v"

    func settings(secretTimeout: TimeInterval = 5) -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        settings.secretTimeout = secretTimeout
        return settings
    }

    func openConnection(secretTimeout: TimeInterval = 5) async throws -> (CrewConnection, TransportPool) {
        let snapshot = try Fixture.text("snapshot-extra.json")
        let pool = TransportPool { transport in
            transport.deliver(text: snapshot)
        }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings(secretTimeout: secretTimeout), factory: { pool.make($0) })
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        return (connection, pool)
    }

    func secretFrames(_ transport: FakeTransport?) -> [[String: Any]] {
        (transport?.sentTexts ?? []).map(jsonObject).filter { $0["t"] as? String == "secret.answer" }
    }

    func sentNonce(_ pool: TransportPool, count: Int = 1) async -> String? {
        let sent = await eventually { self.secretFrames(pool.transports.last).count >= count }
        guard sent else { return nil }
        return secretFrames(pool.transports.last).last?["nonce"] as? String
    }

    func testSaveAndDeclineFrameShapes() {
        let save = jsonObject(ClientFrame.secretAnswer(agentId: "rvn", messageId: 20, answer: .save(SecretValue(value)), nonce: "n1").encoded())
        XCTAssertEqual(save["t"] as? String, "secret.answer")
        XCTAssertEqual(save["agentId"] as? String, "rvn")
        XCTAssertEqual(save["messageId"] as? Int, 20)
        XCTAssertEqual(save["answer"] as? String, "save")
        XCTAssertEqual(save["secret"] as? String, value)
        XCTAssertEqual(save["nonce"] as? String, "n1")
        XCTAssertNil(save["clientId"])
        XCTAssertEqual(Set(save.keys), ["t", "agentId", "messageId", "answer", "secret", "nonce"])
        XCTAssertTrue(ClientFrame.secretAnswer(agentId: "rvn", messageId: 20, answer: .save(SecretValue(value)), nonce: "n1").encoded().contains(#""messageId":20,"#))

        let decline = jsonObject(ClientFrame.secretAnswer(agentId: "rvn", messageId: 21, answer: .decline, nonce: "n2").encoded())
        XCTAssertEqual(decline["answer"] as? String, "decline")
        XCTAssertNil(decline["secret"])
        XCTAssertEqual(Set(decline.keys), ["t", "agentId", "messageId", "answer", "nonce"])
        XCTAssertNil(ClientFrame.secretAnswer(agentId: "rvn", messageId: 21, answer: .decline, nonce: "n2").clientId)
    }

    func testTheValueNeverShowsInDescriptions() {
        let frame = ClientFrame.secretAnswer(agentId: "rvn", messageId: 20, answer: .save(SecretValue(value)), nonce: "n1")
        var dumped = ""
        dump(frame, to: &dumped)
        XCTAssertFalse(dumped.contains(value))
        XCTAssertFalse(String(describing: frame).contains(value))
        XCTAssertFalse(String(reflecting: frame).contains(value))
        XCTAssertFalse("\(SecretValue(value))".contains(value))
        XCTAssertEqual(ClientFrame.secretAnswer(agentId: "rvn", messageId: 20, answer: .save(SecretValue(value)), nonce: "n1").with(clientId: "c1"), frame)
    }

    func testResultFrameDecodes() {
        XCTAssertEqual(ServerFrame.decode(#"{"t":"secret.result","nonce":"n1","messageId":20,"ok":true}"#), .secretResult(nonce: "n1", messageId: 20, ok: true, error: nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"secret.result","nonce":"n1","messageId":20,"ok":false,"error":"This secret request was already answered."}"#), .secretResult(nonce: "n1", messageId: 20, ok: false, error: "This secret request was already answered."))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"secret.result","nonce":"n1","ok":"yes","error":""}"#), .secretResult(nonce: "n1", messageId: nil, ok: false, error: nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"secret.result","messageId":20,"ok":true}"#), .unknown(type: "secret.result"))
        XCTAssertEqual(ServerFrame.secretResult(nonce: "n", messageId: 1, ok: true, error: nil).type, "secret.result")
    }

    func testSavesWithAFreshNonceAndIgnoresOtherNonces() async throws {
        let (connection, pool) = try await openConnection()
        let events = Task { () -> [CrewEvent] in
            var seen: [CrewEvent] = []
            for await event in connection.events {
                seen.append(event)
                if case .frame(.banner) = event { return seen }
            }
            return seen
        }
        async let result = connection.answerSecret(agentId: "rvn", messageId: 20, save: true, secret: value)
        let nonceSent = await sentNonce(pool)
        let nonce = try XCTUnwrap(nonceSent)
        XCTAssertEqual(nonce.count, 24)
        let frame = try XCTUnwrap(secretFrames(pool.transports.last).first)
        XCTAssertEqual(frame["agentId"] as? String, "rvn")
        XCTAssertEqual(frame["messageId"] as? Int, 20)
        XCTAssertEqual(frame["answer"] as? String, "save")
        XCTAssertEqual(frame["secret"] as? String, value)
        let transport = try XCTUnwrap(pool.transports.last)
        transport.deliver(text: #"{"t":"secret.result","nonce":"someone-else","messageId":20,"ok":false,"error":"Not yours."}"#)
        transport.deliver(text: #"{"t":"ping"}"#)
        let ponged = await eventually { transport.sentTypes.contains("pong") }
        XCTAssertTrue(ponged)
        transport.deliver(text: #"{"t":"secret.result","nonce":"\#(nonce)","messageId":20,"ok":true}"#)
        let outcome = await result
        XCTAssertEqual(outcome, .ok)
        XCTAssertTrue(outcome.isOK)
        XCTAssertNil(outcome.error)
        transport.deliver(text: #"{"t":"banner","level":"info","text":""}"#)
        let seen = await events.value
        XCTAssertFalse(seen.contains { event in
            if case .frame(.secretResult) = event { return true }
            return false
        })
        XCTAssertEqual(secretFrames(transport).count, 1)

        async let second = connection.answerSecret(agentId: "rvn", messageId: 20, save: false)
        let otherSent = await sentNonce(pool, count: 2)
        let other = try XCTUnwrap(otherSent)
        XCTAssertNotEqual(other, nonce)
        let declineFrame = try XCTUnwrap(secretFrames(transport).last)
        XCTAssertEqual(declineFrame["answer"] as? String, "decline")
        XCTAssertNil(declineFrame["secret"])
        transport.deliver(text: #"{"t":"secret.result","nonce":"\#(other)","messageId":20,"ok":false,"error":"This secret request was already answered."}"#)
        let refused = await second
        XCTAssertEqual(refused, .rejected("This secret request was already answered."))
        XCTAssertEqual(refused.error, "This secret request was already answered.")

        async let third = connection.answerSecret(agentId: "rvn", messageId: 20, save: false)
        let bareSent = await sentNonce(pool, count: 3)
        let bare = try XCTUnwrap(bareSent)
        transport.deliver(text: #"{"t":"secret.result","nonce":"\#(bare)","messageId":20,"ok":false}"#)
        let plain = await third
        XCTAssertEqual(plain, .rejected(SecretResult.notSaved))
        await connection.stop()
    }

    func testOfflineFailsAtOnceAndNothingIsSentLater() async throws {
        let snapshot = try Fixture.text("snapshot-extra.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings(), factory: { pool.make($0) })
        let outcome = await connection.answerSecret(agentId: "rvn", messageId: 20, save: true, secret: value)
        XCTAssertEqual(outcome, .offline)
        XCTAssertEqual(outcome.error, "No connection to Crew. Try again when it is back.")
        let outboxEmpty = await connection.outbox.items.isEmpty
        XCTAssertTrue(outboxEmpty)
        await connection.start()
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        let transport = try XCTUnwrap(pool.transports.last)
        transport.deliver(text: #"{"t":"ping"}"#)
        let ponged = await eventually { transport.sentTypes.contains("pong") }
        XCTAssertTrue(ponged)
        XCTAssertTrue(secretFrames(transport).isEmpty)
        XCTAssertFalse(transport.sentTexts.contains { $0.contains(value) })
        await connection.stop()
    }

    func testTimesOutWithoutAResult() async throws {
        let (connection, pool) = try await openConnection(secretTimeout: 0.2)
        let started = Date()
        let outcome = await connection.answerSecret(agentId: "rvn", messageId: 20, save: true, secret: value)
        XCTAssertEqual(outcome, .timedOut)
        XCTAssertEqual(outcome.error, "No answer from Crew. Check the card or T3.")
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(started), 0.19)
        let nonce = try XCTUnwrap(secretFrames(pool.transports.last).first?["nonce"] as? String)
        pool.transports.last?.deliver(text: #"{"t":"secret.result","nonce":"\#(nonce)","messageId":20,"ok":true}"#)
        XCTAssertEqual(ConnectionSettings().secretTimeout, 20)
        await connection.stop()
    }

    func testDroppedConnectionEndsTheWaitAndIsNeverResent() async throws {
        let (connection, pool) = try await openConnection()
        async let result = connection.answerSecret(agentId: "rvn", messageId: 20, save: true, secret: value)
        let sent = await sentNonce(pool)
        XCTAssertNotNil(sent)
        let first = try XCTUnwrap(pool.transports.last)
        first.close()
        let outcome = await result
        XCTAssertEqual(outcome, .dropped)
        XCTAssertEqual(outcome.error, "The connection dropped. Check the card or T3.")
        let reconnected = await eventually { pool.transports.count >= 2 }
        XCTAssertTrue(reconnected)
        let second = try XCTUnwrap(pool.transports.last)
        let open = await eventually { await connection.state.connection == .open }
        XCTAssertTrue(open)
        second.deliver(text: #"{"t":"ping"}"#)
        let ponged = await eventually { second.sentTypes.contains("pong") }
        XCTAssertTrue(ponged)
        XCTAssertTrue(secretFrames(second).isEmpty)
        XCTAssertFalse(second.sentTexts.contains { $0.contains(value) })
        await connection.stop()
    }

    func testNothingAboutTheValueIsKept() async throws {
        let (connection, pool) = try await openConnection()
        let snapshots = Task { () -> [CrewSnapshot] in
            var seen: [CrewSnapshot] = []
            for await event in connection.events {
                if case .changed(let snapshot) = event { seen.append(snapshot) }
                if case .frame(.banner) = event { return seen }
            }
            return seen
        }
        async let result = connection.answerSecret(agentId: "rvn", messageId: 20, save: true, secret: value)
        let nonceSent = await sentNonce(pool)
        let nonce = try XCTUnwrap(nonceSent)
        let transport = try XCTUnwrap(pool.transports.last)
        let duringOutbox = await connection.outbox
        XCTAssertTrue(duringOutbox.items.isEmpty)
        XCTAssertFalse(String(describing: duringOutbox).contains(value))
        transport.deliver(text: #"{"t":"secret.result","nonce":"\#(nonce)","messageId":20,"ok":true}"#)
        let outcome = await result
        XCTAssertEqual(outcome, .ok)
        transport.deliver(text: #"{"t":"banner","level":"info","text":""}"#)
        let published = await snapshots.value
        XCTAssertFalse(published.isEmpty)
        for snapshot in published {
            XCTAssertTrue(snapshot.outbox.isEmpty)
            XCTAssertFalse(String(describing: snapshot).contains(value))
        }

        let state = await connection.state
        let outbox = await connection.outbox
        let current = await connection.snapshot
        XCTAssertTrue(outbox.items.isEmpty)
        XCTAssertFalse(String(describing: state).contains(value))
        XCTAssertFalse(String(describing: outbox).contains(value))
        XCTAssertFalse(String(describing: current).contains(value))
        var dumped = ""
        dump(current, to: &dumped)
        XCTAssertFalse(dumped.contains(value))
        let encoded = String(decoding: try SnapshotStore.encode(CachedCrew(state: state, server: "ws://test/ws")), as: UTF8.self)
        XCTAssertFalse(encoded.contains(value))
        XCTAssertFalse(encoded.contains(nonce))

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("crewkit-secret-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SnapshotStore(directory: directory)
        try store.save(state, server: "ws://test/ws")
        let saved = try String(contentsOf: store.url, encoding: .utf8)
        XCTAssertFalse(saved.contains(value))
        XCTAssertEqual(secretFrames(transport).count, 1)
        await connection.stop()
    }

    func testSecretCardTextsAndTheListPreview() throws {
        let card = try XCTUnwrap(try Fixture.message("message-secret.json").secret)
        XCTAssertEqual(card.title, "GitHub token")
        XCTAssertEqual(card.fromKind, "sub-agent")
        XCTAssertEqual(card.fromLine, "Sub-agent · vw-311 · Fix the login form")
        XCTAssertEqual(card.placeholderText, "ghp_…")
        XCTAssertEqual(card.host, "github.com")
        XCTAssertEqual(card.summary, "Needs a secret: GitHub token")

        func secret(_ id: Int, _ body: JSONValue) -> Message {
            Message(id: id, agentId: "rvn", role: .agent, kind: .secret, body: body, createdAt: "2026-12-02T09:20:00.000Z")
        }
        let bare = try XCTUnwrap(secret(30, ["status": "pending", "label": "  ", "placeholder": " ", "from": ["kind": "agent", "title": "RVN"]]).secret)
        XCTAssertEqual(bare.title, "Secret")
        XCTAssertNil(bare.fromLine)
        XCTAssertEqual(bare.placeholderText, "Paste the secret")
        XCTAssertNil(bare.host)
        XCTAssertEqual(bare.summary, "Needs a secret")
        let linked = try XCTUnwrap(secret(31, ["status": "saved", "label": "API key", "from": ["kind": "linked", "title": "Night job"]]).secret)
        XCTAssertEqual(linked.fromLine, "Linked thread · Night job")
        XCTAssertEqual(linked.summary, "API key · Saved securely and kept private")
        XCTAssertEqual(try XCTUnwrap(secret(32, ["status": "declined", "from": ["kind": "sub-agent", "title": " "]]).secret).fromLine, "Sub-agent")
        XCTAssertEqual(try XCTUnwrap(secret(33, ["status": "cancelled", "label": "Key"]).secret).summary, "Key · Request ended")

        XCTAssertFalse(SecretCard.canSave(""))
        XCTAssertFalse(SecretCard.canSave(" \n\t "))
        XCTAssertTrue(SecretCard.canSave(" x "))

        var state = CrewState()
        state.apply(.snapshot(agents: [AgentView(id: "rvn", name: "RVN", status: .waitingForYou, attention: 1)], messages: ["rvn": [
            secret(20, ["status": "pending", "label": "GitHub token"]),
            Message(id: 21, agentId: "rvn", role: .agent, kind: .text, body: ["text": "Waiting for the token"], createdAt: "2026-12-02T09:21:00.000Z"),
        ]]))
        let row = try XCTUnwrap(state.agentRows().first)
        XCTAssertEqual(row.preview, "Needs a secret: GitHub token")
        XCTAssertEqual(row.counter, 1)
        XCTAssertTrue(row.counterIsAttention)

        state.upsert(secret(20, ["status": "saved", "label": "GitHub token"]))
        XCTAssertEqual(state.agentRows().first?.preview, "Waiting for the token")
        state.upsert(Message(id: 22, agentId: "rvn", role: .agent, kind: .secret, body: ["status": "declined", "label": "Key"], createdAt: "2026-12-02T09:22:00.000Z"))
        XCTAssertEqual(state.agentRows().first?.preview, "Key · Declined")
    }
}
