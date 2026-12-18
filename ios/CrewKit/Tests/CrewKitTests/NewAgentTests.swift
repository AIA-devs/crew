import Foundation
import XCTest
@testable import CrewKit

final class NewAgentTests: XCTestCase {
    func v20() throws -> (agents: [AgentView], archived: [ArchivedAgent]?, newAgent: NewAgentInfo?) {
        guard case .snapshot(let agents, _, _, _, _, let archived, let newAgent, _, _) = try Fixture.frame("snapshot-v20.json") else {
            throw XCTSkip("snapshot-v20.json is not a snapshot")
        }
        return (agents, archived, newAgent)
    }

    func catalog() throws -> LookCatalog {
        try XCTUnwrap(v20().newAgent?.looks)
    }

    func testSnapshotCarriesLooksArchivedAndTheCatalogue() throws {
        let snapshot = try v20()
        let rvn = try XCTUnwrap(snapshot.agents.first { $0.id == "rvn" })
        XCTAssertEqual(rvn.look, Look(shape: "round", color: "brown", crest: "tuft"))
        XCTAssertEqual(rvn.baseLook, Look(shape: "tri", color: "blue", crest: "sail"))
        let kesha = try XCTUnwrap(snapshot.agents.first { $0.id == "claude-workers" })
        XCTAssertNil(kesha.look)
        XCTAssertEqual(kesha.baseLook?.key, "tri-violet-gear")
        XCTAssertEqual(snapshot.agents.first { $0.id == "marketing" }?.look?.key, "round-orange-fan")

        let archived = try XCTUnwrap(snapshot.archived)
        XCTAssertEqual(archived.map(\.id), ["sparrow", "old-helper"])
        XCTAssertEqual(archived[0].name, "Воробей")
        XCTAssertEqual(archived[0].look?.key, "round-brown-tuft")
        XCTAssertNil(archived[1].look)
        XCTAssertEqual(archived[1].baseLook?.key, "tri-indigo-sprout")
        XCTAssertNotNil(archived[0].archivedDate)

        let info = try XCTUnwrap(snapshot.newAgent)
        XCTAssertEqual(info.projectsDir, "~/projects")
        XCTAssertEqual(info.looks.version, 1)
        XCTAssertEqual(info.looks.shapes.map(\.id), ["round", "tri"])
        XCTAssertEqual(info.looks.shapes.map(\.label), ["Round", "Triangle"])
        XCTAssertEqual(info.looks.colors.map(\.id), ["pink", "orange", "brown", "green", "teal", "blue", "indigo", "violet"])
        XCTAssertEqual(info.looks.colors[2], LookColor(id: "brown", label: "Brown", base: "#B7794A", deep: "#8F5530", soft: "#F3DCC6"))
        XCTAssertEqual(info.looks.crests.map(\.label), ["Pixel heart", "Antenna", "Sail", "Fan", "Sprout", "Speech bubble", "Gear", "Tuft"])
    }

    func testOlderServerDecodesWithoutTheNewFields() throws {
        guard case .snapshot(let agents, _, _, _, _, let archived, let newAgent, _, _) = try Fixture.frame("snapshot-v19.json") else { return XCTFail("not a snapshot") }
        XCTAssertNil(archived)
        XCTAssertNil(newAgent)
        XCTAssertTrue(agents.allSatisfy { $0.look == nil && $0.baseLook == nil })
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v20.json"))
        XCTAssertEqual(state.archived.count, 2)
        XCTAssertNotNil(state.newAgent)
        state.apply(try Fixture.frame("snapshot-v19.json"))
        XCTAssertEqual(state.archived, [])
        XCTAssertNil(state.newAgent)
    }

