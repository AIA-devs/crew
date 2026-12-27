import Foundation
import XCTest
@testable import CrewKit

final class ClientFrameTests: XCTestCase {
    func object(_ frame: ClientFrame) -> [String: Any] {
        jsonObject(frame.encoded())
    }

    func testInputFramesCarryClientId() {
        let send = object(.send(agentId: "rvn", text: "Привет / \"ok\"", clientId: "c1"))
        XCTAssertEqual(send["t"] as? String, "send")
        XCTAssertEqual(send["agentId"] as? String, "rvn")
        XCTAssertEqual(send["text"] as? String, "Привет / \"ok\"")
        XCTAssertEqual(send["clientId"] as? String, "c1")

        let answer = object(.answer(agentId: "rvn", questionId: "q4", value: "yes", clientId: "c2"))
        XCTAssertEqual(answer["t"] as? String, "answer")
        XCTAssertEqual(answer["questionId"] as? String, "q4")
        XCTAssertEqual(answer["value"] as? String, "yes")

        let voice = object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c3", questionId: nil))
        XCTAssertEqual(voice["t"] as? String, "voice.message")
        XCTAssertNil(voice["questionId"])
        let voiceAnswer = object(.voiceMessage(agentId: "rvn", mime: "audio/wav", clientId: "c3", questionId: "q4"))
        XCTAssertEqual(voiceAnswer["questionId"] as? String, "q4")

        let call = object(.callStart(agentId: "rvn", clientId: "c4"))
        XCTAssertEqual(call["t"] as? String, "call.start")
        XCTAssertEqual(call["clientId"] as? String, "c4")
    }

    func testCallAndControlFrames() {
        XCTAssertEqual(object(.callAccept(callId: "c1"))["t"] as? String, "call.accept")
        XCTAssertEqual(object(.callDecline(callId: "c1"))["t"] as? String, "call.decline")
        XCTAssertEqual(object(.callEnd(callId: "c1"))["callId"] as? String, "c1")
        XCTAssertEqual(object(.callUtterance(callId: "c1", mime: "audio/wav"))["mime"] as? String, "audio/wav")
        XCTAssertEqual(ClientFrame.callUtterance(callId: "c1", mime: "audio/wav").encoded(), #"{"callId":"c1","mime":"audio/wav","t":"call.utterance"}"#)
        XCTAssertEqual(ClientFrame.callUtterance(callId: "c1", mime: "audio/wav", stream: "s9").encoded(), #"{"callId":"c1","mime":"audio/wav","stream":"s9","t":"call.utterance"}"#)
        XCTAssertEqual(ClientFrame.callUtterance(callId: "c1", mime: "audio/wav", sound: PhraseSound(level: -31.234, usual: -20, background: -44.5, voices: 0.256, voiced: true)).encoded(), #"{"callId":"c1","mime":"audio/wav","sound":{"background":-44.5,"level":-31.23,"usual":-20,"voiced":true,"voices":0.26},"t":"call.utterance"}"#)
        XCTAssertEqual(ClientFrame.callUtterance(callId: "c1", mime: "audio/wav", sound: PhraseSound(level: nil, usual: nil, background: -60, voices: 0, voiced: false)).encoded(), #"{"callId":"c1","mime":"audio/wav","sound":{"background":-60,"voiced":false,"voices":0},"t":"call.utterance"}"#)
        XCTAssertEqual(ClientFrame.callStream(callId: "c1", stream: "s9").encoded(), #"{"callId":"c1","stream":"s9","t":"call.stream"}"#)
        XCTAssertEqual(object(.callBargeIn(callId: "c1"))["t"] as? String, "call.bargein")
        XCTAssertEqual(object(.read(agentId: "rvn"))["t"] as? String, "read")
        XCTAssertEqual(ClientFrame.pong.encoded(), #"{"t":"pong"}"#)
        let voice = object(.agentVoice(agentId: "rvn", voiceId: "v1"))
        XCTAssertEqual(voice["t"] as? String, "agent.voice")
        XCTAssertEqual(voice["voiceId"] as? String, "v1")
    }

    func testDeviceRegister() {
        let full = object(.deviceRegister(DeviceRegistration(deviceId: "d1", env: "sandbox", bundleId: "dev.aiadevs.crew", apnsToken: "aa", voipToken: "bb", appVersion: "0.1", liveActivityToken: "cc", liveActivities: false)))
        XCTAssertEqual(full["t"] as? String, "device.register")
        XCTAssertEqual(full["platform"] as? String, "ios")
        XCTAssertEqual(full["env"] as? String, "sandbox")
        XCTAssertEqual(full["bundleId"] as? String, "dev.aiadevs.crew")
        XCTAssertEqual(full["apnsToken"] as? String, "aa")
        XCTAssertEqual(full["voipToken"] as? String, "bb")
        XCTAssertEqual(full["appVersion"] as? String, "0.1")
        XCTAssertEqual(full["liveActivityToken"] as? String, "cc")
        XCTAssertEqual(full["liveActivities"] as? Bool, false)
        let bare = object(.deviceRegister(DeviceRegistration(deviceId: "d1", env: "production", bundleId: "x")))
        XCTAssertNil(bare["apnsToken"])
        XCTAssertNil(bare["voipToken"])
        XCTAssertNil(bare["appVersion"])
        XCTAssertNil(bare["liveActivityToken"])
        XCTAssertNil(bare["liveActivities"])
    }

    func testPresence() {
        let visible = object(.presence(visible: true, agentId: "rvn"))
        XCTAssertEqual(visible["t"] as? String, "presence")
        XCTAssertEqual(visible["visible"] as? Bool, true)
        XCTAssertEqual(visible["agentId"] as? String, "rvn")
        let hidden = ClientFrame.presence(visible: false, agentId: nil).encoded()
        XCTAssertEqual(hidden, #"{"agentId":null,"t":"presence","visible":false}"#)
    }

    func testPresenceSaysWhyItIsNotVisible() {
        XCTAssertEqual(ClientFrame.presence(visible: false, agentId: nil, why: "hidden").encoded(), #"{"agentId":null,"t":"presence","visible":false,"why":"hidden"}"#)
        XCTAssertEqual(ClientFrame.presence(visible: false, agentId: "rvn", why: "idle").encoded(), #"{"agentId":"rvn","t":"presence","visible":false,"why":"idle"}"#)
        XCTAssertEqual(ClientFrame.presence(visible: true, agentId: "rvn", why: "idle").encoded(), #"{"agentId":"rvn","t":"presence","visible":true}"#)
    }

    func testWithClientId() {
        XCTAssertEqual(ClientFrame.send(agentId: "a", text: "t", clientId: "old").with(clientId: "new").clientId, "new")
        XCTAssertEqual(ClientFrame.read(agentId: "a").with(clientId: "new"), .read(agentId: "a"))
        XCTAssertNil(ClientFrame.pong.clientId)
    }

    func testUsageRefresh() {
        XCTAssertEqual(ClientFrame.usageRefresh.encoded(), #"{"t":"usage.refresh"}"#)
        XCTAssertNil(ClientFrame.usageRefresh.clientId)
        XCTAssertEqual(ClientFrame.usageRefresh.with(clientId: "x"), .usageRefresh)
    }

    func testClientIdsAreUnique() {
        let ids = Set((0..<200).map { _ in ClientID.make() })
        XCTAssertEqual(ids.count, 200)
        XCTAssertEqual(ids.first?.count, 24)
    }
}
