import Foundation
import XCTest
@testable import CrewKit

final class ServerAddressTests: XCTestCase {
    func testOnlyWebSocketAddressesWithAHostAreAccepted() {
        XCTAssertEqual(ServerAddress.parse("  wss://crew.example.ts.net:8443/ws \n")?.absoluteString, "wss://crew.example.ts.net:8443/ws")
        XCTAssertEqual(ServerAddress.parse("WS://100.64.0.1:4830/ws")?.host, "100.64.0.1")
        XCTAssertNil(ServerAddress.parse(""))
        XCTAssertNil(ServerAddress.parse("https://crew.example.ts.net:8443"))
        XCTAssertNil(ServerAddress.parse("crew.example.ts.net"))
        XCTAssertNil(ServerAddress.parse("wss:///ws"))
    }

    func testTheSavedAddressWinsThenTheLastServerWithDataThenNone() {
        XCTAssertEqual(ServerAddress.resolve(stored: "wss://mine.example/ws", cachedServer: "wss://old.example/ws")?.absoluteString, "wss://mine.example/ws")
        XCTAssertEqual(ServerAddress.resolve(stored: nil, cachedServer: "wss://old.example/ws")?.absoluteString, "wss://old.example/ws")
        XCTAssertEqual(ServerAddress.resolve(stored: "garbage", cachedServer: "wss://old.example/ws")?.absoluteString, "wss://old.example/ws")
        XCTAssertNil(ServerAddress.resolve(stored: nil, cachedServer: nil))
        XCTAssertNil(ServerAddress.resolve(stored: nil, cachedServer: "not a url"))
    }

    func testNoServerIsBuiltIn() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources/CrewKit")
        let files = try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil).filter { $0.pathExtension == "swift" }
        XCTAssertFalse(files.isEmpty)
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            XCTAssertFalse(text.contains(".ts.net"), file.lastPathComponent)
            XCTAssertFalse(text.contains("claude-box"), file.lastPathComponent)
        }
    }
}