    func testLooksDecodeLeniently() throws {
        func agent(_ look: String) -> AgentView? {
            guard case .agent(let agent) = ServerFrame.decode(#"{"t":"agent","agent":{"id":"x","name":"X","look":\#(look)}}"#) else { return nil }
            return agent
        }
        XCTAssertEqual(agent(#"{"shape":"tri","color":"teal","crest":"antenna"}"#)?.look, Look(shape: "tri", color: "teal", crest: "antenna"))
        XCTAssertEqual(agent(#""tri-teal-antenna""#)?.look, Look(shape: "tri", color: "teal", crest: "antenna"))
        XCTAssertNil(agent("null")?.look)
        XCTAssertNil(agent(#"{"shape":"tri","color":"teal"}"#)?.look)
        XCTAssertNil(agent(#"{"shape":"tri","color":"te-al","crest":"gear"}"#)?.look)
        XCTAssertNil(agent(#"{"shape":"","color":"teal","crest":"gear"}"#)?.look)
        XCTAssertNil(agent(#""tri-teal""#)?.look)
        XCTAssertNil(agent("7")?.look)
        XCTAssertEqual(agent("7")?.id, "x")
        XCTAssertEqual(Look.from(key: "round-pink-heart"), Look(shape: "round", color: "pink", crest: "heart"))
        XCTAssertNil(Look.from(key: "round-pink-heart-x"))
        XCTAssertNil(Look.from(key: "round--heart"))
        XCTAssertEqual(Look(shape: "tri", color: "blue", crest: "sail").key, "tri-blue-sail")
    }

    func testCatalogueHelpers() throws {
        let looks = try catalog()
        XCTAssertTrue(looks.contains(Look(shape: "tri", color: "violet", crest: "gear")))
        XCTAssertFalse(looks.contains(Look(shape: "square", color: "violet", crest: "gear")))
        XCTAssertFalse(looks.contains(Look(shape: "tri", color: "red", crest: "gear")))
        XCTAssertFalse(looks.contains(Look(shape: "tri", color: "violet", crest: "wing")))
        XCTAssertEqual(looks.label(Look(shape: "round", color: "green", crest: "bubble")), "Round · Green · Speech bubble")
        XCTAssertEqual(looks.artPath(Look(shape: "round", color: "green", crest: "bubble")), "/art/1/round-green-bubble.png")
        XCTAssertEqual(LookColor.rgb("#FF5C7A"), 0xFF5C7A)
        XCTAssertEqual(LookColor.rgb("8b5cf6"), 0x8B5CF6)
        XCTAssertEqual(LookColor.rgb("#abc"), 0xAABBCC)
        XCTAssertNil(LookColor.rgb("#GG0000"))
        XCTAssertNil(LookColor.rgb(""))
        XCTAssertEqual(looks.color("teal")?.softRGB, 0xC2F2EA)

        var generator = SeededGenerator(seed: 7)
        var seen = Set<String>()
        for _ in 0..<400 {
            let look = try XCTUnwrap(looks.random(using: &generator))
            XCTAssertTrue(looks.contains(look))
            seen.insert(look.key)
        }
        XCTAssertGreaterThan(seen.count, 60)
        let current = Look(shape: "tri", color: "violet", crest: "gear")
        for _ in 0..<200 {
            XCTAssertNotEqual(looks.shuffled(from: current, using: &generator), current)
        }
        let single = LookCatalog(shapes: [LookOption(id: "round", label: "Round")], colors: [LookColor(id: "pink", label: "Pink", base: "#FF5C7A", deep: "#E0365A", soft: "#FFD1DB")], crests: [LookOption(id: "heart", label: "Pixel heart")], version: 2)
        XCTAssertEqual(single.shuffled(from: Look(shape: "round", color: "pink", crest: "heart"), using: &generator), Look(shape: "round", color: "pink", crest: "heart"))
        XCTAssertNil(LookCatalog(shapes: [], colors: [], crests: [], version: 1).random())

        let picked = Look(shape: "round", color: "brown", crest: "tuft")
        let base = Look(shape: "tri", color: "blue", crest: "sail")
        XCTAssertEqual(looks.start(look: picked, baseLook: base), picked)
        XCTAssertEqual(looks.start(look: nil, baseLook: base), base)
        XCTAssertEqual(looks.start(look: Look(shape: "hex", color: "blue", crest: "sail"), baseLook: base), base)
        let random = try XCTUnwrap(looks.start(look: nil, baseLook: nil))
        XCTAssertTrue(looks.contains(random))
    }

    func testArtURLsFollowTheServerAndTheCatalogueVersion() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v20.json"))
        let socket = try XCTUnwrap(URL(string: "wss://box.tail.ts.net:8443/ws"))
        XCTAssertEqual(state.artURL(agentId: "rvn", socket: socket)?.absoluteString, "https://box.tail.ts.net:8443/art/1/round-brown-tuft.png")
        XCTAssertEqual(state.artURL(agentId: "marketing", socket: URL(string: "ws://127.0.0.1:4000/ws"))?.absoluteString, "http://127.0.0.1:4000/art/1/round-orange-fan.png")
        XCTAssertNil(state.artURL(agentId: "claude-workers", socket: socket))
        XCTAssertNil(state.artURL(agentId: "rvn", socket: nil))
        XCTAssertEqual(state.artURL(agentId: "sparrow", socket: socket)?.absoluteString, "https://box.tail.ts.net:8443/art/1/round-brown-tuft.png")
        XCTAssertEqual(Set(state.artURLs(socket: socket).keys), ["rvn", "marketing", "sparrow"])
        XCTAssertEqual(state.lookStart(agentId: "rvn"), Look(shape: "round", color: "brown", crest: "tuft"))
        XCTAssertEqual(state.lookStart(agentId: "claude-workers"), Look(shape: "tri", color: "violet", crest: "gear"))
        let url = try XCTUnwrap(state.artURL(agentId: "rvn", socket: socket))
        XCTAssertEqual(ArtEndpoint.cacheName(url), "box.tail.ts.net-8443-art-1-round-brown-tuft.png")
        state.apply(try Fixture.frame("snapshot-v19.json"))
        XCTAssertNil(state.artURL(agentId: "rvn", socket: socket))
        XCTAssertEqual(state.artURLs(socket: socket), [:])
        XCTAssertNil(state.lookStart(agentId: "rvn"))
    }

    func testSlugFollowsTheServerRule() {
        let cases: [(String, String)] = [
            ("Marketing", "marketing"),
            ("  Marketing   Team ", "marketing-team"),
            ("Маркетинг", "marketing"),
            ("Жёлтый Щит", "zheltyy-shchit"),
            ("Хочу Цветы, Чай!", "khochu-tsvety-chay"),
            ("Объявления и Подъезд", "obyavleniya-i-podezd"),
            ("Эхо Юла Яма", "ekho-yula-yama"),
            ("Claude Workers 2", "claude-workers-2"),
            ("RVN", "rvn"),
            ("--a__b--", "a-b"),
            ("!!!", ""),
            ("   ", ""),
            ("Café ☕️ crew", "caf-crew"),
            (String(repeating: "abcdefghij", count: 5), "abcdefghijabcdefghijabcdefghijabcdefghij"),
            (String(repeating: "a", count: 39) + " b", String(repeating: "a", count: 39)),
            ("Щщщщщщщщщщ", "shchshchshchshchshchshchshchshchshchshch"),
            ("!" + String(repeating: "a", count: 41), String(repeating: "a", count: 40)),
            ("Ёлка йод", "elka-yod"),
            ("Мой Помощник", "moy-pomoshchnik"),
            ("Хорошая щука", "khoroshaya-shchuka"),
            ("Объявления и цены", "obyavleniya-i-tseny"),
            ("Ёжик в тумане", "ezhik-v-tumane"),
            ("Чайник-2", "chaynik-2"),
            ("Юла · Эхо", "yula-ekho"),
            ("Їжак Ґава", "yizhak-gava"),
            ("Єва і Ўладзь", "yeva-i-uladz"),
            ("RVN / HeartBit!", "rvn-heartbit"),
            ("Café", "caf"),
            ("ъь", ""),
            (String(repeating: "x", count: 45), String(repeating: "x", count: 40)),
            ("Жизнь и Щука", "zhizn-i-shchuka"),
            ("Чат-бот №1!", "chat-bot-1"),
            ("Объявления Юли", "obyavleniya-yuli"),
            ("Хороший Ёж", "khoroshiy-ezh"),
            ("Цех Ыэя", "tsekh-yeya"),
            ("  --Hi there--  ", "hi-there"),
            (String(repeating: "a", count: 39) + " b c", String(repeating: "a", count: 39)),
            ("!!! ???", ""),
            (String(repeating: "я", count: 32), String(repeating: "ya", count: 20)),
        ]
        for (name, slug) in cases {
            XCTAssertEqual(AgentSlug.of(name), slug, name)
            XCTAssertLessThanOrEqual(AgentSlug.of(name).count, 40)
        }
    }

    func testDraftAndFolderLine() throws {
        var draft = NewAgentDraft()
        XCTAssertFalse(draft.isFilled)
        XCTAssertNil(draft.request)
        XCTAssertEqual(draft.folder(projectsDir: "~/projects"), FolderLine(text: "Folder: ~/projects/marketing", tone: .example))
        draft.name = "!!!"
        XCTAssertEqual(draft.folder(projectsDir: "~/projects"), FolderLine(text: "The name needs a letter or a digit.", tone: .warning))
        draft.area = "Something"
        XCTAssertFalse(draft.isFilled)
        draft.area = ""
        draft.name = "  Маркетинг   и  PR "
        XCTAssertEqual(draft.cleanName, "Маркетинг и PR")
        XCTAssertEqual(draft.slug, "marketing-i-pr")
        XCTAssertEqual(draft.folder(projectsDir: "~/projects"), FolderLine(text: "Folder: ~/projects/marketing-i-pr", tone: .normal))
        XCTAssertEqual(draft.folder(projectsDir: "/srv/work//").text, "Folder: /srv/work/marketing-i-pr")
        XCTAssertEqual(draft.folder(projectsDir: "").text, "Folder: ~/projects/marketing-i-pr")
        XCTAssertEqual(draft.folder(projectsDir: "/").text, "Folder: /marketing-i-pr")
        XCTAssertFalse(draft.isFilled)
        draft.area = " \n "
        XCTAssertFalse(draft.canCreate(creating: false))
        draft.area = "  Ведёт рассылки.\nПишет посты.  "
        XCTAssertTrue(draft.isFilled)
        XCTAssertFalse(draft.canCreate(creating: false))
        draft.look = Look(shape: "round", color: "orange", crest: "fan")
        XCTAssertTrue(draft.canCreate(creating: false))
        XCTAssertFalse(draft.canCreate(creating: true))
        XCTAssertEqual(draft.request, NewAgentRequest(name: "Маркетинг и PR", look: Look(shape: "round", color: "orange", crest: "fan"), area: "Ведёт рассылки.\nПишет посты.", persona: nil))
        draft.persona = "  Весёлый  "
        XCTAssertEqual(draft.request?.persona, "Весёлый")
        draft.name = String(repeating: "Щ", count: 40)
        draft.area = String(repeating: "a", count: 4100)
        draft.persona = String(repeating: "😀", count: 800)
        draft.cap()
        XCTAssertEqual(draft.name.count, 32)
        XCTAssertEqual(draft.area.count, 4000)
        XCTAssertEqual(draft.persona.utf16.count, 1500)
        XCTAssertNil(NewAgentText.counter(String(repeating: "a", count: 3199), limit: 4000))
        XCTAssertEqual(NewAgentText.counter(String(repeating: "a", count: 3200), limit: 4000), "3200 / 4000")
        XCTAssertEqual(NewAgentText.counter(String(repeating: "a", count: 1500), limit: 1500), "1500 / 1500")
        XCTAssertEqual(NewAgentText.restored("Воробей"), "Воробей is back in the list.")
        let looked = AgentView(id: "m", name: "M", look: Look(shape: "tri", color: "orange", crest: "fan"))
        let catalog = try catalog()
        XCTAssertEqual(NewAgentText.lookLabel(looked, catalog: catalog, hasArt: true), "Triangle · Orange · Fan")
        XCTAssertEqual(NewAgentText.lookLabel(AgentView(id: "rvn", name: "RVN"), catalog: catalog, hasArt: true), "Original art")
        XCTAssertEqual(NewAgentText.lookLabel(AgentView(id: "x", name: "X"), catalog: catalog, hasArt: false), "No look set")
    }

    func testClientFramesCarryTheNonce() {
        let look = Look(shape: "round", color: "orange", crest: "fan")
        let create = jsonObject(ClientFrame.agentCreate(nonce: "n1", name: "Marketing", look: look, area: "Posts.", persona: nil).encoded())
        XCTAssertEqual(Set(create.keys), ["t", "nonce", "name", "look", "area", "persona"])
        XCTAssertEqual(create["t"] as? String, "agent.create")
        XCTAssertEqual(create["nonce"] as? String, "n1")
        XCTAssertEqual(create["name"] as? String, "Marketing")
        XCTAssertEqual(create["area"] as? String, "Posts.")
        XCTAssertTrue(create["persona"] is NSNull)
        XCTAssertEqual(create["look"] as? [String: String], ["shape": "round", "color": "orange", "crest": "fan"])
        let withPersona = jsonObject(ClientFrame.agentCreate(nonce: "n1", name: "M", look: look, area: "A", persona: "Calm").encoded())
        XCTAssertEqual(withPersona["persona"] as? String, "Calm")
        let link = "https://app.t3.codes/threads/local/example"
        var voiceDraft = NewAgentDraft(name: "Discussion", look: look)
        voiceDraft.voiceChat = true
        voiceDraft.threadUrl = link
        XCTAssertEqual(voiceDraft.request?.threadUrl, link)
        XCTAssertFalse(voiceDraft.request?.area.isEmpty ?? true)
        let linked = jsonObject(ClientFrame.agentCreate(nonce: "n1", name: "Discussion", look: look, area: "Discuss.", persona: nil, threadUrl: link).encoded())
        XCTAssertEqual(linked["threadUrl"] as? String, link)

        let looked = jsonObject(ClientFrame.agentLook(nonce: "n2", agentId: "rvn", look: look).encoded())
        XCTAssertEqual(Set(looked.keys), ["t", "nonce", "agentId", "look"])
        XCTAssertEqual(looked["t"] as? String, "agent.look")
        XCTAssertEqual(looked["agentId"] as? String, "rvn")
        XCTAssertEqual(looked["look"] as? [String: String], ["shape": "round", "color": "orange", "crest": "fan"])

        let archive = jsonObject(ClientFrame.agentArchive(nonce: "n3", agentId: "rvn").encoded())
        XCTAssertEqual(archive as? [String: String], ["t": "agent.archive", "nonce": "n3", "agentId": "rvn"])
        let restore = jsonObject(ClientFrame.agentRestore(nonce: "n4", agentId: "sparrow").encoded())
        XCTAssertEqual(restore as? [String: String], ["t": "agent.restore", "nonce": "n4", "agentId": "sparrow"])
        XCTAssertNil(ClientFrame.agentArchive(nonce: "n3", agentId: "rvn").clientId)
        XCTAssertEqual(ClientFrame.agentArchive(nonce: "n3", agentId: "rvn").with(clientId: "c"), .agentArchive(nonce: "n3", agentId: "rvn"))
    }

    func testServerFramesDecode() throws {
        XCTAssertEqual(ServerFrame.decode(#"{"t":"agent.result","nonce":"n1","ok":true,"agentId":"marketing"}"#), .agentResult(nonce: "n1", ok: true, agentId: "marketing", error: nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"agent.result","nonce":"n1","ok":false,"error":"Name: 1 to 32 characters."}"#), .agentResult(nonce: "n1", ok: false, agentId: nil, error: "Name: 1 to 32 characters."))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"agent.result","nonce":"n1","ok":"yes","error":"","agentId":""}"#), .agentResult(nonce: "n1", ok: false, agentId: nil, error: nil))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"agent.result","ok":true}"#), .unknown(type: "agent.result"))
        XCTAssertEqual(try Fixture.frame("agent-removed.json"), .agentRemoved(agentId: "rvn"))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"agent.removed"}"#), .unknown(type: "agent.removed"))
        guard case .archived(let list) = try Fixture.frame("archived.json") else { return XCTFail("not archived") }
        XCTAssertEqual(list.map(\.id), ["sparrow", "old-helper"])
        XCTAssertEqual(ServerFrame.decode(#"{"t":"archived","archived":[]}"#), .archived([]))
        XCTAssertEqual(ServerFrame.decode(#"{"t":"archived"}"#), .unknown(type: "archived"))
        XCTAssertEqual(ServerFrame.agentResult(nonce: "n", ok: true, agentId: nil, error: nil).type, "agent.result")
        XCTAssertEqual(ServerFrame.agentRemoved(agentId: "x").type, "agent.removed")
        XCTAssertEqual(ServerFrame.archived([]).type, "archived")
        guard case .agent(let agent) = try Fixture.frame("agent-v20.json") else { return XCTFail("not an agent") }
        XCTAssertEqual(agent.look?.key, "round-orange-fan")
        XCTAssertNil(agent.baseLook)
    }

    func testStateDropsARemovedAgentAndFollowsTheArchivedList() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v20.json"))
        XCTAssertNotNil(state.agent("rvn"))
        XCTAssertFalse(state.messages(for: "rvn").isEmpty)
        state.memory["rvn"] = MemoryView(agentId: "rvn")
        state.apply(.agentRemoved(agentId: "rvn"))
        XCTAssertNil(state.agent("rvn"))
        XCTAssertEqual(state.messages(for: "rvn"), [])
        XCTAssertNil(state.memory["rvn"])
        XCTAssertFalse(state.calls.values.contains { $0.agentId == "rvn" })
        XCTAssertFalse(state.inbox.contains { $0.agentId == "rvn" })
        XCTAssertEqual(state.agents.count, 5)
        state.apply(.agentRemoved(agentId: "nobody"))
        XCTAssertEqual(state.agents.count, 5)

        state.apply(.archived([ArchivedAgent(id: "rvn", name: "RVN", archivedAt: "2026-12-04T11:00:00.000Z", baseLook: Look(shape: "tri", color: "blue", crest: "sail"))]))
        XCTAssertEqual(state.archived.map(\.id), ["rvn"])

        guard case .agent(let marketing) = try Fixture.frame("agent-v20.json") else { return XCTFail("not an agent") }
        var restored = marketing
        restored.id = "rvn"
        restored.name = "RVN"
        state.apply(.agent(restored))
        XCTAssertNotNil(state.agent("rvn"))
        state.apply(.archived([]))
        XCTAssertEqual(state.archived, [])
        state.apply(.agentResult(nonce: "n", ok: true, agentId: "rvn", error: nil))
        XCTAssertEqual(state.agents.count, 6)
    }

    func testArchivedLinesAndTexts() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let now = try XCTUnwrap(CrewDate.parse("2026-12-04T15:00:00.000Z"))
        XCTAssertEqual(NewAgentText.archived("2026-12-04T09:00:00.000Z", now: now, calendar: calendar), "archived today")
        XCTAssertEqual(NewAgentText.archived("2026-12-03T23:00:00.000Z", now: now, calendar: calendar), "archived yesterday")
        XCTAssertEqual(NewAgentText.archived("2026-11-20T12:00:00.000Z", now: now, calendar: calendar), "archived November 20")
        XCTAssertEqual(NewAgentText.archived("2025-11-20T12:00:00.000Z", now: now, calendar: calendar), "archived November 20, 2025")
        XCTAssertEqual(NewAgentText.archived("", now: now, calendar: calendar), "archived")
        XCTAssertEqual(NewAgentText.archiveQuestion("RVN"), "Archive RVN?")
        XCTAssertEqual(NewAgentText.archivePrompt("RVN"), "Archive RVN? Its chat, memory, project folder and T3 project stay. You can bring it back from New agent → Archived.")
        XCTAssertEqual(LookChoice.save(current: nil, picked: nil), .close)
        let look = Look(shape: "tri", color: "blue", crest: "sail")
        XCTAssertEqual(LookChoice.save(current: look, picked: look), .close)
        XCTAssertEqual(LookChoice.save(current: nil, picked: look), .send(look))
        XCTAssertEqual(LookChoice.save(current: Look(shape: "round", color: "blue", crest: "sail"), picked: look), .send(look))
        XCTAssertEqual(AgentResult.ok(agentId: "m").agentId, "m")
        XCTAssertNil(AgentResult.ok(agentId: "").agentId)
        XCTAssertTrue(AgentResult.ok(agentId: "").isOK)
        XCTAssertNil(AgentResult.ok(agentId: "m").error)
        XCTAssertEqual(AgentResult.rejected("Pick a look.").error, "Pick a look.")
        XCTAssertNotNil(AgentResult.offline.error)
        XCTAssertNotNil(AgentResult.dropped.error)
        XCTAssertNotNil(AgentResult.timedOut.error)
    }

    func testCacheKeepsTheCatalogueAndTheArchivedList() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v20.json"))
        let data = try SnapshotStore.encode(CachedCrew(state: state, server: "ws://a/ws"))
        let restored = try SnapshotStore.decode(data).restored()
        XCTAssertEqual(restored.archived, state.archived)
        XCTAssertEqual(restored.newAgent, state.newAgent)
        XCTAssertEqual(restored.agent("rvn")?.look, Look(shape: "round", color: "brown", crest: "tuft"))
        XCTAssertEqual(restored.agent("rvn")?.baseLook, Look(shape: "tri", color: "blue", crest: "sail"))
        let old = #"{"version":1,"savedAt":0,"agents":[{"id":"rvn","name":"RVN"}],"voices":[],"messages":{}}"#
        let older = try SnapshotStore.decode(Data(old.utf8)).restored()
        XCTAssertEqual(older.archived, [])
        XCTAssertNil(older.newAgent)
        XCTAssertNotNil(older.agent("rvn"))
    }

    func settings(agentTimeout: TimeInterval = 5, landingWait: TimeInterval = 5) -> ConnectionSettings {
        var settings = ConnectionSettings()
        settings.retryBase = 0.02
        settings.retryCap = 0.1
        settings.tickInterval = 0.02
        settings.agentTimeout = agentTimeout
        settings.createTimeout = agentTimeout
        settings.landingWait = landingWait
        return settings
    }

    func openConnection(agentTimeout: TimeInterval = 5, landingWait: TimeInterval = 5) async throws -> (CrewConnection, TransportPool) {
        let snapshot = try Fixture.text("snapshot-v20.json")
        let pool = TransportPool { transport in
            transport.deliver(text: snapshot)
        }
        let connection = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings(agentTimeout: agentTimeout, landingWait: landingWait), factory: { pool.make($0) })
        await connection.start()
        let ready = await eventually { let s = await connection.state; return s.ready && s.connection == .open }
        XCTAssertTrue(ready)
        return (connection, pool)
    }

    func agentFrames(_ transport: FakeTransport?, _ type: String) -> [[String: Any]] {
        (transport?.sentTexts ?? []).map(jsonObject).filter { $0["t"] as? String == type }
    }

    func sentNonce(_ pool: TransportPool, _ type: String, count: Int = 1) async -> String? {
        let sent = await eventually { self.agentFrames(pool.transports.last, type).count >= count }
        guard sent else { return nil }
        return agentFrames(pool.transports.last, type).last?["nonce"] as? String
    }

    func testCreateWaitsForItsOwnResult() async throws {
        let (connection, pool) = try await openConnection()
        let request = NewAgentRequest(name: "Marketing", look: Look(shape: "round", color: "orange", crest: "fan"), area: "Posts and newsletters.", persona: nil)
        async let result = connection.createAgent(request)
        let nonceSent = await sentNonce(pool, "agent.create")
        let nonce = try XCTUnwrap(nonceSent)
        XCTAssertEqual(nonce.count, 24)
        let frame = try XCTUnwrap(agentFrames(pool.transports.last, "agent.create").first)
        XCTAssertEqual(frame["name"] as? String, "Marketing")
        XCTAssertEqual(frame["area"] as? String, "Posts and newsletters.")
        XCTAssertTrue(frame["persona"] is NSNull)
        let transport = try XCTUnwrap(pool.transports.last)
        transport.deliver(text: #"{"t":"agent.result","nonce":"someone-else","ok":false,"error":"Not yours."}"#)
        transport.deliver(text: try Fixture.text("agent-v20.json").replacingOccurrences(of: "\"marketing\"", with: "\"marketing-2\""))
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(nonce)","ok":true,"agentId":"marketing-2"}"#)
        let outcome = await result
        XCTAssertEqual(outcome, .ok(agentId: "marketing-2"))
        let state = await connection.state
        XCTAssertNotNil(state.agent("marketing-2"))

        async let second = connection.createAgent(request)
        let otherSent = await sentNonce(pool, "agent.create", count: 2)
        let other = try XCTUnwrap(otherSent)
        XCTAssertNotEqual(other, nonce)
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(other)","ok":false,"error":"There is already an agent called marketing: pick another name."}"#)
        let refused = await second
        XCTAssertEqual(refused, .rejected("There is already an agent called marketing: pick another name."))

        async let third = connection.archiveAgent(agentId: "rvn")
        let bareSent = await sentNonce(pool, "agent.archive")
        let bare = try XCTUnwrap(bareSent)
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(bare)","ok":false}"#)
        let plain = await third
        XCTAssertEqual(plain, .rejected(AgentResult.refused))
        await connection.stop()
    }

    func testLookArchiveAndRestoreSendTheirFrames() async throws {
        let (connection, pool) = try await openConnection()
        let look = Look(shape: "tri", color: "green", crest: "sprout")
        async let looked = connection.setLook(agentId: "rvn", look: look)
        let lookNonce = await sentNonce(pool, "agent.look")
        let transport = try XCTUnwrap(pool.transports.last)
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(lookNonce))","ok":true,"agentId":"rvn"}"#)
        let lookResult = await looked
        XCTAssertEqual(lookResult, .ok(agentId: "rvn"))
        XCTAssertEqual(agentFrames(transport, "agent.look").first?["look"] as? [String: String], ["shape": "tri", "color": "green", "crest": "sprout"])

        let events = Task { () -> [ServerFrame] in
            var seen: [ServerFrame] = []
            for await event in connection.events {
                if case .frame(let frame) = event {
                    seen.append(frame)
                    if case .archived = frame { return seen }
                }
            }
            return seen
        }
        async let archived = connection.archiveAgent(agentId: "rvn")
        let archiveNonce = await sentNonce(pool, "agent.archive")
        XCTAssertEqual(agentFrames(transport, "agent.archive").first?["agentId"] as? String, "rvn")
        transport.deliver(text: try Fixture.text("agent-removed.json"))
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(archiveNonce))","ok":true,"agentId":"rvn"}"#)
        transport.deliver(text: #"{"t":"archived","archived":[{"id":"rvn","name":"RVN","archivedAt":"2026-12-04T11:00:00.000Z","look":null,"baseLook":null}]}"#)
        let archiveResult = await archived
        XCTAssertEqual(archiveResult, .ok(agentId: "rvn"))
        let seen = await events.value
        XCTAssertTrue(seen.contains(.agentRemoved(agentId: "rvn")))
        XCTAssertFalse(seen.contains { if case .agentResult = $0 { return true } else { return false } })
        let afterArchive = await connection.state
        XCTAssertNil(afterArchive.agent("rvn"))
        XCTAssertEqual(afterArchive.archived.map(\.id), ["rvn"])

        async let restored = connection.restoreAgent(agentId: "rvn")
        let restoreNonce = await sentNonce(pool, "agent.restore")
        XCTAssertEqual(agentFrames(transport, "agent.restore").first?["agentId"] as? String, "rvn")
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(restoreNonce))","ok":false,"error":"rvn has no definition any more: it was removed from the agents file."}"#)
        let restoreResult = await restored
        XCTAssertEqual(restoreResult.error, "rvn has no definition any more: it was removed from the agents file.")
        await connection.stop()
    }

    func testASnapshotAfterARestoreRefreshesTheStateAndKeepsLiveCallPhases() async throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-v20.json"))
        let live = CallView(id: "c9", agentId: "marketing", direction: .outgoing, status: .active, startedAt: "2026-12-04T10:00:00.000Z")
        let callMessage = Message(id: 900, agentId: "marketing", role: .system, kind: .call, body: ["callId": "c9", "direction": "out", "status": "active", "startedAt": "2026-12-04T10:00:00.000Z", "transcript": []], createdAt: "2026-12-04T10:00:00.000Z")
        state.apply(.message(callMessage))
        state.apply(.callPhase(callId: "c9", phase: .thinking))
        state.apply(.callPhase(callId: "gone", phase: .speaking))
        XCTAssertEqual(state.calls["c9"], live)
        guard case .snapshot(let agents, var lists, let rate, let sleep, let inbox, _, let newAgent, _, _) = try Fixture.frame("snapshot-v20.json") else { return XCTFail("not a snapshot") }
        lists["marketing"] = [callMessage]
        lists["sparrow"] = [Message(id: 5, agentId: "sparrow", role: .agent, kind: .text, body: ["text": "Я снова здесь"], createdAt: "2026-12-01T10:00:00.000Z")]
        var restoredAgents = agents
        restoredAgents.append(AgentView(id: "sparrow", name: "Воробей", look: Look(shape: "round", color: "brown", crest: "tuft")))
        let refresh = ServerFrame.snapshot(agents: restoredAgents, messages: lists, speechRate: rate, sleep: sleep, inbox: inbox, archived: [], newAgent: newAgent)
        var reconnect = state
        state.apply(refresh, refresh: true)
        XCTAssertEqual(state.phases, ["c9": .thinking])
        XCTAssertNotNil(state.agent("sparrow"))
        XCTAssertEqual(state.messages(for: "sparrow").count, 1)
        XCTAssertEqual(state.archived, [])
        XCTAssertEqual(state.snapshotCount, 2)
        reconnect.apply(refresh, refresh: false)
        XCTAssertEqual(reconnect.phases, [:])
        var plain = CrewState()
        plain.apply(.callPhase(callId: "c1", phase: .speaking))
        plain.apply(.banner(level: .info, text: "x"), refresh: true)
        XCTAssertEqual(plain.phases, ["c1": .speaking])
    }

    func testTheConnectionAppliesASecondSnapshotOnTheSameSocketAsARefresh() async throws {
        let (connection, pool) = try await openConnection()
        let transport = try XCTUnwrap(pool.transports.last)
        let callMessage = #"{"t":"message","message":{"id":900,"agentId":"marketing","role":"system","kind":"call","createdAt":"2026-12-04T10:00:00.000Z","body":{"callId":"c9","direction":"out","status":"active","startedAt":"2026-12-04T10:00:00.000Z","transcript":[]}}}"#
        transport.deliver(text: callMessage)
        transport.deliver(text: #"{"t":"call.phase","callId":"c9","phase":"thinking"}"#)
        let phased = await eventually { await connection.state.phases["c9"] == .thinking }
        XCTAssertTrue(phased)
        var snapshot = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try Fixture.text("snapshot-v20.json").utf8)) as? [String: Any])
        var messages = try XCTUnwrap(snapshot["messages"] as? [String: Any])
        messages["marketing"] = [try XCTUnwrap((try JSONSerialization.jsonObject(with: Data(callMessage.utf8)) as? [String: Any])?["message"])]
        snapshot["messages"] = messages
        snapshot["archived"] = []
        let text = try XCTUnwrap(String(data: try JSONSerialization.data(withJSONObject: snapshot), encoding: .utf8))
        transport.deliver(text: text)
        let refreshed = await eventually { let s = await connection.state; return s.snapshotCount == 2 && s.archived.isEmpty }
        XCTAssertTrue(refreshed)
        let afterRefresh = await connection.state
        XCTAssertEqual(afterRefresh.phases["c9"], .thinking)
        transport.close()
        let reopened = await eventually { pool.transports.count >= 2 }
        XCTAssertTrue(reopened)
        let reconnected = await eventually { await connection.state.snapshotCount == 3 }
        XCTAssertTrue(reconnected)
        let afterReconnect = await connection.state
        XCTAssertEqual(afterReconnect.phases, [:])
        await connection.stop()
    }

    func testTheServersOwnSnapshotDecodes() throws {
        var state = CrewState()
        state.apply(try Fixture.frame("snapshot-server-v20.json"))
        let marketing = try XCTUnwrap(state.agent("marketing"))
        XCTAssertEqual(marketing.look, Look(shape: "round", color: "orange", crest: "fan"))
        XCTAssertNil(marketing.baseLook)
        XCTAssertNil(state.agent("rvn")?.look)
        XCTAssertEqual(state.archived.map(\.id), ["sparrow"])
        XCTAssertEqual(state.archived.first?.look, Look(shape: "tri", color: "brown", crest: "tuft"))
        XCTAssertNotNil(state.archived.first?.archivedDate)
        let info = try XCTUnwrap(state.newAgent)
        XCTAssertEqual(info.projectsDir, "~/projects")
        XCTAssertEqual(info.looks.version, 1)
        XCTAssertEqual(info.looks.shapes.map(\.label), ["Round", "Triangle"])
        XCTAssertEqual(info.looks.colors.count, 8)
        XCTAssertEqual(info.looks.crests.map(\.id), ["heart", "antenna", "sail", "fan", "sprout", "bubble", "gear", "tuft"])
        XCTAssertTrue(info.looks.colors.allSatisfy { $0.baseRGB != nil && $0.deepRGB != nil && $0.softRGB != nil })
        XCTAssertEqual(info.looks.label(marketing.look!), "Round · Orange · Fan")
        let socket = URL(string: "ws://box:4830/ws")!
        XCTAssertEqual(state.artURL(agentId: "marketing", socket: socket)?.absoluteString, "http://box:4830/art/1/round-orange-fan.png")
        XCTAssertEqual(state.artURLs(socket: socket)["sparrow"]?.absoluteString, "http://box:4830/art/1/tri-brown-tuft.png")
        XCTAssertNil(state.artURLs(socket: socket)["rvn"])
        XCTAssertEqual(state.messages(for: "marketing").last?.role, .agent)
    }

    func testTheDefaultTimeoutsAreTheWebs() {
        let settings = ConnectionSettings()
        XCTAssertEqual(settings.createTimeout, 90)
        XCTAssertEqual(settings.agentTimeout, 20)
        XCTAssertEqual(settings.landingWait, 5)
    }

    func testAnOKWaitsForTheAgentToLandAtMostAWhile() async throws {
        let (connection, pool) = try await openConnection()
        let transport = try XCTUnwrap(pool.transports.last)
        let done = Landed()
        let request = NewAgentRequest(name: "Marketing", look: Look(shape: "round", color: "orange", crest: "fan"), area: "Posts.", persona: nil)
        let created = Task { () -> AgentResult in
            let result = await connection.createAgent(request)
            await done.set()
            return result
        }
        let nonceSent = await sentNonce(pool, "agent.create")
        transport.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(nonceSent))","ok":true,"agentId":"marketing-2"}"#)
        try await Task.sleep(nanoseconds: 200_000_000)
        let early = await done.value
        XCTAssertFalse(early)
        transport.deliver(text: try Fixture.text("agent-v20.json").replacingOccurrences(of: "\"marketing\"", with: "\"marketing-2\""))
        let outcome = await created.value
        XCTAssertEqual(outcome, .ok(agentId: "marketing-2"))
        let state = await connection.state
        XCTAssertNotNil(state.agent("marketing-2"))
        await connection.stop()

        let (quick, quickPool) = try await openConnection(landingWait: 0.2)
        async let archived = quick.archiveAgent(agentId: "rvn")
        let archiveNonce = await sentNonce(quickPool, "agent.archive")
        quickPool.transports.last?.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(archiveNonce))","ok":true}"#)
        let archiveResult = await archived
        XCTAssertEqual(archiveResult, .ok(agentId: "rvn"))
        let stillThere = await quick.state
        XCTAssertNotNil(stillThere.agent("rvn"))

        async let restored = quick.restoreAgent(agentId: "sparrow")
        let restoreNonce = await sentNonce(quickPool, "agent.restore")
        quickPool.transports.last?.deliver(text: #"{"t":"agent.result","nonce":"\#(try XCTUnwrap(restoreNonce))","ok":true,"agentId":"sparrow"}"#)
        quickPool.transports.last?.close()
        let restoreResult = await restored
        XCTAssertEqual(restoreResult, .ok(agentId: "sparrow"))
        await quick.stop()
    }

    func testOfflineDroppedAndTimedOut() async throws {
        let snapshot = try Fixture.text("snapshot-v20.json")
        let idle = CrewConnection(url: URL(string: "ws://test/ws")!, settings: settings(), factory: { _ in FakeTransport(failConnect: true) })
        let offline = await idle.archiveAgent(agentId: "rvn")
        XCTAssertEqual(offline, .offline)

        let (connection, pool) = try await openConnection(agentTimeout: 0.3)
        let timedOut = await connection.restoreAgent(agentId: "sparrow")
        XCTAssertEqual(timedOut, .timedOut)

        let (other, otherPool) = try await openConnection()
        async let dropped = other.setLook(agentId: "rvn", look: Look(shape: "tri", color: "blue", crest: "sail"))
        _ = await sentNonce(otherPool, "agent.look")
        otherPool.transports.last?.close()
        let droppedResult = await dropped
        XCTAssertEqual(droppedResult, .dropped)
        _ = snapshot
        _ = pool
        await connection.stop()
        await other.stop()
    }
}

actor Landed {
    private(set) var value = false

    func set() {
        value = true
    }
}

struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed == 0 ? 0x9E3779B97F4A7C15 : seed
    }

    mutating func next() -> UInt64 {
        state ^= state << 13
        state ^= state >> 7
        state ^= state << 17
        return state
    }
}
