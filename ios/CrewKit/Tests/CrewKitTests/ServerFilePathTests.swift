import Foundation
import XCTest
@testable import CrewKit

final class ServerFilePathTests: XCTestCase {
    struct Expected: Decodable, Equatable {
        var path: String
        var line: Int?
    }

    struct ExpectedMatch: Decodable, Equatable {
        var match: String
        var path: String
        var line: Int?
    }

    struct TextCase: Decodable {
        var `in`: String
        var out: [ExpectedMatch]
    }

    struct CodeCase: Decodable {
        var `in`: String
        var out: Expected?
    }

    struct TargetCase: Decodable {
        var `in`: String
        var base: String?
        var out: Expected?
    }

    struct Cases: Decodable {
        var text: [TextCase]
        var code: [CodeCase]
        var target: [TargetCase]
    }

    func cases() throws -> Cases {
        try JSONDecoder().decode(Cases.self, from: Data(try Fixture.text("file-paths.json").utf8))
    }

    func testTextCasesFromTheSharedFixture() throws {
        let all = try cases().text
        XCTAssertGreaterThan(all.count, 20)
        for item in all {
            let found = ServerFilePaths.find(item.in).map { ExpectedMatch(match: $0.match, path: $0.path, line: $0.line) }
            XCTAssertEqual(found, item.out, "text: \(item.in)")
        }
    }

    func testCodeCasesFromTheSharedFixture() throws {
        let all = try cases().code
        XCTAssertGreaterThan(all.count, 10)
        for item in all {
            let found = ServerFilePaths.code(item.in).map { Expected(path: $0.path, line: $0.line) }
            XCTAssertEqual(found, item.out, "code: \(item.in)")
        }
    }

    func testTargetCasesFromTheSharedFixture() throws {
        let all = try cases().target
        XCTAssertGreaterThan(all.count, 15)
        for item in all {
            let found = ServerFilePaths.target(item.in, base: item.base).map { Expected(path: $0.path, line: $0.line) }
            XCTAssertEqual(found, item.out, "target: \(item.in) base: \(item.base ?? "nil")")
        }
    }

    func testMatchRangesAreUTF16Offsets() throws {
        let text = "Готово: ~/a/план.md:3 и /tmp/x/y"
        let found = ServerFilePaths.find(text)
        XCTAssertEqual(found.count, 2)
        let ns = text as NSString
        XCTAssertEqual(ns.substring(with: found[0].range), "~/a/план.md:3")
        XCTAssertEqual(found[0].offset, 8)
        XCTAssertEqual(found[0].target, ServerFileTarget(path: "~/a/план.md", line: 3))
        XCTAssertEqual(ns.substring(with: found[1].range), "/tmp/x/y")
    }

    func testFindSkipsPathsInsideURLs() {
        XCTAssertEqual(ServerFilePaths.find("see https://x.y/=/a/b/c and /tmp/a/b").map(\.match), ["/tmp/a/b"])
        XCTAssertNil(ServerFilePaths.code("~/a\u{2028}b/c.md"))
    }

    func testLinkRoundTripKeepsEveryCharacter() throws {
        let paths = [
            "~/My Docs/план на неделю.md",
            "/tmp/a/100% done+more&x=1#top?.md",
            "/home/u/a b/c%20d.txt",
            "~/notes/today.md",
        ]
        for path in paths {
            for line in [nil, 12] as [Int?] {
                let url = try XCTUnwrap(ServerFileLink.url(path: path, line: line), path)
                XCTAssertEqual(url.scheme, "crew-file")
                XCTAssertEqual(ServerFileLink.parse(url), ServerFileTarget(path: path, line: line), path)
            }
        }
        let url = try XCTUnwrap(ServerFileLink.url(path: "~/a b+c&d.md", line: 7))
        XCTAssertEqual(url.absoluteString, "crew-file://open?path=~%2Fa%20b%2Bc%26d.md&line=7")
    }

