import Foundation
import XCTest
@testable import CrewKit

final class AudioSpeechRateTests: XCTestCase {
    func testTheRateIsClampedTo1To2AndAnythingElsePlaysAt1() {
        let inputs: [Double?] = [1.5, 0.5, 3, .nan, nil, .infinity, -.infinity]
        XCTAssertEqual(inputs.map { SpeechRate.clamp($0) }, [1.5, 1, 2, 1, 1, 1, 1])
    }

    func testTheSliderMovesInTenthsBetween1And2() {
        XCTAssertEqual(SpeechRate.min, 1)
        XCTAssertEqual(SpeechRate.max, 2)
        XCTAssertEqual(SpeechRate.step, 0.1)
        XCTAssertEqual(SpeechRate.sendDelay, 0.15)
        XCTAssertEqual(SpeechRate.snapped(1.2000000000000002), 1.2)
        XCTAssertEqual(SpeechRate.snapped(1.36), 1.4)
        XCTAssertEqual(SpeechRate.snapped(0.7), 1)
        XCTAssertEqual(SpeechRate.snapped(2.4), 2)
    }

    func testTheLabelShowsTenthsLikeThePage() {
        XCTAssertEqual(SpeechRate.label(1), "1.0×")
        XCTAssertEqual(SpeechRate.label(1.5), "1.5×")
        XCTAssertEqual(SpeechRate.label(2), "2.0×")
        XCTAssertEqual(SpeechRate.label(1.2000000000000002), "1.2×")
        XCTAssertEqual(SpeechRate.label(1.25), "1.25×")
        XCTAssertEqual(SpeechRate.label(1.333), "1.33×")
    }

    func testTheSnapshotCarriesTheRate() throws {
        let text = #"{"t":"snapshot","agents":[],"messages":{},"speechRate":1.3}"#
        guard case .snapshot(_, _, let rate, _, _, _, _, _, _) = try XCTUnwrap(ServerFrame.decode(text)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(rate, 1.3)
        guard case .snapshot(_, _, let missing, _, _, _, _, _, _) = try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{}}"#)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(missing, 1)
        guard case .snapshot(_, _, let high, _, _, _, _, _, _) = try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{},"speechRate":9}"#)) else { return XCTFail("not a snapshot") }
        XCTAssertEqual(high, 2)
    }

    func testTheSettingsFrame() {
        XCTAssertEqual(ServerFrame.decode(#"{"t":"settings","speechRate":1.7}"#), .settings(speechRate: 1.7))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"settings","speechRate":0.2}"#), .settings(speechRate: 1))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"settings","speechRate":"fast"}"#), .settings(speechRate: 1))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"settings"}"#), .settings(speechRate: 1))
        XCTAssertEqual(ServerFrame.settings(speechRate: 1.5).type, "settings")
    }

    func testTheStateFollowsTheSnapshotAndTheSettingsFrame() throws {
        var state = CrewState()
        XCTAssertEqual(state.speechRate, 1)
        state.apply(try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{},"speechRate":1.5}"#)))
        XCTAssertEqual(state.speechRate, 1.5)
        state.apply(.settings(speechRate: 1.8))
        XCTAssertEqual(state.speechRate, 1.8)
        state.apply(.snapshot(agents: [], messages: [:]))
        XCTAssertEqual(state.speechRate, 1.8)
        state.apply(try XCTUnwrap(ServerFrame.decode(#"{"t":"snapshot","agents":[],"messages":{}}"#)))
        XCTAssertEqual(state.speechRate, 1)
        let cached = CachedCrew(state: state).restored()
        XCTAssertEqual(cached.speechRate, 1)
    }

    func testTheClientFrames() throws {
        let rate = jsonObject(ClientFrame.settingsSpeechRate(rate: 1.2).encoded())
        XCTAssertEqual(rate["t"] as? String, "settings.speechRate")
        XCTAssertEqual(try XCTUnwrap(rate["rate"] as? Double), 1.2, accuracy: 1e-9)
        XCTAssertEqual(rate.count, 2)
        XCTAssertNil(ClientFrame.settingsSpeechRate(rate: 1.2).clientId)
        let muted = jsonObject(ClientFrame.callMuted(callId: "c7").encoded())
        XCTAssertEqual(muted["t"] as? String, "call.muted")
        XCTAssertEqual(muted["callId"] as? String, "c7")
        let hearing = jsonObject(ClientFrame.callHearing(callId: "c7").encoded())
        XCTAssertEqual(hearing as? [String: String], ["t": "call.hearing", "callId": "c7"])
    }

    func testTheConnectionSendsTheClampedRateAndAppliesTheConfirmation() async throws {
        let pool = TransportPool { transport in
            transport.deliver(text: #"{"t":"snapshot","agents":[],"messages":{},"speechRate":1.5}"#)
        }
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings, factory: { pool.make($0) })
        let offline = await connection.setSpeechRate(1.2)
        XCTAssertFalse(offline)
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        let initial = await connection.state.speechRate
        XCTAssertEqual(initial, 1.5)
        let sent = await connection.setSpeechRate(3)
        XCTAssertTrue(sent)
        let transport = try XCTUnwrap(pool.transports.first)
        let delivered = await eventually { transport.sentTypes.contains("settings.speechRate") }
        XCTAssertTrue(delivered)
        let frame = transport.sentTexts.map { jsonObject($0) }.first { $0["t"] as? String == "settings.speechRate" }
        XCTAssertEqual(frame?["rate"] as? Double, 2)
        transport.deliver(text: #"{"t":"settings","speechRate":2}"#)
        let applied = await eventually { await connection.state.speechRate == 2 }
        XCTAssertTrue(applied)
        await connection.stop()
    }
}
