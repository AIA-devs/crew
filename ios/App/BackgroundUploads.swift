#if !targetEnvironment(macCatalyst)
import Foundation
import UIKit
import CrewKit

final class BackgroundFileUploader: NSObject, FileUploading, URLSessionDataDelegate, @unchecked Sendable {
    static let shared: BackgroundFileUploader = BackgroundFileUploader()

    static var identifier: String {
        (Bundle.main.bundleIdentifier ?? "crew") + ".uploads"
    }

    static let stallLimit: TimeInterval = 60
    static let stallTick: TimeInterval = 5

    private let memory: URLSessionFileUploader = URLSessionFileUploader()
    private let lock: NSLock = NSLock()
    private var calls: [Int: BackgroundUploadCall] = [:]
    private var events: (() -> Void)?
    private var made: URLSession?

    private var session: URLSession {
        if let ready = lock.withLock({ made }) {
            return ready
        }
        let configuration: URLSessionConfiguration = URLSessionConfiguration.background(withIdentifier: BackgroundFileUploader.identifier)
        configuration.isDiscretionary = false
        configuration.sessionSendsLaunchEvents = true
        configuration.timeoutIntervalForRequest = URLSessionFileUploader.requestTimeout
        configuration.timeoutIntervalForResource = URLSessionFileUploader.resourceTimeout
        let queue: OperationQueue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.name = "crew.uploads"
        let fresh: URLSession = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
        let kept: URLSession = lock.withLock {
            if let made { return made }
            made = fresh
            return fresh
        }
        if kept !== fresh {
            fresh.finishTasksAndInvalidate()
        }
        return kept
    }

    func start() {
        let session: URLSession = self.session
        session.getAllTasks { [weak self] (tasks: [URLSessionTask]) in
            guard let self else { return }
            for task in tasks where !self.knows(task) {
                task.cancel()
            }
        }
    }

    func handleEvents(identifier: String, completion: @escaping () -> Void) {
        guard identifier == BackgroundFileUploader.identifier else {
            completion()
            return
        }
        lock.withLock { events = completion }
        _ = session
    }

    func upload(_ data: Data, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        try await memory.upload(data, to: url, mime: mime, progress: progress)
    }

    func upload(file: URL, to url: URL, mime: String, progress: @escaping @Sendable (Double) -> Void) async throws -> Attachment {
        guard FileManager.default.isReadableFile(atPath: file.path) else { throw UploadFailure.unreadable }
        var request: URLRequest = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = URLSessionFileUploader.requestTimeout
        request.setValue(mime.isEmpty ? "application/octet-stream" : mime, forHTTPHeaderField: "Content-Type")
        let call: BackgroundUploadCall = BackgroundUploadCall(progress: progress)
        let session: URLSession = self.session
        let watch: Task<Void, Never> = Task { @MainActor in
            await BackgroundFileUploader.watch(call)
        }
        defer { watch.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Attachment, Error>) in
                let task: URLSessionUploadTask = lock.withLock {
                    let task: URLSessionUploadTask = session.uploadTask(with: request, fromFile: file)
                    calls[task.taskIdentifier] = call
                    return task
                }
                call.begin(continuation, task: task)
            }
        } onCancel: {
            call.cancel()
        }
    }

    @MainActor
    static func watch(_ call: BackgroundUploadCall) async {
        var idle: TimeInterval = 0
        var last: Int64 = -1
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: UInt64(stallTick * 1_000_000_000))
            if Task.isCancelled { return }
            let state: (sent: Int64, done: Bool) = call.sending
            if state.done { return }
            if UIApplication.shared.applicationState != .active || state.sent != last {
                last = state.sent
                idle = 0
                continue
            }
            idle += stallTick
            if idle >= stallLimit {
                call.fail(.noConnection)
                return
            }
        }
    }

    private func knows(_ task: URLSessionTask) -> Bool {
        lock.withLock { calls[task.taskIdentifier] != nil }
    }

    private func call(for task: URLSessionTask) -> BackgroundUploadCall? {
        lock.withLock { calls[task.taskIdentifier] }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        call(for: task)?.sent(totalBytesSent, of: totalBytesExpectedToSend)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        call(for: dataTask)?.received(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let call: BackgroundUploadCall? = lock.withLock { calls.removeValue(forKey: task.taskIdentifier) }
        call?.complete(response: task.response, error: error)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let done: (() -> Void)? = lock.withLock {
            let pending = events
            events = nil
            return pending
        }
        guard let done else { return }
        DispatchQueue.main.async {
            done()
        }
    }
}

final class BackgroundUploadCall: @unchecked Sendable {
    private let lock: NSLock = NSLock()
    private let progress: @Sendable (Double) -> Void
    private var continuation: CheckedContinuation<Attachment, Error>?
    private var task: URLSessionTask?
    private var cancelled: Bool = false
    private var body: Data = Data()
    private var reported: Double = -1
    private var sentBytes: Int64 = 0
    private var allSent: Bool = false
    private var over: Bool = false

    init(progress: @escaping @Sendable (Double) -> Void) {
        self.progress = progress
    }

    func begin(_ continuation: CheckedContinuation<Attachment, Error>, task: URLSessionTask) {
        let go: Bool = lock.withLock {
            if cancelled { return false }
            self.continuation = continuation
            self.task = task
            return true
        }
        if go {
            task.resume()
        } else {
            task.cancel()
            continuation.resume(throwing: UploadFailure.cancelled)
        }
    }

    var sending: (sent: Int64, done: Bool) {
        lock.withLock { (sentBytes, allSent || over) }
    }

    func sent(_ total: Int64, of expected: Int64) {
        lock.withLock {
            sentBytes = total
            if expected > 0 && total >= expected {
                allSent = true
            }
        }
        guard expected > 0 else { return }
        let value: Double = min(1, max(0, Double(total) / Double(expected)))
        let due: Bool = lock.withLock {
            guard value >= 1 || value - reported >= 0.005 else { return false }
            reported = value
            return true
        }
        if due {
            progress(value)
        }
    }

    func received(_ data: Data) {
        lock.withLock { body.append(data) }
    }

    func complete(response: URLResponse?, error: Error?) {
        if error != nil {
            let stopped: Bool = lock.withLock { cancelled }
            finish(.failure(stopped ? UploadFailure.cancelled : UploadFailure.noConnection))
            return
        }
        let status: Int = (response as? HTTPURLResponse)?.statusCode ?? 0
        let data: Data = lock.withLock { body }
        switch UploadResponse.parse(status: status, body: data) {
        case .success(let file): finish(.success(file))
        case .failure(let failure): finish(.failure(failure))
        }
    }

    func cancel() {
        let parts: (URLSessionTask?, CheckedContinuation<Attachment, Error>?) = lock.withLock {
            cancelled = true
            over = true
            let parts = (task, continuation)
            continuation = nil
            return parts
        }
        parts.0?.cancel()
        parts.1?.resume(throwing: UploadFailure.cancelled)
    }

    func fail(_ failure: UploadFailure) {
        let parts: (URLSessionTask?, CheckedContinuation<Attachment, Error>?) = lock.withLock {
            over = true
            let parts = (task, continuation)
            continuation = nil
            return parts
        }
        parts.0?.cancel()
        parts.1?.resume(throwing: failure)
    }

    private func finish(_ result: Result<Attachment, Error>) {
        let pending: CheckedContinuation<Attachment, Error>? = lock.withLock {
            over = true
            let pending = continuation
            continuation = nil
            return pending
        }
        pending?.resume(with: result)
    }
}
#endif
