import Foundation
import XCTest
@testable import CrewKit

final class AttachmentSendTests: XCTestCase {
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    let photo = Attachment(id: "f1", name: "a.jpg", mime: "image/jpeg", size: 10, width: 4, height: 3)
    let pdf = Attachment(id: "f2", name: "b.pdf", mime: "application/pdf", size: 20)

    func object(_ frame: ClientFrame) -> [String: Any] {
        jsonObject(frame.encoded())
    }

    func json(_ file: Attachment) -> JSONValue {
        ["id": .string(file.id), "name": .string(file.name), "mime": .string(file.mime), "size": .number(Double(file.size))]
    }

    func testFramesCarryAttachmentIdsOnlyWhenThereAreSome() {
        XCTAssertEqual(ClientFrame.send(agentId: "rvn", text: "", clientId: "c1", attachments: ["f1", "f2"]).encoded(), #"{"agentId":"rvn","attachments":["f1","f2"],"clientId":"c1","t":"send","text":""}"#)
        XCTAssertNil(object(.send(agentId: "rvn", text: "hi", clientId: "c1"))["attachments"])
        XCTAssertNil(object(.send(agentId: "rvn", text: "hi", clientId: "c1", replyTo: 3, attachments: []))["attachments"])
        XCTAssertEqual(ClientFrame.send(agentId: "rvn", text: "x", clientId: "c1", replyTo: 3, attachments: ["f1"]).attachments, ["f1"])

        let voice = object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c2", questionId: nil, replyTo: 3, attachments: ["f1"]))
        XCTAssertEqual(voice["attachments"] as? [String], ["f1"])
        XCTAssertEqual(voice["replyTo"] as? Int, 3)
        XCTAssertNil(object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c2", questionId: nil))["attachments"])

        let answer = ClientFrame.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c3", questionId: "q1", replyTo: 3, attachments: ["f1"])
        XCTAssertNil(object(answer)["attachments"])
        XCTAssertEqual(answer.attachments, [])
        XCTAssertEqual(ClientFrame.read(agentId: "rvn").attachments, [])
    }

    func testWithClientIdKeepsAttachments() {
        let send = ClientFrame.send(agentId: "rvn", text: "t", clientId: "old", replyTo: 4, attachments: ["f1", "f2"]).with(clientId: "new")
        XCTAssertEqual(send, .send(agentId: "rvn", text: "t", clientId: "new", replyTo: 4, attachments: ["f1", "f2"]))
        let voice = ClientFrame.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "old", questionId: nil, attachments: ["f2"]).with(clientId: "new")
        XCTAssertEqual(voice, .voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "new", questionId: nil, attachments: ["f2"]))
        XCTAssertEqual(voice.attachments, ["f2"])
    }

    func testOutboxKeepsAttachmentsThroughRetry() throws {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "", attachments: [photo, pdf], now: start)
        XCTAssertEqual(item.attachments, [photo, pdf])
        XCTAssertEqual(item.frame, .send(agentId: "rvn", text: "", clientId: item.clientId, attachments: ["f1", "f2"]))
        outbox.markSent([item.clientId], now: start)
        outbox.ack(clientId: item.clientId, error: "An attachment wasn’t found. Attach it again.", answered: false, now: start)
        let retried = try XCTUnwrap(outbox.retry(clientId: item.clientId, now: start))
        XCTAssertNotEqual(retried.clientId, item.clientId)
        XCTAssertEqual(retried.attachments, [photo, pdf])
        XCTAssertEqual(retried.frame, .send(agentId: "rvn", text: "", clientId: retried.clientId, attachments: ["f1", "f2"]))

        outbox.markSent([retried.clientId], now: start)
        outbox.tick(now: start.addingTimeInterval(60))
        let again = try XCTUnwrap(outbox.retry(clientId: retried.clientId, now: start.addingTimeInterval(61)))
        XCTAssertEqual(again.clientId, retried.clientId)
        XCTAssertEqual(again.frame.attachments, ["f1", "f2"])

