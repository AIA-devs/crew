import Foundation
import XCTest
@testable import CrewKit

final class CallTransferTests: XCTestCase {
    let mac = CallEnvironment(name: "Mac", url: "https://mac.example.test:8443")

    func leg(_ json: String) throws -> CallView {
        guard case .call(let call) = ServerFrame.decode(#"{"t":"call","call":\#(json)}"#) else {
            throw NSError(domain: "CallTransferTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "not a call frame"])
        }
        return call
    }

    func message(_ body: String) throws -> CallView {
        let text = #"{"t":"message","message":{"id":9,"agentId":"eth","role":"system","kind":"call","body":\#(body),"createdAt":"2026-12-17T10:00:05.000Z"}}"#
        guard case .message(let message) = ServerFrame.decode(text), let call = message.call else {
            throw NSError(domain: "CallTransferTests", code: 2, userInfo: [NSLocalizedDescriptionKey: "not a call message"])
        }
        return call
    }

    func testACallFrameSaysWhoHandedTheLegOver() throws {
        let next = try leg(#"{"id":"c8","agentId":"eth","direction":"in","status":"active","reason":null,"startedAt":"2026-12-17T10:00:05.000Z","endedAt":null,"transcript":[],"from":{"agentId":"rvn","name":"Raven","callId":"c7","note":"He asks about the deploy"}}"#)
        XCTAssertEqual(next.from, CallOrigin(agentId: "rvn", name: "Raven", callId: "c7", note: "He asks about the deploy"))
        XCTAssertEqual(next.from?.peer, CallPeer(agentId: "rvn", name: "Raven", callId: "c7"))
        XCTAssertNil(next.to)
        let arrived = try leg(#"{"id":"c9","agentId":"front","direction":"in","status":"active","startedAt":"2026-12-17T10:00:05.000Z","transcript":[],"from":{"agentId":"rvn","name":"Raven","environment":{"name":"Mac","url":"https://mac.example.test:8443"},"note":null}}"#)
        XCTAssertEqual(arrived.from, CallOrigin(agentId: "rvn", name: "Raven", environment: mac))
        XCTAssertNil(arrived.from?.callId)
        XCTAssertNil(arrived.from?.note)
    }

    func testAnEndedLegSaysWhereTheCallWent() throws {
        let local = try leg(#"{"id":"c7","agentId":"rvn","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","endedAt":"2026-12-17T10:00:06.000Z","transcript":[],"to":{"agentId":"eth","name":"Ethflow","callId":"c8"}}"#)
        XCTAssertEqual(local.to, CallPeer(agentId: "eth", name: "Ethflow", callId: "c8"))
        XCTAssertNil(local.from)
        let remote = try leg(#"{"id":"c7","agentId":"rvn","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","transcript":[],"to":{"agentId":"front","name":"Global","environment":{"name":"Mac","url":"https://mac.example.test:8443"},"ticket":"c9"}}"#)
        XCTAssertEqual(remote.to, CallPeer(agentId: "front", name: "Global", environment: mac, ticket: "c9"))
        XCTAssertNil(remote.to?.callId)
        XCTAssertEqual(remote.to?.environment?.url, "https://mac.example.test:8443")
    }

    func testACallWithoutATransferHasNeitherAndABrokenPeerIsLeftOut() throws {
        let plain = try leg(#"{"id":"c7","agentId":"rvn","direction":"in","status":"active","startedAt":"2026-12-17T10:00:00.000Z","transcript":[]}"#)
        XCTAssertNil(plain.from)
        XCTAssertNil(plain.to)
        let broken = try leg(#"{"id":"c7","agentId":"rvn","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","transcript":[],"from":"rvn","to":{"name":"Ethflow","callId":"c8"}}"#)
        XCTAssertEqual(broken.status, .ended)
        XCTAssertNil(broken.from)
        XCTAssertNil(broken.to)
        let nameless = try leg(#"{"id":"c7","agentId":"rvn","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","transcript":[],"to":{"agentId":"eth","callId":"c8","environment":{"url":7}}}"#)
        XCTAssertEqual(nameless.to, CallPeer(agentId: "eth", name: "", callId: "c8"))
    }

    func testACallMessageCarriesThemInItsBody() throws {
        let next = try message(#"{"callId":"c8","direction":"in","status":"active","startedAt":"2026-12-17T10:00:05.000Z","transcript":[],"from":{"agentId":"rvn","name":"Raven","callId":"c7","note":"He asks about the deploy"}}"#)
        XCTAssertEqual(next.id, "c8")
        XCTAssertEqual(next.agentId, "eth")
        XCTAssertEqual(next.from, CallOrigin(agentId: "rvn", name: "Raven", callId: "c7", note: "He asks about the deploy"))
        XCTAssertNil(next.to)
        let gone = try message(#"{"callId":"c7","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","transcript":[],"to":{"agentId":"front","name":"Global","environment":{"name":"Mac","url":"https://mac.example.test:8443"},"ticket":"c9"}}"#)
        XCTAssertEqual(gone.to, CallPeer(agentId: "front", name: "Global", environment: mac, ticket: "c9"))
        let plain = try message(#"{"callId":"c7","direction":"in","status":"ended","startedAt":"2026-12-17T10:00:00.000Z","transcript":[],"from":null,"to":{"name":"x"}}"#)
        XCTAssertNil(plain.from)
        XCTAssertNil(plain.to)
    }

    func testTheFrameAndTheMessageGiveTheSameCall() throws {
        let fields = #""direction":"in","status":"ended","reason":null,"startedAt":"2026-12-17T10:00:00.000Z","endedAt":"2026-12-17T10:00:06.000Z","transcript":[{"who":"andrei","text":"Hi","at":"2026-12-17T10:00:01.000Z"}],"from":{"agentId":"hb","name":"HeartBit","callId":"c6","note":null},"to":{"agentId":"eth","name":"Ethflow","callId":"c8"}"#
        let frame = try leg("{\"id\":\"c7\",\"agentId\":\"eth\",\(fields)}")
        let body = try message("{\"callId\":\"c7\",\(fields)}")
        XCTAssertEqual(frame, body)
        let coded = try JSONDecoder().decode(CallView.self, from: JSONEncoder().encode(frame))
        XCTAssertEqual(coded, frame)
    }

    func testCallStartNamesTheTicketOnlyWhenThereIsOne() {
        XCTAssertEqual(ClientFrame.callStart(agentId: "rvn", clientId: "k1").encoded(), #"{"agentId":"rvn","clientId":"k1","meeting":true,"t":"call.start"}"#)
        XCTAssertEqual(ClientFrame.callStart(agentId: "front", clientId: "k2", ticket: "c9").encoded(), #"{"agentId":"front","clientId":"k2","meeting":true,"t":"call.start","ticket":"c9"}"#)
        XCTAssertEqual(ClientFrame.callStart(agentId: "front", clientId: nil, ticket: "c9").encoded(), #"{"agentId":"front","meeting":true,"t":"call.start","ticket":"c9"}"#)
        XCTAssertEqual(ClientFrame.callStart(agentId: "front", clientId: "k2", ticket: "c9").clientId, "k2")
        XCTAssertEqual(ClientFrame.callStart(agentId: "front", clientId: "k2", ticket: "c9").with(clientId: "k3"), .callStart(agentId: "front", clientId: "k3", ticket: "c9"))
    }

    func testAServerIsKnownByItsOriginTheWayTheEnvironmentSwitchKnowsIt() {
        let macChoice = EnvironmentChoice(name: "Mac", socket: URL(string: "wss://mac.example.test:8443/ws")!)
        let local = EnvironmentChoice(name: "Local", socket: URL(string: "ws://10.0.0.5:4800/ws")!)
        let known = [macChoice, local]
        XCTAssertEqual(Environments.known(known, web: "https://mac.example.test:8443"), macChoice)
        XCTAssertEqual(Environments.known(known, web: " https://mac.example.test:8443/ "), macChoice)
        XCTAssertEqual(Environments.known(known, web: "https://mac.example.test:8443/crew"), macChoice)
        XCTAssertEqual(Environments.known(known, web: "http://10.0.0.5:4800"), local)
        XCTAssertEqual(Environments.known(known, web: "wss://mac.example.test:8443/ws"), macChoice)
        XCTAssertNil(Environments.known(known, web: "http://mac.example.test:8443"))
        XCTAssertNil(Environments.known(known, web: "https://mac.example.test"))
        XCTAssertNil(Environments.known(known, web: "https://mac.example.test:8444"))
        XCTAssertNil(Environments.known(known, web: "https://other.example.test:8443"))
        XCTAssertNil(Environments.known(known, web: "wss://other.example.test/ws"))
        XCTAssertNil(Environments.known(known, web: "http://10.0.0.5:4800/x?y"))
        XCTAssertNil(Environments.known(known, web: "https://user:pw@mac.example.test:8443"))
        XCTAssertNil(Environments.known(known, web: "https://user@mac.example.test:8443"))
        XCTAssertNil(Environments.known(known, web: "https://mac.example.test:8443/#/front/call/t"))
        XCTAssertNil(Environments.known(known, web: "ftp://mac.example.test:8443"))
        XCTAssertNil(Environments.known(known, web: "mac"))
        XCTAssertNil(Environments.known(known, web: ""))
        XCTAssertNil(Environments.known([], web: "https://mac.example.test:8443"))
    }

    func leg(_ id: String, _ status: CallStatus, from: CallOrigin? = nil, to: CallPeer? = nil) -> CallView {
        CallView(id: id, agentId: "eth", direction: .incoming, status: status, startedAt: "2026-12-17T10:00:00.000Z", from: from, to: to)
    }

    func testWhatACallFrameMeansForTheCallHeIsIn() {
        let macChoice = EnvironmentChoice(name: "Mac", socket: URL(string: "wss://mac.example.test:8443/ws")!)
        let known = [EnvironmentChoice(name: "Work", socket: URL(string: "wss://work.example.test/ws")!), macChoice]
        func step(_ call: CallView, callId: String? = "c7", legs: [String] = [], servers: [EnvironmentChoice]? = nil) -> CallStep {
            CallStep.of(call, callId: callId, legs: legs, servers: servers ?? known)
        }
        let origin = CallOrigin(agentId: "rvn", name: "Raven", callId: "c7", note: "note")
        XCTAssertEqual(step(leg("c8", .active, from: origin)), .follow(callId: "c8", agentId: "eth", from: "Raven", to: ""))
        XCTAssertEqual(step(leg("c8", .ringing, from: origin)), .nothing)
        XCTAssertEqual(step(leg("c8", .ended, from: origin)), .nothing)
        XCTAssertEqual(step(leg("c8", .active, from: CallOrigin(agentId: "rvn", name: "Raven", callId: "c5"))), .nothing)
        XCTAssertEqual(step(leg("c8", .active, from: CallOrigin(agentId: "rvn", name: "Raven", environment: mac))), .nothing)
        XCTAssertEqual(step(leg("c8", .active)), .nothing)
        XCTAssertEqual(step(leg("c8", .active, from: origin), callId: nil), .nothing)

        XCTAssertEqual(step(leg("c7", .active)), .nothing)
        XCTAssertEqual(step(leg("c7", .ringing)), .nothing)
        XCTAssertEqual(step(leg("c7", .active, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c8"))), .nothing)
        XCTAssertEqual(step(leg("c7", .ended)), .ended)
        XCTAssertEqual(step(leg("c7", .missed)), .ended)
        XCTAssertEqual(step(leg("c7", .ended), callId: nil), .nothing)

        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c8"))), .follow(callId: "c8", agentId: "hb", from: "", to: "HeartBit"))
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c7"))), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "hb", name: "HeartBit", callId: "c6")), legs: ["c5", "c6"]), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "hb", name: "HeartBit"))), .ended)

        let away = CallPeer(agentId: "front", name: "Global", environment: mac, ticket: "f3a9")
        XCTAssertEqual(step(leg("c7", .ended, to: away)), .move(agentId: "front", name: "Global", ticket: "f3a9", server: macChoice))
        XCTAssertEqual(step(leg("c7", .ended, to: away), servers: []), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: away), servers: [known[0]]), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "front", name: "Global", environment: mac))), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "front", name: "Global", environment: mac, ticket: ""))), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "front", name: "Global", ticket: "f3a9"))), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "front", name: "Global", environment: CallEnvironment(name: "Mac", url: "https://user:pw@mac.example.test:8443"), ticket: "f3a9"))), .ended)
        XCTAssertEqual(step(leg("c7", .ended, to: CallPeer(agentId: "front", name: "Global", environment: CallEnvironment(name: "Mac", url: "wss://other.example.test/ws"), ticket: "f3a9"))), .ended)
        let both = CallPeer(agentId: "hb", name: "HeartBit", callId: "c8", environment: mac, ticket: "f3a9")
        XCTAssertEqual(step(leg("c7", .ended, to: both)), .follow(callId: "c8", agentId: "hb", from: "", to: "HeartBit"))
        XCTAssertEqual(step(leg("c7", .ended, to: both), legs: ["c8"]), .move(agentId: "hb", name: "HeartBit", ticket: "f3a9", server: macChoice))
    }

    func testTheJoinedLineNamesBothAgentsAndEachOnesServerAcrossServers() {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let local = CallTransfer(from: "Raven", to: "Ethflow", agentId: "eth", at: t0)
        XCTAssertEqual(local.line, "Raven left · Ethflow joined")
        XCTAssertEqual(local.spoken, "Ethflow joined, Raven left")
        let remote = CallTransfer(from: "Raven", to: "Global", agentId: "front", server: "Mac", fromServer: "Studio", at: t0)
        XCTAssertEqual(remote.line, "Raven · Studio left · Global · Mac joined")
        XCTAssertEqual(remote.spoken, "Global on Mac joined, Raven on Studio left")
        XCTAssertEqual(remote.parts.filter { $0.kind == .server }.map(\.text), ["Studio", "Mac"])
        XCTAssertEqual(remote.parts.filter { $0.kind == .name }.map(\.text), ["Raven", "Global"])
        let same = CallTransfer(from: "Raven", to: "Ethflow", agentId: "eth", server: "mac", fromServer: "Mac", at: t0)
        XCTAssertEqual(same.line, "Raven left · Ethflow joined")
        let unknown = CallTransfer(from: "Raven", to: "Global", agentId: "front", server: "Mac", at: t0)
        XCTAssertEqual(unknown.line, "Raven left · Global · Mac joined")
        XCTAssertEqual(unknown.spoken, "Global on Mac joined, Raven left")
    }

    func testTheJoinedLineShowsFor6sFromTheArrivalOfTheNewLeg() {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let local = CallTransfer(from: "Raven", to: "Ethflow", agentId: "eth", at: t0)
        XCTAssertEqual(CallTransfer.shownSeconds, 6)
        XCTAssertEqual(local.remaining(now: t0.addingTimeInterval(1)), 5, accuracy: 1e-9)
        XCTAssertEqual(local.remaining(now: t0.addingTimeInterval(6)), 0)
        XCTAssertEqual(local.remaining(now: t0.addingTimeInterval(90)), 0)
        XCTAssertEqual(local.remaining(now: t0.addingTimeInterval(-5)), 6)
        var moving = CallTransfer(from: "Raven", to: "Global", agentId: "front", server: "Mac", at: t0, arrived: false)
        XCTAssertNil(moving.shownAt)
        XCTAssertEqual(moving.remaining(now: t0), 0)
        moving.shownAt = t0.addingTimeInterval(8)
        XCTAssertEqual(moving.remaining(now: t0.addingTimeInterval(9)), 5, accuracy: 1e-9)
    }
}
