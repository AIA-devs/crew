import Foundation
import XCTest
@testable import CrewKit

final class SubscriptionTests: XCTestCase {
    let server = URL(string: "ws://example.invalid/ws")!

    func testReadOnlyAccountAndBirdDataNeverEnterCrewState() throws {
        let wire = #"""
        {
          "t":"subscriptions.result","nonce":"a","ok":true,"projectsError":"Partial results",
          "accounts":[{"id":"a","name":"Demo","driver":"Demo","instances":[{"id":"main","name":"Studio","enabled":true}],
            "plan":"Standard","status":"stale","checkedAt":"2026-03-03T11:00:00Z",
            "limits":[{"label":"Session","scope":"model-1","usedPercent":35.5,"resetsAt":"2026-03-03T12:00:00Z"}],
            "projects":["Orbit","Branch"]}],
          "birds":[{"agentId":"blue","name":"Blue","project":"Orbit","revision":"r1",
            "instanceId":"main","model":"model-1","nextInstanceId":"main","nextModel":"model-2",
            "modelChoices":["model-1","model-2"],"voiceId":"sample","allowSelfChanges":false}],
          "voices":[{"id":"sample","name":"Sample"}]
        }
        """#
        let frame = try XCTUnwrap(ServerFrame.decode(wire))
        guard case .subscriptionsResult("a", .loaded(let data)) = frame else { return XCTFail("Missing data") }
        XCTAssertEqual(data.accounts.first?.status, .stale)
        XCTAssertEqual(data.accounts.first?.limits.first?.usedPercent, 35.5)
        XCTAssertEqual(data.accounts.first?.limits.first?.scope, "model-1")
        XCTAssertEqual(data.accounts.first?.projects, ["Orbit", "Branch"])
        XCTAssertEqual(data.accounts.first?.routeLines(for: data.birds), [])
        XCTAssertEqual(data.projectsError, "Partial results")
        XCTAssertEqual(data.birds.first?.model, "model-1")
        XCTAssertEqual(data.birds.first?.nextModel, "model-2")
        XCTAssertEqual(data.instanceName(data.birds.first?.instanceId), "Studio (main)")
        var state = CrewState()
        state.apply(frame)
        XCTAssertEqual(state, CrewState())
        state.apply(try XCTUnwrap(ServerFrame.decode(#"{"t":"subscriptions.changed"}"#)))
        XCTAssertEqual(state.subscriptionsVersion, 1)
        let bad = ServerFrame.decode(#"{"t":"subscriptions.result","nonce":"bad","ok":true}"#)
        guard case .subscriptionsResult("bad", .failed)? = bad else { return XCTFail("Accepted a partial reply") }
    }

    func testRoutesGroupNamesByRoleWithoutAssumingCurrentUse() throws {
        let wire = #"""
        {
          "accounts":[{"id":"a","name":"Demo","driver":"Demo","instances":[{"id":"demo","name":"Pool account","enabled":true,"proxy":true}],
            "status":"unavailable","limits":[],"projects":["Orbit"],"routes":[
              {"agentId":"green","role":"sub"},{"agentId":"blue","role":"fallback"},
              {"agentId":"green","role":"next"},{"agentId":"blue","role":"sub"},
              {"agentId":"green","role":"sub"},{"agentId":"removed","role":"fallback"},{"agentId":"blue","role":"proxy"}
            ]}],
          "birds":[{"agentId":"blue","name":"Blue","project":"Orbit","revision":"r1","modelChoices":[],"allowSelfChanges":false},
                   {"agentId":"green","name":"Green","project":"Orbit","revision":"r2","modelChoices":[],"allowSelfChanges":false}],
          "voices":[]
        }
        """#
        let view = try JSONDecoder().decode(Subscriptions.self, from: Data(wire.utf8))
        XCTAssertEqual(view.accounts.first?.routeLines(for: view.birds), ["Next turn · Green", "Fallback · Blue", "Sub-agents · Blue, Green", "Via proxy (possible) · Blue"])
        XCTAssertNil(view.accounts.first?.directInstance("demo"))
        XCTAssertEqual(view.instanceName("demo"), "demo")
    }

    func testWritesContainExactlyOneSetting() {
        for (change, key, value) in [(BirdChange.model("fast"), "model", JSONValue.string("fast")),
                                     (.voice("nova"), "voiceId", .string("nova")),
                                     (.allowSelfChanges(false), "allowSelfChanges", .bool(false))] {
            let frame = ClientFrame.subscriptions(nonce: "a", request: .set(agentId: "blue", revision: "r", change: change))
            XCTAssertEqual(frame.json, ["t": "subscriptions.set", "nonce": "a", "agentId": "blue", "revision": "r", key: value])
            XCTAssertNil(frame.clientId)
        }
    }

    func testNonceRejectionTimeoutAndServerChange() async throws {
        let snapshot = try Fixture.text("snapshot-empty.json")
        let pool = TransportPool { transport in transport.deliver(text: snapshot) }
        var settings = ConnectionSettings()
        settings.subscriptionsTimeout = 1
        let connection = CrewConnection(url: server, settings: settings, factory: { pool.make($0) })
        let offline = await connection.subscriptions(.get(), server: server)
        XCTAssertEqual(offline, .offline)
        await connection.start()
        _ = await eventually { await connection.state.isLive }
        let transport = try XCTUnwrap(pool.transports.first)
        let request = Task { await connection.subscriptions(.get(refresh: true), server: server) }
        _ = await eventually { transport.sentTypes.contains("subscriptions.get") }
        let raw = try XCTUnwrap(transport.sentTexts.first { $0.contains("subscriptions.get") })
        let nonce = try XCTUnwrap(jsonObject(raw)["nonce"] as? String)
        transport.deliver(text: #"{"t":"subscriptions.result","nonce":"other","ok":false,"error":"wrong"}"#)
        transport.deliver(text: #"{"t":"subscriptions.result","nonce":"\#(nonce)","ok":false,"error":"changed"}"#)
        let rejected = await request.value
        XCTAssertEqual(rejected, .failed("changed"))
        let timedOut = await connection.subscriptions(.get(), server: server)
        XCTAssertEqual(timedOut, .timedOut)
        let write = Task { await connection.subscriptions(.set(agentId: "blue", revision: "r", change: .voice("nova")), server: server) }
        _ = await eventually { transport.sentTypes.contains("subscriptions.set") }
        await connection.setURL(URL(string: "ws://remote.invalid/ws")!)
        let dropped = await write.value
        XCTAssertEqual(dropped, .dropped)
        _ = await eventually { await connection.state.isLive }
        let old = await connection.subscriptions(.get(), server: server)
        XCTAssertEqual(old, .offline)
        XCTAssertFalse(pool.transports.last?.sentTypes.contains("subscriptions.set") ?? true)
        await connection.stop()
    }
}