    func testParseRefusesOtherURLs() throws {
        XCTAssertNil(ServerFileLink.parse(try XCTUnwrap(URL(string: "https://example.com/open?path=%2Ftmp%2Fa"))))
        XCTAssertNil(ServerFileLink.parse(try XCTUnwrap(URL(string: "crew-file://other?path=%2Ftmp%2Fa"))))
        XCTAssertNil(ServerFileLink.parse(try XCTUnwrap(URL(string: "crew-file://open?line=3"))))
        XCTAssertEqual(ServerFileLink.parse(try XCTUnwrap(URL(string: "crew-file://open?path=%2Ftmp%2Fa&line=x"))), ServerFileTarget(path: "/tmp/a", line: nil))
    }

    func testEndpointsEncodeThePath() throws {
        let socket = try XCTUnwrap(URL(string: "wss://box.tail.ts.net:8443/ws"))
        let path = "~/a b/c+d&e#f%g?.md"
        let view = try XCTUnwrap(ServerFileEndpoint.view(socket: socket, path: path))
        XCTAssertEqual(view.absoluteString, "https://box.tail.ts.net:8443/api/fs?path=~%2Fa%20b%2Fc%2Bd%26e%23f%25g%3F.md")
        let parts = try XCTUnwrap(URLComponents(url: view, resolvingAgainstBaseURL: false))
        XCTAssertEqual(parts.queryItems?.first { $0.name == "path" }?.value, path)
        let raw = try XCTUnwrap(ServerFileEndpoint.raw(socket: socket, path: "/tmp/a/b.png"))
        XCTAssertEqual(raw.absoluteString, "https://box.tail.ts.net:8443/api/fs/raw?path=%2Ftmp%2Fa%2Fb.png")
        let download = try XCTUnwrap(ServerFileEndpoint.raw(socket: socket, path: "/tmp/a/b.png", download: true))
        XCTAssertEqual(download.absoluteString, "https://box.tail.ts.net:8443/api/fs/raw?path=%2Ftmp%2Fa%2Fb.png&download=1")
        let plain = try XCTUnwrap(URL(string: "ws://127.0.0.1:4800/ws"))
        XCTAssertEqual(ServerFileEndpoint.view(socket: plain, path: "/a/b.md")?.absoluteString, "http://127.0.0.1:4800/api/fs?path=%2Fa%2Fb.md")
        XCTAssertNil(ServerFileEndpoint.view(socket: try XCTUnwrap(URL(string: "ftp://x/ws")), path: "/a"))
    }

    func testDecodesAMarkdownFile() throws {
        let json = ##"{"ok":true,"path":"/home/u/chats/a.md","display":"~/chats/a.md","name":"a.md","size":2048,"modifiedAt":"2026-12-02T10:00:00.000Z","kind":"markdown","mime":"text/plain; charset=utf-8","raw":"/api/fs/raw?path=%2Fhome%2Fu%2Fchats%2Fa.md","text":"# Hi","truncated":false}"##
        guard case .file(let file) = try XCTUnwrap(ServerFileResponse.decode(Data(json.utf8))) else { return XCTFail("not a file") }
        XCTAssertEqual(file.path, "/home/u/chats/a.md")
        XCTAssertEqual(file.display, "~/chats/a.md")
        XCTAssertEqual(file.name, "a.md")
        XCTAssertEqual(file.size, 2048)
        XCTAssertEqual(file.modifiedAt, "2026-12-02T10:00:00.000Z")
        XCTAssertEqual(file.kind, .markdown)
        XCTAssertEqual(file.text, "# Hi")
        XCTAssertFalse(file.truncated)
        XCTAssertNil(file.width)
        XCTAssertEqual(file.folder, "/home/u/chats")
    }