        let plain = outbox.addText(agentId: "rvn", text: "hi", now: start)
        XCTAssertEqual(plain.attachments, [])
        XCTAssertEqual(plain.frame.attachments, [])
    }

    func testVoiceCarriesAttachmentsExceptAsAnAnswer() {
        var outbox = Outbox()
        let voice = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: nil, replyToId: 5, attachments: [pdf], now: start)
        XCTAssertEqual(voice.attachments, [pdf])
        XCTAssertEqual(voice.frame, .voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: voice.clientId, questionId: nil, replyTo: 5, attachments: ["f2"]))
        let answer = outbox.addVoice(agentId: "rvn", mime: "audio/wav", data: Data([1]), questionId: "q1", attachments: [pdf], now: start)
        XCTAssertEqual(answer.attachments, [])
        XCTAssertEqual(answer.frame.attachments, [])
        XCTAssertNil(object(answer.frame)["attachments"])
    }

    func testSettleWithoutClientIdComparesAttachmentIds() {
        var outbox = Outbox()
        let item = outbox.addText(agentId: "rvn", text: "Смотри", attachments: [photo], now: start)
        let other = Message(id: 30, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "Смотри", "via": "text", "attachments": [json(pdf)]], createdAt: "")
        outbox.settle(with: [other])
        XCTAssertNotNil(outbox.item(item.clientId))
        let none = Message(id: 31, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "Смотри", "via": "text"], createdAt: "")
        outbox.settle(with: [none])
        XCTAssertNotNil(outbox.item(item.clientId))
        let same = Message(id: 32, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "Смотри", "via": "text", "attachments": [json(photo)]], createdAt: "")
        outbox.settle(with: [same])
        XCTAssertNil(outbox.item(item.clientId))

        let bare = outbox.addText(agentId: "rvn", text: "", attachments: [photo, pdf], now: start)
        let noText = Message(id: 33, agentId: "rvn", role: .andrei, kind: .text, body: ["via": "text", "attachments": [json(photo), json(pdf)]], createdAt: "")
        outbox.settle(with: [noText])
        XCTAssertNil(outbox.item(bare.clientId))

        let plain = outbox.addText(agentId: "rvn", text: "ok", now: start)
        let withFiles = Message(id: 34, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "ok", "via": "text", "attachments": [json(photo)]], createdAt: "")
        outbox.settle(with: [withFiles])
        XCTAssertNil(outbox.item(plain.clientId))

        let byId = outbox.addText(agentId: "rvn", text: "x", attachments: [photo], now: start)
        let echoed = Message(id: 35, agentId: "rvn", role: .andrei, kind: .text, body: ["text": "x", "clientId": .string(byId.clientId)], createdAt: "")
        outbox.settle(with: [echoed])
        XCTAssertNil(outbox.item(byId.clientId))
    }

    func testConnectionTransmitsAttachmentIds() async throws {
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
        let files = [photo, pdf]
        let clientId = await connection.sendText(agentId: "rvn", text: "", attachments: files)
        let voiceId = await connection.sendVoice(agentId: "rvn", mime: "audio/wav", data: Data([1, 2]), attachments: [pdf])
        let answerId = await connection.sendVoice(agentId: "rvn", mime: "audio/wav", data: Data([3]), questionId: "q1", attachments: [pdf])
        let plainId = await connection.sendText(agentId: "rvn", text: "plain")
        let sent = await eventually { (pool.transports.first?.sentTypes ?? []).filter { $0 == "send" || $0 == "voice.message" }.count == 4 }
        XCTAssertTrue(sent)
        let frames = (pool.transports.first?.sentTexts ?? []).map(jsonObject)
        let send = try XCTUnwrap(frames.first { $0["clientId"] as? String == clientId })
        XCTAssertEqual(send["attachments"] as? [String], ["f1", "f2"])
        XCTAssertEqual(send["text"] as? String, "")
        let voice = try XCTUnwrap(frames.first { $0["clientId"] as? String == voiceId })
        XCTAssertEqual(voice["attachments"] as? [String], ["f2"])
        let answer = try XCTUnwrap(frames.first { $0["clientId"] as? String == answerId })
        XCTAssertNil(answer["attachments"])
        let plain = try XCTUnwrap(frames.first { $0["clientId"] as? String == plainId })
        XCTAssertNil(plain["attachments"])
        let outbox = await connection.outbox
        XCTAssertEqual(outbox.item(clientId)?.attachments, files)
        await connection.stop()
    }
}
