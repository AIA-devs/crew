import Foundation
import XCTest
@testable import CrewKit

final class EnvironmentsTests: XCTestCase {
    private let body = Data(#"{"ok":true,"environments":[{"name":"Work","url":"https://a.example.test:8443"},{"name":"Home","url":"https://b.example.test:8444/"},{"name":"","url":"https://c.example.test"},{"name":"Bad","url":"ftp://d.example.test"},{"name":"Twice","url":"https://a.example.test:8443"}]}"#.utf8)

    func testTheListComesFromTheServerOfTheCurrentSocket() {
        XCTAssertEqual(Environments.endpoint(socket: URL(string: "wss://a.example.test:8443/ws")!)?.absoluteString, "https://a.example.test:8443/api/environments")
        XCTAssertEqual(Environments.endpoint(socket: URL(string: "ws://box:4830/ws")!)?.absoluteString, "http://box:4830/api/environments")
    }

    func testAWebAddressBecomesThatServersSocket() {
        XCTAssertEqual(Environments.socket(web: " https://a.example.test:8443/ ")?.absoluteString, "wss://a.example.test:8443/ws")
        XCTAssertEqual(Environments.socket(web: "http://box:4830")?.absoluteString, "ws://box:4830/ws")
        XCTAssertNil(Environments.socket(web: "ftp://box"))
        XCTAssertNil(Environments.socket(web: "box"))
    }

    func testBadAndRepeatedEntriesAreDroppedAndFewerThanTwoShowNothing() {
        XCTAssertEqual(Environments.decode(body), [
            EnvironmentChoice(name: "Work", socket: URL(string: "wss://a.example.test:8443/ws")!),
            EnvironmentChoice(name: "Home", socket: URL(string: "wss://b.example.test:8444/ws")!),
        ])
        XCTAssertEqual(Environments.decode(Data(#"{"ok":true,"environments":[{"name":"Only","url":"https://a.example.test"}]}"#.utf8)), [])
        XCTAssertNil(Environments.decode(Data(#"{"ok":false,"error":"not found"}"#.utf8)))
        XCTAssertNil(Environments.decode(Data("<html>".utf8)))
    }

    func testTheCurrentOneIsTheServerTheAppIsConnectedTo() {
        let choices = Environments.decode(body) ?? []
        XCTAssertEqual(Environments.current(choices, socket: URL(string: "wss://b.example.test:8444/ws"))?.name, "Home")
        XCTAssertNil(Environments.current(choices, socket: URL(string: "wss://other.example.test/ws")))
        XCTAssertNil(Environments.current(choices, socket: nil))
    }

    func testTheListSurvivesBeingSaved() {
        let choices = Environments.decode(body) ?? []
        XCTAssertEqual(Environments.stored(Environments.store(choices)), choices)
        XCTAssertEqual(Environments.stored(nil), [])
        XCTAssertEqual(Environments.stored(Data("junk".utf8)), [])
    }
}
