import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum TransportMessage: Hashable, Sendable {
    case text(String)
    case data(Data)
}

public enum TransportError: Error, Hashable, Sendable {
    case notConnected
    case closed
    case timedOut
    case failed(String)
}

public protocol WebSocketTransport: AnyObject, Sendable {
    func connect() async throws
    func send(_ message: TransportMessage) async throws
    func receive() async throws -> TransportMessage
    func close()
}

extension WebSocketTransport {
    public func send(text: String) async throws {
        try await send(.text(text))
    }

    public func send(data: Data) async throws {
        try await send(.data(data))
    }
}

public final class URLSessionWebSocketTransport: WebSocketTransport, @unchecked Sendable {
    private let url: URL
    private let headers: [String: String]
    private let openTimeout: TimeInterval
    private let lock = NSLock()
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var openContinuation: CheckedContinuation<Void, Error>?
    private var isClosed = false

    public init(url: URL, headers: [String: String] = [:], openTimeout: TimeInterval = 15) {
        self.url = url
        self.headers = headers
        self.openTimeout = openTimeout
    }

    public func connect() async throws {
        let delegate = SocketDelegate()
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = openTimeout
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        var request = URLRequest(url: url)
        request.timeoutInterval = openTimeout
        for (name, value) in headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 64 * 1024 * 1024
        delegate.onOpen = { [weak self] in self?.finishOpen(nil) }
        delegate.onClose = { [weak self] error in self?.finishOpen(error ?? TransportError.closed) }
        let closedEarly: Bool = lock.withLock {
            if isClosed { return true }
            self.session = session
            self.task = task
            return false
        }
        if closedEarly {
            session.invalidateAndCancel()
            throw TransportError.closed
        }
        let timeout = openTimeout
        let timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            self?.finishOpen(TransportError.timedOut)
        }
        defer { timer.cancel() }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let closed: Bool = lock.withLock {
                if isClosed { return true }
                openContinuation = continuation
                return false
            }
            if closed {
                continuation.resume(throwing: TransportError.closed)
            } else {
                task.resume()
            }
        }
    }

    private func finishOpen(_ error: Error?) {
        let continuation: CheckedContinuation<Void, Error>? = lock.withLock {
            let pending = openContinuation
            openContinuation = nil
            return pending
        }
        guard let continuation else { return }
        if let error {
            continuation.resume(throwing: error)
        } else {
            continuation.resume()
        }
    }

    private func currentTask() throws -> URLSessionWebSocketTask {
        let task: URLSessionWebSocketTask? = lock.withLock { isClosed ? nil : self.task }
        guard let task else { throw TransportError.notConnected }
        return task
    }

    public func send(_ message: TransportMessage) async throws {
        let task = try currentTask()
        let outgoing: URLSessionWebSocketTask.Message
        switch message {
        case .text(let text): outgoing = .string(text)
        case .data(let data): outgoing = .data(data)
        }
        #if os(Linux)
        try await task.send(outgoing)
        #else
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.send(outgoing) { error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume()
                }
            }
        }
        #endif
    }

    public func receive() async throws -> TransportMessage {
        let task = try currentTask()
        #if os(Linux)
        switch try await task.receive() {
        case .string(let text): return .text(text)
        case .data(let data): return .data(data)
        @unknown default: throw TransportError.failed("unsupported message")
        }
        #else
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<TransportMessage, Error>) in
            task.receive { result in
                switch result {
                case .success(.string(let text)):
                    continuation.resume(returning: .text(text))
                case .success(.data(let data)):
                    continuation.resume(returning: .data(data))
                case .success:
                    continuation.resume(throwing: TransportError.failed("unsupported message"))
                case .failure(let error):
                    continuation.resume(throwing: error)
                }
            }
        }
        #endif
    }

    public func close() {
        let parts: (URLSession?, URLSessionWebSocketTask?) = lock.withLock {
            isClosed = true
            let parts = (session, task)
            session = nil
            task = nil
            return parts
        }
        finishOpen(TransportError.closed)
        parts.1?.cancel(with: .normalClosure, reason: nil)
        parts.0?.invalidateAndCancel()
    }
}

private final class SocketDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var onOpen: (@Sendable () -> Void)?
    var onClose: (@Sendable (Error?) -> Void)?

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        onOpen?()
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        onClose?(TransportError.closed)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        onClose?(error.map { TransportError.failed($0.localizedDescription) } ?? TransportError.closed)
    }
}
