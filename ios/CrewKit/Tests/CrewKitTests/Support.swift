import Foundation
import XCTest
@testable import CrewKit

enum Fixture {
    static func url(_ name: String) throws -> URL {
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        guard let url = Bundle.module.url(forResource: base, withExtension: ext, subdirectory: "Fixtures") else {
            throw XCTSkip("missing fixture \(name)")
        }
        return url
    }

    static func text(_ name: String) throws -> String {
        try String(contentsOf: url(name), encoding: .utf8)
    }

    static func frame(_ name: String) throws -> ServerFrame {
        let text = try text(name)
        guard let frame = ServerFrame.decode(text) else {
            throw NSError(domain: "Fixture", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(name) is not a frame"])
        }
        return frame
    }

    static func session() throws -> [String] {
        try text("session.jsonl").split(separator: "\n").map(String.init).filter { !$0.isEmpty }
    }

    static func sessionFrames() throws -> [ServerFrame] {
        try session().compactMap { line in
            if line.hasPrefix("{\"binary\"") { return nil }
            return ServerFrame.decode(line)
        }
    }

    static func message(_ name: String) throws -> Message {
        guard case .message(let message) = try frame(name) else {
            throw NSError(domain: "Fixture", code: 2, userInfo: [NSLocalizedDescriptionKey: "\(name) is not a message frame"])
        }
        return message
    }
}

func jsonObject(_ text: String) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
}

final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date

    init(_ start: Date = Date(timeIntervalSince1970: 1_800_000_000)) {
        current = start
    }

    var now: Date {
        lock.withLock { current }
    }

    func advance(_ seconds: TimeInterval) {
        lock.withLock { current = current.addingTimeInterval(seconds) }
    }
}

final class FakeTransport: WebSocketTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var inbox: [TransportMessage] = []
    private var waiters: [CheckedContinuation<TransportMessage, Error>] = []
    private var closed = false
    private(set) var sentMessages: [TransportMessage] = []
    let failConnect: Bool
    let sendDelay: TimeInterval
    let onConnect: (@Sendable (FakeTransport) -> Void)?

    init(failConnect: Bool = false, sendDelay: TimeInterval = 0, onConnect: (@Sendable (FakeTransport) -> Void)? = nil) {
        self.failConnect = failConnect
        self.sendDelay = sendDelay
        self.onConnect = onConnect
    }

    var isClosed: Bool { lock.withLock { closed } }

    var sentTexts: [String] {
        lock.withLock {
            sentMessages.compactMap { message in
                if case .text(let text) = message { return text }
                return nil
            }
        }
    }

    var sentTypes: [String] {
        sentTexts.compactMap { jsonObject($0)["t"] as? String }
    }

    func connect() async throws {
        if failConnect { throw TransportError.failed("refused") }
        onConnect?(self)
    }

    func send(_ message: TransportMessage) async throws {
        if sendDelay > 0 {
            try? await Task.sleep(nanoseconds: UInt64(sendDelay * 1_000_000_000))
        }
        try lock.withLock {
            if closed { throw TransportError.closed }
            sentMessages.append(message)
        }
    }

    func receive() async throws -> TransportMessage {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<TransportMessage, Error>) in
            let result: Result<TransportMessage, Error>? = lock.withLock {
                if !inbox.isEmpty { return .success(inbox.removeFirst()) }
                if closed { return .failure(TransportError.closed) }
                waiters.append(continuation)
                return nil
            }
            if let result { continuation.resume(with: result) }
        }
    }

    func deliver(_ message: TransportMessage) {
        let waiter: CheckedContinuation<TransportMessage, Error>? = lock.withLock {
            if closed { return nil }
            if waiters.isEmpty {
                inbox.append(message)
                return nil
            }
            return waiters.removeFirst()
        }
        waiter?.resume(returning: message)
    }

    func deliver(text: String) {
        deliver(.text(text))
    }

    func close() {
        let pending: [CheckedContinuation<TransportMessage, Error>] = lock.withLock {
            closed = true
            let pending = waiters
            waiters = []
            return pending
        }
        for waiter in pending { waiter.resume(throwing: TransportError.closed) }
    }
}

final class TransportPool: @unchecked Sendable {
    private let lock = NSLock()
    private var made: [FakeTransport] = []
    private var failures: Int
    private let sendDelay: TimeInterval
    private let onConnect: @Sendable (FakeTransport) -> Void

    init(failures: Int = 0, sendDelay: TimeInterval = 0, onConnect: @escaping @Sendable (FakeTransport) -> Void) {
        self.failures = failures
        self.sendDelay = sendDelay
        self.onConnect = onConnect
    }

    var transports: [FakeTransport] { lock.withLock { made } }

    func make(_ url: URL) -> any WebSocketTransport {
        lock.withLock {
            let fail = failures > 0
            if fail { failures -= 1 }
            let transport = FakeTransport(failConnect: fail, sendDelay: sendDelay, onConnect: onConnect)
            made.append(transport)
            return transport
        }
    }
}

func eventually(timeout: TimeInterval = 5, _ condition: @escaping @Sendable () async -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return true }
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return await condition()
}
