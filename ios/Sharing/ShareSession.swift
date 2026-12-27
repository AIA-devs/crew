#if !targetEnvironment(macCatalyst)
import CrewKit
import Foundation

enum ShareEvent: Sendable {
    case progress(Double)
    case ended(ShareReply)
    case drained
    case lost
}

enum ShareSignal {
    static let arrived: Notification.Name = Notification.Name("crew.share.arrived")

    static var name: CFString {
        "\(SharedGroup.identifier ?? "crew").share" as CFString
    }

    static func post() {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name), nil, nil, true)
    }
}

final class ShareSession: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let messageTask: String = "message"

    static var prefix: String {
        "\(SharedGroup.identifier ?? "crew").share."
    }

    static func packageId(_ identifier: String) -> String? {
        identifier.hasPrefix(prefix) ? String(identifier.dropFirst(prefix.count)) : nil
    }

    private let id: String
    private let store: ShareStore
    private let resends: Bool
    private let onEvent: @Sendable (ShareEvent) -> Void
    private let lock: NSLock = NSLock()
    private var session: URLSession?
    private var bodies: [Int: Data] = [:]
    private var left: [Int: Int64] = [:]
    private var size: Int64 = 0
    private var reported: Double = -1
    private var dropped: Set<Int> = []

    init(id: String, store: ShareStore, resends: Bool = false, onEvent: @escaping @Sendable (ShareEvent) -> Void) {
        self.id = id
        self.store = store
        self.resends = resends
        self.onEvent = onEvent
        super.init()
        let configuration: URLSessionConfiguration = URLSessionConfiguration.background(withIdentifier: ShareSession.prefix + id)
        configuration.sharedContainerIdentifier = SharedGroup.identifier
        configuration.isDiscretionary = false
        configuration.sessionSendsLaunchEvents = true
        configuration.timeoutIntervalForRequest = URLSessionFileUploader.requestTimeout
        configuration.timeoutIntervalForResource = ShareRetry.life
        let queue: OperationQueue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    }

    private var live: URLSession? {
        lock.withLock { session }
    }

    func running() async -> [URLSessionTask] {
        guard let session = live else { return [] }
        let tasks: [URLSessionTask] = await session.allTasks
        let gone: Set<Int> = lock.withLock { dropped }
        return tasks.filter { ($0.state == .running || $0.state == .suspended) && !gone.contains($0.taskIdentifier) }
    }

    func watch(_ package: SharePackage, tasks: [URLSessionTask]) {
        lock.withLock {
            size = Int64(package.size)
            left = [:]
            for task in tasks {
                guard let part = task.taskDescription.flatMap({ Int($0) }), package.files.indices.contains(part) else { continue }
                left[task.taskIdentifier] = max(0, Int64(package.files[part].size) - task.countOfBytesSent)
            }
        }
        report()
    }

    func submit(_ package: SharePackage, parts: [Int], message: Bool, delay: TimeInterval = 0) -> Bool {
        guard let session = live else { return false }
        var tasks: [URLSessionTask] = []
        if message, let url = ShareEndpoint.message(socket: package.server), let body = store.message(package) {
            tasks.append(task(session, url: url, file: body, mime: "application/json", name: ShareSession.messageTask, size: 0))
        }
        for part in parts {
            guard let url = ShareEndpoint.upload(package: package, part: part), let file = store.file(package, part: part) else {
                drop(tasks)
                return false
            }
            tasks.append(task(session, url: url, file: file, mime: package.files[part].mime, name: String(part), size: package.files[part].size))
        }
        watch(package, tasks: tasks)
        for task in tasks {
            if delay > 0 {
                task.earliestBeginDate = Date().addingTimeInterval(delay)
            }
            task.resume()
        }
        return true
    }

    func drop(_ tasks: [URLSessionTask]) {
        lock.withLock {
            dropped.formUnion(tasks.map(\.taskIdentifier))
        }
        for task in tasks {
            task.cancel()
        }
    }

    func close() {
        let ending: URLSession? = lock.withLock {
            let ending = session
            session = nil
            return ending
        }
        ending?.invalidateAndCancel()
    }

    private func task(_ session: URLSession, url: URL, file: URL, mime: String, name: String, size: Int) -> URLSessionTask {
        var request: URLRequest = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(mime.isEmpty ? "application/octet-stream" : mime, forHTTPHeaderField: "Content-Type")
        let task: URLSessionUploadTask = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = name
        task.countOfBytesClientExpectsToSend = Int64(size) + 1024
        task.countOfBytesClientExpectsToReceive = 1024
        return task
    }

    private func report() {
        let due: Double? = lock.withLock {
            guard size > 0 else { return nil }
            let value: Double = min(1, max(0, 1 - Double(left.values.reduce(0, +)) / Double(size)))
            guard value >= 1 || abs(value - reported) >= 0.01 else { return nil }
            reported = value
            return value
        }
        if let due {
            onEvent(.progress(due))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        let known: Bool = lock.withLock {
            guard left[task.taskIdentifier] != nil else { return false }
            left[task.taskIdentifier] = max(0, totalBytesExpectedToSend - totalBytesSent)
            return true
        }
        if known {
            report()
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.withLock { bodies[dataTask.taskIdentifier, default: Data()].append(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let (body, ours): (Data, Bool) = lock.withLock {
            (bodies.removeValue(forKey: task.taskIdentifier) ?? Data(), dropped.remove(task.taskIdentifier) != nil || self.session == nil)
        }
        if ours { return }
        guard error == nil, let status = (task.response as? HTTPURLResponse)?.statusCode else {
            trouble(task)
            return
        }
        let reply: ShareReply = ShareReply.parse(status: status, body: body)
        if reply == .trouble {
            trouble(task)
            return
        }
        if let part = task.taskDescription.flatMap({ Int($0) }), case .success(let file) = UploadResponse.parse(status: status, body: body) {
            store.setUploaded(id, part: part, file: file)
        }
        onEvent(.ended(reply))
    }

    private func trouble(_ task: URLSessionTask) {
        guard resends, let package = store.entry(id)?.package else {
            onEvent(.ended(.trouble))
            return
        }
        let part: Int? = task.taskDescription.flatMap { Int($0) }
        _ = submit(package, parts: part.map { [$0] } ?? [], message: part == nil, delay: ShareRetry.delay(age: 0) ?? 0)
    }

    func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
        let ended: Bool = lock.withLock {
            let ended = self.session != nil
            self.session = nil
            return ended
        }
        if ended {
            onEvent(.lost)
        }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        onEvent(.drained)
    }
}
#endif