    func testDecodesAnImageAndUnknownKinds() throws {
        let image = #"{"ok":true,"path":"/tmp/x/shot.png","display":"/tmp/x/shot.png","name":"shot.png","size":5,"modifiedAt":1764670000000,"kind":"image","mime":"image/png","raw":"/api/fs/raw?path=%2Ftmp%2Fx%2Fshot.png","width":1200,"height":800}"#
        guard case .file(let file) = try XCTUnwrap(ServerFileResponse.decode(Data(image.utf8))) else { return XCTFail("not a file") }
        XCTAssertEqual(file.kind, .image)
        XCTAssertEqual(file.width, 1200)
        XCTAssertEqual(file.height, 800)
        XCTAssertNotNil(file.modifiedAt)
        XCTAssertNil(file.text)
        let future = #"{"ok":true,"path":"/a.bin","kind":"video","size":1}"#
        guard case .file(let other) = try XCTUnwrap(ServerFileResponse.decode(Data(future.utf8))) else { return XCTFail("not a file") }
        XCTAssertEqual(other.kind, .unknown)
        XCTAssertEqual(other.name, "a.bin")
        XCTAssertEqual(other.display, "/a.bin")
        XCTAssertEqual(other.mime, "application/octet-stream")
        XCTAssertEqual(other.folder, "/")
    }

    func testDecodesATruncatedTextFile() throws {
        let json = #"{"ok":true,"path":"/var/log/app/big.log","display":"/var/log/app/big.log","name":"big.log","size":3565158,"modifiedAt":"2026-12-02T10:00:00.000Z","kind":"text","mime":"text/plain; charset=utf-8","raw":"/api/fs/raw?path=x","text":"a\nb\n","truncated":true}"#
        guard case .file(let file) = try XCTUnwrap(ServerFileResponse.decode(Data(json.utf8))) else { return XCTFail("not a file") }
        XCTAssertEqual(file.kind, .text)
        XCTAssertTrue(file.truncated)
        XCTAssertEqual(ServerFileText.truncatedNote(size: file.size), "Showing the first 1 MB of 3.4 MB.")
    }

    func testDecodesRefusals() throws {
        let denied = #"{"ok":false,"reason":"denied","error":"Crew doesn't open this file: it may hold a key, a token or a password.","path":"/home/u/.ssh/id_rsa","display":"~/.ssh/id_rsa"}"#
        guard case .refused(let refusal) = try XCTUnwrap(ServerFileResponse.decode(Data(denied.utf8))) else { return XCTFail("not a refusal") }
        XCTAssertEqual(refusal, ServerFileRefusal(reason: .denied, error: "Crew doesn't open this file: it may hold a key, a token or a password.", path: "/home/u/.ssh/id_rsa", display: "~/.ssh/id_rsa"))
        let forbidden = #"{"ok":false,"reason":"denied","error":"forbidden"}"#
        guard case .refused(let bare) = try XCTUnwrap(ServerFileResponse.decode(Data(forbidden.utf8))) else { return XCTFail("not a refusal") }
        XCTAssertNil(bare.path)
        XCTAssertNil(bare.display)
        let odd = #"{"ok":false,"reason":"later"}"#
        guard case .refused(let later) = try XCTUnwrap(ServerFileResponse.decode(Data(odd.utf8))) else { return XCTFail("not a refusal") }
        XCTAssertEqual(later.reason, .unknown)
        XCTAssertEqual(later.error, ServerFileText.couldNotOpen)
        XCTAssertNil(ServerFileResponse.decode(Data("<html>".utf8)))
        XCTAssertNil(ServerFileResponse.decode(Data(#"{"path":"/a"}"#.utf8)))
    }

    func testTextLines() {
        XCTAssertEqual(ServerFileText.lines("a\nb\n"), ["a", "b"])
        XCTAssertEqual(ServerFileText.lines("a\r\nb"), ["a", "b"])
        XCTAssertEqual(ServerFileText.lines(""), [""])
        XCTAssertEqual(ServerFileText.lines("\n\nx"), ["", "", "x"])
        XCTAssertEqual(ServerFileText.lines("\tx"), ["    x"])
        XCTAssertEqual(ServerFileText.lines(String(repeating: "a", count: 12), limit: 10), [String(repeating: "a", count: 10) + " …"])
    }

    func testClock() {
        XCTAssertEqual(ServerFileText.clock(0), "0:00")
        XCTAssertEqual(ServerFileText.clock(.nan), "0:00")
        XCTAssertEqual(ServerFileText.clock(65.9), "1:05")
        XCTAssertEqual(ServerFileText.clock(3725), "1:02:05")
    }
}
