import Foundation
import XCTest
@testable import CrewKit

final class MeetingLineTests: XCTestCase {
    let home = URL(string: "wss://home.test/ws")!
    let away = URL(string: "wss://away.test/ws")!
    let directory = """
    {"servers":[
      {"name":"Home","url":"https://home.test","local":true,"agents":[{"id":"heartbit","name":"Bird","inCall":false}]},
      {"name":"Away","url":"https://away.test","local":false,"agents":[{"id":"heartbit","name":"Bird","inCall":false},{"id":"extra","name":"Bird","inCall":false}]}
    ]}
    """
    let local = RoomSeat(agentId: "heartbit", name: "Bird", state: .here)
    let peer = RoomSeat(agentId: "heartbit", name: "Bird", environment: CallEnvironment(name: "Away", url: "https://away.test"), state: .left)

    func testRedialMatchesConfirmedIdentitiesAndRequiresEditingMissingBusyOrTaskBirds() throws {
        let listing = try MeetingDirectory(data: Data(directory.utf8), socket: home)
        let pending = RoomSeat(agentId: "extra", name: "Bird", environment: peer.environment, state: .left)
        var floor = MeetingFloor(roomId: "r", floorVersion: 1, revision: 1, activeSpeaker: local, pendingSpeaker: pending, participants: [local])
        var history = MeetingHistory()
        let date = Date()
        XCTAssertFalse(history.record(floor, anchor: local.agentId, socket: home, server: "Home", date: date))
        floor.participants = [peer, local, peer]
        XCTAssertTrue(history.record(floor, anchor: local.agentId, socket: home, server: "Home", date: date))
        XCTAssertFalse(history.record(floor, anchor: local.agentId, socket: home, server: "Home", date: date))
        let restored = try JSONDecoder().decode(MeetingHistory.self, from: JSONEncoder().encode(history))
        let group = try XCTUnwrap(restored.recent.first?.birds)
        XCTAssertEqual(group, Array(listing.contacts.prefix(2)))
        let plan = try XCTUnwrap(listing.plan(group))
        XCTAssertEqual(plan.socket, home)
        XCTAssertEqual(plan.participants, [.agent("heartbit"), .server("Away", agentId: "heartbit")])
        XCTAssertNil(listing.plan([group[0], group[0]]))
        XCTAssertEqual(listing.plan(Array(group.reversed()))?.socket, away)
        let changed = directory.replacingOccurrences(of: "away.test", with: "replacement.test")
        XCTAssertNil(try MeetingDirectory(data: Data(changed.utf8), socket: home).plan(group))
        let busy = directory.replacingOccurrences(of: "false}", with: "true}")
        XCTAssertNil(try MeetingDirectory(data: Data(busy.utf8), socket: home).plan(group))
        var task = pending
        task.name = "Private title"
        task.agentId = "private-title"
        task.task = SeatTask(threadId: "private-id", title: "Not for history")
        floor.participants = [local, peer, task]
        XCTAssertTrue(history.record(floor, anchor: local.agentId, socket: home, server: "Home", date: date))
        let updated = try XCTUnwrap(history.recent.first)
        XCTAssertEqual(history.recent.count, 1)
        XCTAssertNil(listing.plan(updated.birds))
        XCTAssertEqual(listing.plan(updated.birds.filter { !$0.task }), plan)
        let saved = String(decoding: try JSONEncoder().encode(history), as: UTF8.self)
        XCTAssertFalse(saved.contains("Private title"))
        XCTAssertFalse(saved.contains("private-title"))
        XCTAssertFalse(saved.contains("private-id"))
        XCTAssertFalse(saved.contains("Not for history"))
        task.task = nil
        task.taskOnly = true
        floor.participants = [local, try JSONDecoder().decode(RoomSeat.self, from: JSONEncoder().encode(task))]
        var remote = MeetingHistory()
        XCTAssertTrue(remote.record(floor, anchor: local.agentId, socket: home, server: "Home", date: date))
        XCTAssertEqual(remote.recent[0].birds[1].task, true)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(remote), as: UTF8.self).contains("private-title"))
    }

    @MainActor
    private func waitFor(_ predicate: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            if predicate() { return }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertTrue(predicate(), file: file, line: line)
    }

    @MainActor
    func testBrowseWhileDialingSpeakingAndPresentingThenRedialFromAnotherServer() async throws {
        let listing = try MeetingDirectory(data: Data(directory.utf8), socket: home)
        let plan = try XCTUnwrap(listing.plan(Array(listing.contacts.prefix(2))))
        let snapshot = try Fixture.text("snapshot-empty.json")
        let hostPool = TransportPool(sendDelay: 0.01) { $0.deliver(text: snapshot) }
        let otherPool = TransportPool { $0.deliver(text: snapshot) }
        let line = MeetingLine(socket: home, servers: listing.servers, factory: {
            $0.host == "home.test" ? hostPool.make($0) : otherPool.make($0)
        })
        let display = PresentationDisplay()
        var received: [CallEffect] = []
        line.onEffects = { [weak line] effects in
            received += effects
            _ = display.bind(line?.machine.presentationRoute)
        }
        line.onPresentation = { frame in
            if case .callPresentation(let change) = frame { _ = display.receive(change) }
        }
        await line.connection.start()
        await waitFor { line.state.isLive }
        XCTAssertTrue(line.startMeeting(plan))
        let since = try XCTUnwrap(line.machine.session?.since)
        line.browse(away, servers: [])
        XCTAssertFalse(line.startMeeting(plan))
        XCTAssertEqual(line.home, "Home")
        let host = try XCTUnwrap(hostPool.transports.first)
        await waitFor { host.sentTypes.contains("call.start") }
        let start = try XCTUnwrap(host.sentTexts.first.map(jsonObject))
        XCTAssertEqual(start["participants"] as? [[String: String]], [["agentId":"heartbit"],["agentId":"heartbit","environment":"Away"]])
        let floor = MeetingFloor(roomId: "r", floorVersion: 1, revision: 1, activeSpeaker: local, participants: [local, peer])
        let call = CallView(id: "r", agentId: "heartbit", direction: .incoming, status: .active, startedAt: "2026-12-01T10:00:00Z", floor: floor)
        let encoded = String(decoding: try JSONEncoder().encode(call), as: UTF8.self)
        host.deliver(text: #"{"t":"call","call":\#(encoded)}"#)
        await waitFor { line.state.calls["r"] != nil }
        XCTAssertNil(line.machine.session?.callId)
        XCTAssertTrue(line.history.recent.isEmpty)
        let clientId = try XCTUnwrap(start["clientId"] as? String)
        host.deliver(text: #"{"t":"ack","clientId":"\#(clientId)","callId":"r"}"#)
        await waitFor { line.machine.session?.callId == "r" }
        host.deliver(text: #"{"t":"call.presentation","callId":"r","agentId":"heartbit","floorVersion":1,"rev":1,"id":"drawing","event":"start","kind":"drawing","title":"Map","sheet":{"kind":"drawing","title":"Map","layers":[{"id":"lo","svg":"<rect/>","at":1}]}}"#)
        await waitFor { display.main?.id == "drawing" }
        line.submit(line.machine.speechStarted(playing: false))
        line.submit(line.machine.speechFrames([0.1, 0.2], first: true, streamId: "phrase"))
        line.browse(home, servers: listing.servers)
        line.browse(away, servers: [])
        line.submit(line.machine.utterance(Data([4])))
        host.deliver(text: #"{"t":"call.audio","callId":"r","seq":1,"mime":"audio/wav","kind":"reply","floorVersion":1}"#)
        host.deliver(.data(Data([8])))
        await waitFor { received.contains { if case .play(_, Data([8]), _) = $0 { return true }; return false } }
        await waitFor { host.sentTypes.contains("call.utterance") }
        XCTAssertEqual(display.main?.id, "drawing")
        XCTAssertEqual(line.machine.session?.since, since)
        XCTAssertEqual(line.state.calls["r"]?.floor?.activeSpeaker, local)
        XCTAssertEqual(line.history.recent.first?.birds.count, 2)
        XCTAssertEqual(received.filter { if case .openMic = $0 { return true }; return false }.count, 1)
        XCTAssertFalse(received.contains(.closeMic))
        XCTAssertFalse(host.isClosed)
        XCTAssertFalse(host.sentTypes.contains("call.switch"))
        XCTAssertFalse(host.sentTypes.contains("call.end"))
        XCTAssertEqual(otherPool.transports.count, 0)
        line.submit(line.machine.hangUp(now: Date()))
        await waitFor { line.socket == self.away && line.state.isLive }
        await waitFor { host.isClosed }
        XCTAssertTrue(host.sentTypes.contains("call.end"))
        let other = try XCTUnwrap(otherPool.transports.first)
        let redial = try XCTUnwrap(listing.plan(line.history.recent[0].birds))
        XCTAssertTrue(line.startMeeting(redial))
        await waitFor { hostPool.transports.count == 2 && hostPool.transports.last?.sentTypes.contains("call.start") == true }
        XCTAssertTrue(other.sentTypes.isEmpty)
        XCTAssertEqual(received.filter { if case .openMic = $0 { return true }; return false }.count, 2)
        XCTAssertEqual(received.filter { $0 == .closeMic }.count, 1)
        await line.connection.stop()
    }

    func testSameNameOnOneServerUsesDistinctLabelsAndExactSwitchTargets() {
        let other = RoomSeat(agentId: "other", name: "Bird", state: .left)
        let floor = MeetingFloor(roomId: "r", floorVersion: 1, revision: 1, activeSpeaker: local, participants: [local, other, peer])
        let layout = MeetingLayout(floor: floor, anchor: local.agentId, home: "Home", agents: [], pressed: nil, offline: false)
        XCTAssertEqual(layout.active.identity, "Bird (heartbit) · Home")
        XCTAssertEqual(layout.others.map(\.identity), ["Bird (other) · Home", "Bird · Away"])
        XCTAssertTrue(layout.others[0].tile.label.contains("(other)"))
        XCTAssertEqual(layout.others[0].tile.to, .agent("other"))
        XCTAssertEqual(layout.others[1].tile.to, .server("Away", agentId: "heartbit"))
    }

    @MainActor
    func testEndAndAnswerKeepsTheRingingServerUntilTheNextCallEnds() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let line = MeetingLine(socket: home, servers: [], factory: { pool.make($0) })
        await line.connection.start()
        await waitFor { line.state.isLive }
        let host = try XCTUnwrap(pool.transports.first)
        line.submit(line.machine.start(agentId: "heartbit", clientId: "start", now: Date()))
        host.deliver(text: #"{"t":"ack","clientId":"start","callId":"original"}"#)
        await waitFor { line.machine.session?.callId == "original" }
        line.browse(away, servers: [])
        let next = CallView(id: "next", agentId: "recapp", direction: .outgoing, status: .ringing, startedAt: "2027-01-01T10:00:00Z")
        line.endAndAnswer(next)
        await waitFor { host.sentTypes.contains("call.accept") }
        XCTAssertEqual(line.socket, home)
        XCTAssertEqual(pool.transports.count, 1)
        XCTAssertEqual(line.machine.session?.callId, "next")
        XCTAssertTrue(host.sentTypes.contains("call.end"))
        line.submit(line.machine.hangUp(now: Date()))
        await waitFor { line.socket == self.away && line.state.isLive }
        await waitFor { host.sentTypes.filter { $0 == "call.end" }.count == 2 }
        await line.connection.stop()
    }

    func testChatWatchesAndPresenceDoNotFollowAnAgentIDToAnotherServer() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: home, factory: { pool.make($0) })
        await connection.setPresence(visible: true, agentId: "heartbit")
        await connection.watchMemory(agentId: "heartbit")
        await connection.watchTree(true)
        await connection.start()
        let ready = await eventually { await connection.state.isLive }
        XCTAssertTrue(ready)
        await connection.setURL(away, pending: [], forCall: true)
        let moved = await eventually { pool.transports.count == 2 && pool.transports.last?.sentTypes.contains("presence") == true }
        XCTAssertTrue(moved)
        let other = try XCTUnwrap(pool.transports.last)
        XCTAssertFalse(other.sentTypes.contains("memory.get"))
        XCTAssertFalse(other.sentTypes.contains("tree.watch"))
        XCTAssertFalse(other.sentTexts.contains { $0.contains("heartbit") })
        await connection.stop()
    }

    @MainActor
    func testOfflineHangupDoesNotBlockAnotherServerAndFlushesOnlyOnOriginalHost() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let hostPool = TransportPool { $0.deliver(text: snapshot) }
        let otherPool = TransportPool { $0.deliver(text: snapshot) }
        let clock = Clock()
        let start = clock.now
        let line = MeetingLine(socket: home, servers: [], factory: { url in
            if url.host != "home.test" { return otherPool.make(url) }
            if !hostPool.transports.isEmpty && clock.now == start { return FakeTransport(failConnect: true) }
            return hostPool.make(url)
        })
        await line.connection.start()
        await waitFor { line.state.isLive }
        line.submit(line.machine.start(agentId: "heartbit", clientId: "start", now: Date()))
        let host = try XCTUnwrap(hostPool.transports.first)
        host.deliver(text: #"{"t":"ack","clientId":"start","callId":"first"}"#)
        await waitFor { line.machine.session?.callId == "first" }
        line.browse(away, servers: [])
        await line.connection.suspend(timeout: 1)
        await waitFor { !line.machine.connected }
        line.submit(line.machine.utterance(Data([4, 5])))
        line.submit(line.machine.hangUp(now: Date()))
        await waitFor { line.state.isLive && line.socket == self.away }
        let other = try XCTUnwrap(otherPool.transports.first)
        line.submit(line.machine.start(agentId: "heartbit", clientId: "new", now: Date()))
        other.deliver(text: #"{"t":"ack","clientId":"new","callId":"second"}"#)
        await waitFor { line.machine.session?.callId == "second" }
        XCTAssertEqual(hostPool.transports.count, 1)
        XCTAssertTrue(line.outbox(on: away).isEmpty)
        await waitFor { line.outbox(on: self.home).first?.status == .queued }
        clock.advance(1)
        await waitFor { hostPool.transports.last?.sentTypes.contains("call.end") == true }
        let resumed = try XCTUnwrap(hostPool.transports.last)
        XCTAssertTrue(resumed.sentTypes.contains("voice.message"))
        XCTAssertEqual(resumed.sentTypes.filter { $0 == "call.end" }.count, 1)
        XCTAssertEqual(line.machine.session?.callId, "second")
        XCTAssertFalse(other.sentTypes.contains { $0 == "call.end" || $0 == "voice.message" })
        await line.connection.stop()
    }

    @MainActor
    func testBrowsingPreservesRingAndDecliningRoutesToItsHostWhileOffline() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let host = TransportPool { $0.deliver(text: snapshot) }
        let other = TransportPool { $0.deliver(text: snapshot) }
        let line = MeetingLine(socket: home, servers: [], factory: { $0.host == "home.test" ? host.make($0) : other.make($0) })
        await line.connection.start()
        await waitFor { line.state.isLive }
        let ringing = CallView(id: "ring", agentId: "heartbit", direction: .outgoing, status: .ringing, startedAt: "2027-01-01T10:00:00Z")
        let encoded = String(decoding: try JSONEncoder().encode(ringing), as: UTF8.self)
        host.transports[0].deliver(text: #"{"t":"call","call":\#(encoded)}"#)
        await waitFor { line.machine.ringing.first?.id == "ring" }
        line.browse(away, servers: [])
        XCTAssertEqual(line.socket, home)
        XCTAssertEqual(line.machine.ringing.first?.id, "ring")
        XCTAssertTrue(line.isRinging(ringing, on: home))
        XCTAssertFalse(line.isRinging(ringing, on: away))
        await line.connection.suspend(timeout: 1)
        await waitFor { !line.machine.connected }
        line.decline(callId: "ring", on: home)
        XCTAssertTrue(line.hasPendingDeclines)
        await waitFor { line.socket == self.away && line.state.isLive && !line.hasPendingDeclines }
        XCTAssertTrue(host.transports.last?.sentTypes.contains("call.decline") == true)
        XCTAssertFalse(other.transports[0].sentTypes.contains("call.decline"))
        other.transports[0].deliver(text: #"{"t":"call","call":\#(encoded)}"#)
        await waitFor { line.isRinging(ringing, on: self.away) }
        XCTAssertFalse(line.isRinging(ringing, on: home), "a stale quick reply must not target an identical ring on B")
        var otherAgent = ringing
        otherAgent.agentId = "recapp"
        XCTAssertFalse(line.isRinging(otherAgent, on: away))
        await line.connection.stop()
    }

    @MainActor
    func testCallKitForeignDeclineAndAnswerUseOnlyTheSelectedOrigin() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let host = TransportPool { $0.deliver(text: snapshot) }
        let other = TransportPool { transport in
            transport.deliver(text: snapshot)
            transport.deliver(text: #"{"t":"call","call":{"id":"b","agentId":"heartbit","direction":"out","status":"ringing","startedAt":"2027-01-01T10:00:00Z","transcript":[]}}"#)
        }
        let line = MeetingLine(socket: home, servers: [], factory: { $0.host == "home.test" ? host.make($0) : other.make($0) })
        await line.connection.start()
        await waitFor { line.state.isLive }
        line.submit(line.machine.start(agentId: "heartbit", clientId: "start", now: Date()))
        let first = host.transports[0]
        first.deliver(text: #"{"t":"ack","clientId":"start","callId":"a"}"#)
        await waitFor { line.machine.session?.callId == "a" }
        line.browse(away, servers: [])
        line.diag(event: "callkit", detail: "private-from-a", agentId: "heartbit", on: home)
        line.diag(event: "callkit", detail: "private-from-b", agentId: "heartbit", on: away)
        line.decline(callId: "declined-b", on: away)
        await waitFor { other.transports.first?.sentTypes.contains("call.decline") == true }
        XCTAssertEqual(line.machine.session?.callId, "a")
        XCTAssertFalse(line.answer(callId: "untrusted", agentId: "heartbit", on: URL(string: "wss://untrusted.test/ws")!))
        XCTAssertEqual(line.machine.session?.callId, "a")
        XCTAssertTrue(line.answer(callId: "b", agentId: "heartbit", on: away))
        await waitFor { other.transports.last?.sentTypes.contains("call.accept") == true && first.sentTypes.contains("call.end") }
        XCTAssertEqual(line.machine.session?.callId, "b")
        XCTAssertFalse(first.sentTypes.contains("call.accept"))
        XCTAssertFalse(first.sentTypes.contains("call.decline"))
        XCTAssertTrue(first.sentTexts.contains { $0.contains("private-from-a") })
        XCTAssertFalse(first.sentTexts.contains { $0.contains("private-from-b") })
        XCTAssertFalse(other.transports.flatMap(\.sentTexts).contains { $0.contains("private-from-a") || $0.contains("call.end") })
        await line.connection.stop()
    }

    @MainActor
    func testFailedQuickReplyAndVoiceRemainVisibleAndRetryOrDiscardOnlyOnTheirHost() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let host = TransportPool { $0.deliver(text: snapshot) }
        let other = TransportPool { $0.deliver(text: snapshot) }
        let line = MeetingLine(socket: home, servers: [], factory: { $0.host == "home.test" ? host.make($0) : other.make($0) })
        await line.connection.start()
        await waitFor { line.state.isLive }
        let first = host.transports[0]
        line.sendText(agentId: "heartbit", text: "private reply")
        line.sendVoice(agentId: "heartbit", mime: "audio/wav", data: Data([1, 2]))
        line.browse(away, servers: [])
        await waitFor { line.state.isLive && line.outbox(on: self.home).count == 2 }
        XCTAssertTrue(line.outbox(on: away).isEmpty)
        for item in line.outbox(on: home) {
            first.deliver(text: #"{"t":"ack","clientId":"\#(item.clientId)","error":"Rejected"}"#)
        }
        await waitFor { line.outbox(on: self.home).filter(\.failed).count == 2 }
        let text = try XCTUnwrap(line.outbox(on: home).first { $0.kind == .text })
        let voice = try XCTUnwrap(line.outbox(on: home).first { $0.kind == .voice })
        XCTAssertFalse(line.retry(clientId: text.clientId, on: away))
        XCTAssertFalse(line.discard(clientId: voice.clientId, on: away))
        line.browse(home, servers: [])
        await waitFor { line.state.isLive && line.socket == self.home }
        XCTAssertTrue(line.retry(clientId: text.clientId, on: home))
        XCTAssertTrue(line.discard(clientId: voice.clientId, on: home))
        await waitFor { line.outbox(on: self.home).count == 1 && first.sentTypes.filter { $0 == "send" }.count == 2 }
        XCTAssertFalse(try XCTUnwrap(line.outbox(on: home).first).failed)
        XCTAssertEqual(first.sentTypes.filter { $0 == "voice.message" }.count, 1)
        XCTAssertFalse(other.transports[0].sentTypes.contains { $0 == "send" || $0 == "voice.message" })
        await line.connection.stop()
    }

    func testQueuedDiagnosticsNeverFollowTheBrowsingConnection() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let connection = CrewConnection(url: home, factory: { pool.make($0) })
        await connection.diag(event: "callkit-end", detail: "private-call-id", agentId: "heartbit")
        await connection.setURL(away, forCall: true)
        await connection.start()
        let ready = await eventually { await connection.state.isLive }
        XCTAssertTrue(ready)
        XCTAssertFalse(pool.transports[0].sentTypes.contains("diag"))
        await connection.stop()
    }

    @MainActor
    func testLostStartAckReleasesTheHostEvenIfTheServerStaysQuiet() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { $0.deliver(text: snapshot) }
        let line = MeetingLine(socket: home, servers: [], factory: { pool.make($0) })
        await line.connection.start()
        await waitFor { line.state.isLive }
        let almostExpired = Date().addingTimeInterval(0.5 - CallMachine.abandonWindow)
        line.submit(line.machine.start(agentId: "heartbit", now: almostExpired))
        line.browse(away, servers: [])
        line.submit(line.machine.hangUp(now: almostExpired))
        XCTAssertEqual(line.socket, home)
        await waitFor { line.socket == self.away && line.state.isLive }
        XCTAssertEqual(pool.transports.count, 2)
        XCTAssertFalse(pool.transports[1].sentTypes.contains { $0.hasPrefix("call.") })
        await line.connection.stop()
    }

    @MainActor
    func testAnswerOnAnotherServerWaitsOnlyForTheOldGroupStartAckOnItsOwnTransport() async throws {
        let listing = try MeetingDirectory(data: Data(directory.utf8), socket: home)
        let plan = try XCTUnwrap(listing.plan(Array(listing.contacts.prefix(2))))
        let snapshot = try Fixture.text("snapshot-empty.json")
        let host = TransportPool { $0.deliver(text: snapshot) }
        let other = TransportPool { transport in
            transport.deliver(text: snapshot)
            transport.deliver(text: #"{"t":"call","call":{"id":"b","agentId":"heartbit","direction":"out","status":"ringing","startedAt":"2027-01-01T10:00:00Z","transcript":[]}}"#)
        }
        let line = MeetingLine(socket: home, servers: listing.servers, factory: {
            $0.host == "home.test" ? host.make($0) : other.make($0)
        })
        await line.connection.start()
        await waitFor { line.state.isLive }
        XCTAssertTrue(line.startMeeting(plan))
        let first = host.transports[0]
        await waitFor { first.sentTypes.contains("call.start") }
        let clientId = try XCTUnwrap(first.sentTexts.first.map(jsonObject)?["clientId"] as? String)
        line.browse(away, servers: listing.servers)
        XCTAssertTrue(line.answer(callId: "b", agentId: "heartbit", on: away))
        await waitFor { other.transports.first?.sentTypes.contains("call.accept") == true }
        XCTAssertFalse(first.isClosed)
        first.deliver(text: #"{"t":"ack","clientId":"unrelated","callId":"foreign"}"#)
        first.deliver(text: #"{"t":"ack","clientId":"\#(clientId)","callId":"old-room"}"#)
        await waitFor { first.isClosed }
        let ends = first.sentTexts.map(jsonObject).filter { $0["t"] as? String == "call.end" }
        XCTAssertEqual(ends.compactMap { $0["callId"] as? String }, ["old-room"])
        XCTAssertFalse(other.transports[0].sentTypes.contains("call.end"))
        XCTAssertEqual(line.machine.session?.callId, "b")
        await line.connection.stop()
    }
}
