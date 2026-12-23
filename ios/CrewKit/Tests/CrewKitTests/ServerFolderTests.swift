import Foundation
import XCTest
@testable import CrewKit

final class ServerFolderTests: XCTestCase {
    let docsJSON: String = #"""
    { "ok": true, "kind": "folder", "path": "/home/u/projects/crew/docs", "display": "~/projects/crew/docs", "name": "docs",
      "parent": "/home/u/projects/crew",
      "crumbs": [ { "name": "Projects", "path": "/home/u/projects" }, { "name": "Crew", "path": "/home/u/projects/crew" }, { "name": "docs", "path": "/home/u/projects/crew/docs" } ],
      "entries": [ { "name": "research", "path": "/home/u/projects/crew/docs/research", "kind": "folder", "modifiedAt": "2026-12-05T10:00:00.000Z" },
                   { "name": "MAC.md", "path": "/home/u/projects/crew/docs/MAC.md", "kind": "file", "size": 12034, "modifiedAt": "2026-12-05T10:00:00.000Z" },
                   { "name": "latest", "path": "/home/u/projects/crew/docs/latest", "kind": "folder", "link": true, "modifiedAt": "2026-12-05T10:00:00.000Z" } ],
      "total": 3, "hidden": 2, "truncated": false }
    """#

    let workspaceJSON: String = #"""
    { "ok": true, "kind": "workspace", "path": "", "display": "Workspace", "name": "Workspace", "parent": null, "crumbs": [],
      "entries": [ { "name": "Claude Workers", "path": "/home/u/projects/claude-workers", "display": "~/projects/claude-workers", "kind": "folder", "place": "project", "agentId": "claude-workers" },
                   { "name": "Projects", "path": "/home/u/projects", "display": "~/projects", "kind": "folder", "place": "projects" },
                   { "name": "Temp", "path": "/tmp", "display": "/tmp", "kind": "folder", "place": "temp" } ],
      "total": 3, "hidden": 0, "truncated": false }
    """#

    func folder(_ json: String) throws -> ServerFolder {
        guard case .folder(let folder) = try XCTUnwrap(ServerFileResponse.decode(Data(json.utf8))) else {
            XCTFail("not a folder")
            throw CancellationError()
        }
        return folder
    }

    func listing(_ path: String, crumbs: [ServerFolderCrumb] = [], _ entries: [ServerFolderEntry], hidden: Int = 0, truncated: Bool = false, total: Int? = nil) -> ServerFolder {
        ServerFolder(path: path, display: path.replacingOccurrences(of: "/home/u", with: "~"), crumbs: crumbs, entries: entries, total: total, hidden: hidden, truncated: truncated)
    }

    func dir(_ path: String) -> ServerFolderEntry {
        ServerFolderEntry(path: path, kind: .folder)
    }

    func file(_ path: String, size: Int = 1) -> ServerFolderEntry {
        ServerFolderEntry(path: path, kind: .file, size: size)
    }

    func shape(_ tree: ServerFolderTree) -> [String] {
        tree.rows.map { (row: ServerFolderRow) -> String in
            let pad: String = String(repeating: "  ", count: row.depth)
            switch row.kind {
            case .entry(let entry, let state, _):
                switch state {
                case .file: return pad + entry.name
                case .closed: return pad + entry.name + "/ >"
                case .open: return pad + entry.name + "/ v"
                case .loading: return pad + entry.name + "/ …"
                case .failed(let message): return pad + entry.name + "/ ! " + message
                }
            case .note(let text):
                return pad + "(" + text + ")"
            }
        }
    }

    func testDecodesAFolder() throws {
        let docs = try folder(docsJSON)
        XCTAssertFalse(docs.isWorkspace)
        XCTAssertEqual(docs.path, "/home/u/projects/crew/docs")
        XCTAssertEqual(docs.display, "~/projects/crew/docs")
        XCTAssertEqual(docs.name, "docs")
        XCTAssertEqual(docs.parent, "/home/u/projects/crew")
        XCTAssertEqual(docs.crumbs, [ServerFolderCrumb(name: "Projects", path: "/home/u/projects"), ServerFolderCrumb(name: "Crew", path: "/home/u/projects/crew"), ServerFolderCrumb(name: "docs", path: "/home/u/projects/crew/docs")])
        XCTAssertEqual(docs.entries.count, 3)
        XCTAssertEqual(docs.entries[0], ServerFolderEntry(name: "research", path: "/home/u/projects/crew/docs/research", kind: .folder, modifiedAt: "2026-12-05T10:00:00.000Z"))
        XCTAssertEqual(docs.entries[1].size, 12034)
        XCTAssertEqual(docs.entries[1].kind, .file)
        XCTAssertFalse(docs.entries[1].link)
        XCTAssertTrue(docs.entries[2].link)
        XCTAssertTrue(docs.entries[2].isFolder)
        XCTAssertEqual(docs.total, 3)
        XCTAssertEqual(docs.hidden, 2)
        XCTAssertFalse(docs.truncated)
        XCTAssertEqual(docs.notes, ["2 items are closed: keys, settings and hidden files."])
    }

    func testDecodesTheWorkspace() throws {
        let workspace = try folder(workspaceJSON)
        XCTAssertTrue(workspace.isWorkspace)
        XCTAssertEqual(workspace.path, "")
        XCTAssertEqual(workspace.name, "Workspace")
        XCTAssertNil(workspace.parent)
        XCTAssertEqual(workspace.crumbs, [])
        XCTAssertEqual(workspace.entries.map(\.name), ["Claude Workers", "Projects", "Temp"])
        XCTAssertEqual(workspace.entries[0].display, "~/projects/claude-workers")
        XCTAssertEqual(workspace.entries[0].place, "project")
        XCTAssertEqual(workspace.entries[0].agentId, "claude-workers")
        XCTAssertNil(workspace.entries[1].agentId)
        XCTAssertEqual(workspace.notes, [])
    }

    func testDecodesFoldersLeniently() throws {
        let bare = try folder(#"{"ok":true,"kind":"folder","path":"/srv/a/b"}"#)
        XCTAssertEqual(bare.name, "b")
        XCTAssertEqual(bare.display, "/srv/a/b")
        XCTAssertNil(bare.parent)
        XCTAssertEqual(bare.entries, [])
        XCTAssertEqual(bare.total, 0)
        XCTAssertEqual(bare.notes, ["This folder is empty."])
        let odd = try folder(#"{"ok":true,"kind":"folder","path":"/srv/a","parent":7,"crumbs":"x","hidden":"two","truncated":"yes","total":1,"entries":[{"name":"x"},{"path":"/srv/a/y","kind":"socket","size":-4,"modifiedAt":1764670000000},{"path":"/srv/a/z","kind":"folder","link":"yes"},7]}"#)
        XCTAssertNil(odd.parent)
        XCTAssertEqual(odd.crumbs, [])
        XCTAssertEqual(odd.hidden, 0)
        XCTAssertFalse(odd.truncated)
        XCTAssertEqual(odd.entries.map(\.name), ["y", "z"])
        XCTAssertEqual(odd.entries[0].kind, .file)
        XCTAssertEqual(odd.entries[0].size, 0)
        XCTAssertNotNil(odd.entries[0].modifiedAt)
        XCTAssertFalse(odd.entries[1].link)
        XCTAssertEqual(odd.total, 2)
        XCTAssertNil(ServerFileResponse.decode(Data(#"{"ok":true,"kind":"folder"}"#.utf8)))
        let workspace = try folder(#"{"ok":true,"kind":"workspace"}"#)
        XCTAssertTrue(workspace.isWorkspace)
        XCTAssertEqual(workspace.name, "Workspace")
        XCTAssertEqual(workspace.notes, ["The workspace has no folders on this server."])
        guard case .file(let plain) = try XCTUnwrap(ServerFileResponse.decode(Data(#"{"ok":true,"path":"/srv/a/b.md","kind":"markdown"}"#.utf8))) else { return XCTFail("not a file") }
        XCTAssertEqual(plain.kind, .markdown)
        XCTAssertEqual(ServerFileSaveResult.of(Data(docsJSON.utf8)), .refused(ServerFileText.notUnderstood))
    }

    func testDecodesFolderRefusals() throws {
        let outside = #"{"ok":false,"reason":"outside","error":"Crew shows folders only inside ~/projects and /tmp.","path":"/etc/nginx","display":"/etc/nginx"}"#
        guard case .refused(let refusal) = try XCTUnwrap(ServerFileResponse.decode(Data(outside.utf8))) else { return XCTFail("not a refusal") }
        XCTAssertEqual(refusal.reason, .outside)
        XCTAssertEqual(refusal.error, "Crew shows folders only inside ~/projects and /tmp.")
        let off = #"{"ok":false,"reason":"off","error":"Crew shows no folders on this server."}"#
        guard case .refused(let none) = try XCTUnwrap(ServerFileResponse.decode(Data(off.utf8))) else { return XCTFail("not a refusal") }
        XCTAssertEqual(none.reason, .off)
    }

    func testEndpoints() throws {
        let socket = try XCTUnwrap(URL(string: "wss://box.tail.ts.net:8443/ws"))
        XCTAssertEqual(ServerFileEndpoint.view(socket: socket, path: "~/projects/crew/docs/", folder: true)?.absoluteString, "https://box.tail.ts.net:8443/api/fs?path=~%2Fprojects%2Fcrew%2Fdocs%2F&folder=1")
        XCTAssertEqual(ServerFileEndpoint.view(socket: socket, path: "/a/b.md")?.absoluteString, "https://box.tail.ts.net:8443/api/fs?path=%2Fa%2Fb.md")
        XCTAssertEqual(ServerFileEndpoint.workspace(socket: socket)?.absoluteString, "https://box.tail.ts.net:8443/api/fs/workspace")
        XCTAssertNil(ServerFileEndpoint.workspace(socket: try XCTUnwrap(URL(string: "ftp://x/ws"))))
        let save = try XCTUnwrap(ServerFileEndpoint.save(socket: socket, path: "/a/b.md", text: "x", version: "v1"))
        XCTAssertEqual(save.url?.absoluteString, "https://box.tail.ts.net:8443/api/fs?path=%2Fa%2Fb.md")
        XCTAssertTrue(ServerFileTarget.workspace.isWorkspace)
        XCTAssertFalse(ServerFileTarget(path: "/a").isWorkspace)
    }

    func testRowsFlattenTheOpenTreeWithDepth() throws {
        var tree = ServerFolderTree(root: try folder(docsJSON))
        XCTAssertEqual(shape(tree), ["research/ >", "MAC.md", "latest/ >"])
        XCTAssertEqual(tree.name, "docs")
        XCTAssertEqual(tree.display, "~/projects/crew/docs")
        XCTAssertTrue(tree.toggle("/home/u/projects/crew/docs/research"))
        tree.begin("/home/u/projects/crew/docs/research")
        XCTAssertEqual(shape(tree), ["research/ …", "MAC.md", "latest/ >"])
        tree.loaded(listing("/home/u/projects/crew/docs/research", [dir("/home/u/projects/crew/docs/research/old"), file("/home/u/projects/crew/docs/research/a.md")]), asked: "/home/u/projects/crew/docs/research")
        XCTAssertEqual(shape(tree), ["research/ v", "  old/ >", "  a.md", "MAC.md", "latest/ >"])
        XCTAssertTrue(tree.toggle("/home/u/projects/crew/docs/research/old"))
        tree.loaded(listing("/home/u/projects/crew/docs/research/old", [file("/home/u/projects/crew/docs/research/old/x.txt")]), asked: "/home/u/projects/crew/docs/research/old")
        XCTAssertEqual(shape(tree), ["research/ v", "  old/ v", "    x.txt", "  a.md", "MAC.md", "latest/ >"])
        XCTAssertEqual(tree.rows.map(\.depth), [0, 1, 2, 1, 0, 0])
        guard case .entry(_, _, let display) = tree.rows[2].kind else { return XCTFail("not an entry") }
        XCTAssertEqual(display, "~/projects/crew/docs/research/old/x.txt")
        XCTAssertEqual(tree.refreshPaths, ["/home/u/projects/crew/docs", "/home/u/projects/crew/docs/research", "/home/u/projects/crew/docs/research/old"])
    }

    func testToggleClosesKeepsLoadedFoldersAndRetriesFailures() throws {
        var tree = ServerFolderTree(root: try folder(docsJSON))
        let research = "/home/u/projects/crew/docs/research"
        XCTAssertTrue(tree.toggle(research))
        tree.loaded(listing(research, [file(research + "/a.md")]), asked: research)
        XCTAssertFalse(tree.toggle(research))
        XCTAssertEqual(shape(tree), ["research/ >", "MAC.md", "latest/ >"])
        XCTAssertFalse(tree.toggle(research))
        XCTAssertEqual(shape(tree), ["research/ v", "  a.md", "MAC.md", "latest/ >"])
        let latest = "/home/u/projects/crew/docs/latest"
        XCTAssertTrue(tree.toggle(latest))
        tree.begin(latest)
        tree.failed(latest, message: "Crew doesn’t open this folder.")
        XCTAssertEqual(shape(tree).last, "latest/ ! Crew doesn’t open this folder.")
        XCTAssertTrue(tree.retry(latest))
        XCTAssertEqual(shape(tree).last, "latest/ …")
        XCTAssertFalse(tree.retry(latest))
        tree.failed(latest, message: "No.")
        XCTAssertFalse(tree.toggle(latest))
        XCTAssertEqual(shape(tree).last, "latest/ >")
        XCTAssertTrue(tree.toggle(latest))
    }

    func testNestedNotesForEmptyHiddenAndTruncatedFolders() throws {
        let root = listing("/srv/r", [dir("/srv/r/a"), dir("/srv/r/b"), dir("/srv/r/c")])
        var tree = ServerFolderTree(root: root)
        for name in ["a", "b", "c"] {
            tree.toggle("/srv/r/" + name)
        }
        tree.loaded(listing("/srv/r/a", []), asked: "/srv/r/a")
        tree.loaded(listing("/srv/r/b", [], hidden: 1), asked: "/srv/r/b")
        tree.loaded(listing("/srv/r/c", [file("/srv/r/c/1")], truncated: true, total: 2500), asked: "/srv/r/c")
        XCTAssertEqual(shape(tree), [
            "a/ v", "  (This folder is empty.)",
            "b/ v", "  (1 item is closed: keys, settings and hidden files.)",
            "c/ v", "  1", "  (Showing the first 1 of 2,500 items.)",
        ])
        XCTAssertEqual(Set(tree.rows.map(\.id)).count, tree.rows.count)
    }

    func testWorkspaceRowsUseUniqueIdsWhenPlacesNest() throws {
        var tree = ServerFolderTree(root: try folder(workspaceJSON))
        XCTAssertEqual(tree.name, "Workspace")
        XCTAssertEqual(tree.display, "3 folders")
        XCTAssertTrue(tree.isWorkspace)
        tree.toggle("/home/u/projects")
        tree.loaded(listing("/home/u/projects", [dir("/home/u/projects/claude-workers"), dir("/home/u/projects/rvn")]), asked: "/home/u/projects")
        tree.toggle("/home/u/projects/claude-workers")
        tree.loaded(listing("/home/u/projects/claude-workers", [file("/home/u/projects/claude-workers/README.md")]), asked: "/home/u/projects/claude-workers")
        XCTAssertEqual(shape(tree), ["Claude Workers/ v", "  README.md", "Projects/ v", "  claude-workers/ v", "    README.md", "  rvn/ >", "Temp/ >"])
        XCTAssertEqual(Set(tree.rows.map(\.id)).count, tree.rows.count)
        guard case .entry(_, _, let display) = tree.rows[3].kind else { return XCTFail("not an entry") }
        XCTAssertEqual(display, "~/projects/claude-workers")
        XCTAssertEqual(tree.refreshPaths, ["", "/home/u/projects/claude-workers", "/home/u/projects"])
    }

    func testRerootToACrumbKeepsTheChainToTheOldRootExpanded() throws {
        let docs = try folder(docsJSON)
        var tree = ServerFolderTree(root: docs)
        tree.toggle("/home/u/projects/crew/docs/research")
        tree.loaded(listing("/home/u/projects/crew/docs/research", [file("/home/u/projects/crew/docs/research/a.md")]), asked: "/home/u/projects/crew/docs/research")
        XCTAssertTrue(tree.reroot("/home/u/projects/crew"))
        XCTAssertEqual(tree.rootPath, "/home/u/projects/crew")
        XCTAssertEqual(tree.crumbs.map(\.name), ["Projects", "Crew"])
        XCTAssertEqual(tree.name, "Crew")
        XCTAssertEqual(tree.rows, [])
        tree.begin("/home/u/projects/crew")
        XCTAssertEqual(tree.rootState, .loading)
        let crewCrumbs: [ServerFolderCrumb] = Array(docs.crumbs.prefix(2))
        tree.loaded(listing("/home/u/projects/crew", crumbs: crewCrumbs, [dir("/home/u/projects/crew/docs"), dir("/home/u/projects/crew/ios"), file("/home/u/projects/crew/README.md")]), asked: "/home/u/projects/crew")
        XCTAssertEqual(shape(tree), ["docs/ v", "  research/ v", "    a.md", "  MAC.md", "  latest/ >", "ios/ >", "README.md"])
        XCTAssertFalse(tree.reroot("/home/u/projects/crew/docs"))
        XCTAssertEqual(shape(tree), ["research/ v", "  a.md", "MAC.md", "latest/ >"])
        XCTAssertEqual(tree.crumbs.map(\.name), ["Projects", "Crew", "docs"])
        XCTAssertTrue(tree.reroot(""))
        XCTAssertTrue(tree.isWorkspace)
        XCTAssertEqual(tree.crumbs, [])
        XCTAssertEqual(tree.name, "Workspace")
        tree.loaded(try folder(workspaceJSON), asked: "")
        XCTAssertEqual(shape(tree), ["Claude Workers/ >", "Projects/ …", "Temp/ >"])
        XCTAssertEqual(tree.pending, ["/home/u/projects"])
        tree.begin("/home/u/projects")
        XCTAssertEqual(tree.pending, [])
        tree.loaded(listing("/home/u/projects", [dir("/home/u/projects/crew"), dir("/home/u/projects/rvn")]), asked: "/home/u/projects")
        XCTAssertEqual(shape(tree), ["Claude Workers/ >", "Projects/ v", "  crew/ v", "    docs/ v", "      research/ v", "        a.md", "      MAC.md", "      latest/ >", "    ios/ >", "    README.md", "  rvn/ >", "Temp/ >"])
        XCTAssertEqual(tree.pending, [])
        XCTAssertFalse(tree.reroot(""))
    }

    func testShowOnlyThisFolderBuildsCrumbsFromTheTree() throws {
        var tree = ServerFolderTree(root: try folder(workspaceJSON))
        tree.toggle("/home/u/projects")
        tree.loaded(listing("/home/u/projects", [dir("/home/u/projects/rvn")]), asked: "/home/u/projects")
        XCTAssertTrue(tree.reroot("/home/u/projects/rvn"))
        XCTAssertEqual(tree.crumbs, [ServerFolderCrumb(name: "Projects", path: "/home/u/projects"), ServerFolderCrumb(name: "rvn", path: "/home/u/projects/rvn")])
        XCTAssertEqual(tree.name, "rvn")
        XCTAssertEqual(tree.display, "/home/u/projects/rvn")
        XCTAssertFalse(tree.reroot("/home/u/projects"))
        XCTAssertEqual(tree.crumbs.map(\.name), ["Projects"])
        XCTAssertEqual(shape(tree), ["rvn/ …"])
    }

    func testLoadedUnderAnotherPathMovesTheRoot() throws {
        var tree = ServerFolderTree(root: try folder(docsJSON))
        tree.reroot("~/projects/crew")
        tree.begin("~/projects/crew")
        tree.loaded(listing("/home/u/projects/crew", crumbs: [ServerFolderCrumb(name: "Projects", path: "/home/u/projects"), ServerFolderCrumb(name: "Crew", path: "/home/u/projects/crew")], [file("/home/u/projects/crew/a")]), asked: "~/projects/crew")
        XCTAssertEqual(tree.rootPath, "/home/u/projects/crew")
        XCTAssertNil(tree.state("~/projects/crew"))
        XCTAssertEqual(shape(tree), ["a"])
        XCTAssertEqual(tree.crumbs.map(\.name), ["Projects", "Crew"])
    }

    func testIcons() {
        XCTAssertEqual(ServerFileIcon.symbol(name: "docs", kind: .folder), "folder")
        XCTAssertEqual(ServerFileIcon.symbol(name: "README.md", kind: .file), "book.closed")
        XCTAssertEqual(ServerFileIcon.symbol(name: "LICENSE", kind: .file), "checkmark.seal")
        XCTAssertEqual(ServerFileIcon.symbol(name: "Dockerfile", kind: .file), "shippingbox")
        XCTAssertEqual(ServerFileIcon.symbol(name: "Makefile", kind: .file), "hammer")
        XCTAssertEqual(ServerFileIcon.symbol(name: "package.json", kind: .file), "cube")
        XCTAssertEqual(ServerFileIcon.symbol(name: "tsconfig.json", kind: .file), "gearshape")
        XCTAssertEqual(ServerFileIcon.symbol(name: "other.json", kind: .file), "curlybraces")
        XCTAssertEqual(ServerFileIcon.symbol(name: ".gitignore", kind: .file), "arrow.triangle.branch")
        XCTAssertEqual(ServerFileIcon.symbol(name: "MAC.md", kind: .file), "doc.richtext")
        XCTAssertEqual(ServerFileIcon.symbol(name: "ServerFiles.swift", kind: .file), "swift")
        XCTAssertEqual(ServerFileIcon.symbol(name: "http.test.ts", kind: .file), "chevron.left.forwardslash.chevron.right")
        XCTAssertEqual(ServerFileIcon.symbol(name: "App.TSX", kind: .file), "chevron.left.forwardslash.chevron.right")
        XCTAssertEqual(ServerFileIcon.symbol(name: "ios.yml", kind: .file), "gearshape")
        XCTAssertEqual(ServerFileIcon.symbol(name: "shot.PNG", kind: .file), "photo")
        XCTAssertEqual(ServerFileIcon.symbol(name: "memo.m4a", kind: .file), "waveform")
        XCTAssertEqual(ServerFileIcon.symbol(name: "report.pdf", kind: .file), "doc.richtext")
        XCTAssertEqual(ServerFileIcon.symbol(name: "backup.tar.gz", kind: .file), "doc.zipper")
        XCTAssertEqual(ServerFileIcon.symbol(name: "rows.csv", kind: .file), "tablecells")
        XCTAssertEqual(ServerFileIcon.symbol(name: "server.log", kind: .file), "list.bullet.rectangle")
        XCTAssertEqual(ServerFileIcon.symbol(name: "crew.sqlite", kind: .file), "cylinder")
        XCTAssertEqual(ServerFileIcon.symbol(name: ".bashrc", kind: .file), "doc")
        XCTAssertEqual(ServerFileIcon.symbol(name: "notes", kind: .file), "doc")
        XCTAssertEqual(ServerFileIcon.symbol(name: "a.unknown", kind: .file), "doc")
    }

    func testTexts() {
        XCTAssertEqual(ServerFolderText.count(0), "0")
        XCTAssertEqual(ServerFolderText.count(999), "999")
        XCTAssertEqual(ServerFolderText.count(1000), "1,000")
        XCTAssertEqual(ServerFolderText.count(1234567), "1,234,567")
        XCTAssertEqual(ServerFolderText.truncated(shown: 1000, total: 4210), "Showing the first 1,000 of 4,210 items.")
        XCTAssertEqual(ServerFolderText.hidden(1), "1 item is closed: keys, settings and hidden files.")
        XCTAssertEqual(ServerFolderText.places(1), "1 folder")
        XCTAssertEqual(ServerFolder(path: "/srv/x", hidden: 1200).notes, ["1,200 items are closed: keys, settings and hidden files."])
        let truncated = ServerFolder(path: "/srv/x", entries: [ServerFolderEntry(path: "/srv/x/a", kind: .file)], total: 1500, hidden: 3, truncated: true)
        XCTAssertEqual(truncated.notes, ["Showing the first 1 of 1,500 items.", "3 items are closed: keys, settings and hidden files."])
    }

    func testAgentProjectDir() throws {
        let agent = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"crew","name":"Crew","projectDir":"~/projects/crew"}"#.utf8))
        XCTAssertEqual(agent.projectDir, "~/projects/crew")
        let old = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"crew","name":"Crew"}"#.utf8))
        XCTAssertNil(old.projectDir)
        let odd = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"crew","name":"Crew","projectDir":7}"#.utf8))
        XCTAssertNil(odd.projectDir)
        let empty = try JSONDecoder().decode(AgentView.self, from: Data(#"{"id":"crew","name":"Crew","projectDir":""}"#.utf8))
        XCTAssertNil(empty.projectDir)
    }
}
