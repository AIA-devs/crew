#if !targetEnvironment(macCatalyst)
import CrewKit
import Foundation
import Observation
import UIKit
import UserNotifications

@MainActor
@Observable
final class ShareOutbox {
    static let lostFile: String = "The file is no longer on the iPhone"
    static let settleTime: TimeInterval = 15
    static let stallTime: TimeInterval = 20
    static let maxRounds: Int = 6

    private(set) var entries: [ShareEntry] = []
    private(set) var progress: [String: Double] = [:]
    @ObservationIgnored private let store: ShareStore? = SharedGroup.store
    @ObservationIgnored private var sessions: [String: ShareSession] = [:]
    @ObservationIgnored private var replies: [String: [ShareReply]] = [:]
    @ObservationIgnored private var rounds: [String: Int] = [:]
    @ObservationIgnored private var sent: Set<String> = []
    @ObservationIgnored private var steps: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var completions: [String: () -> Void] = [:]
    @ObservationIgnored private var later: Set<String> = []
    @ObservationIgnored private var started: Bool = false
    @ObservationIgnored var handOver: (@MainActor (SharePackage, [Attachment]) async -> Bool)?

    func start() {
        guard !started, store != nil else { return }
        started = true
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { (_, _, _, _, _) in
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: ShareSignal.arrived, object: nil)
            }
        }, ShareSignal.name, nil, .deliverImmediately)
        NotificationCenter.default.addObserver(forName: ShareSignal.arrived, object: nil, queue: .main) { [weak self] (_: Notification) in
            MainActor.assumeIsolated {
                self?.refresh()
            }
        }
        reload()
        for entry in entries where entry.error == nil {
            _ = attached(entry.id)
        }
    }

    func refresh() {
        guard let store else { return }
        store.clean(now: Date())
        reload()
        rounds = [:]
        for entry in entries where entry.error == nil && !sent.contains(entry.id) {
            enqueue(entry.id) { [weak self] in
                await self?.look(entry.id)
            }
        }
    }

    func pending(server: URL?) -> [OutboxItem] {
        guard !entries.isEmpty, let server else { return [] }
        return entries.filter { $0.package.server == server }.map(\.outboxItem)
    }

    func holds(_ id: String) -> Bool {
        entries.contains { $0.id == id }
    }

    func status(_ id: String, online: Bool) -> String? {
        guard let entry = entries.first(where: { $0.id == id }), entry.error == nil else { return nil }
        if !online { return "Waiting for Crew" }
        guard let value = progress[id], value < 1, !entry.package.files.isEmpty else { return "Sending…" }
        return "Sending… \(Int((value * 100).rounded(.down)))%"
    }

    func fileURL(_ fileId: String) -> URL? {
        guard let store, let (id, part) = ShareFileID.parse(fileId), let entry = entries.first(where: { $0.id == id }) else { return nil }
        return store.file(entry.package, part: part)
    }

    func note(_ state: CrewState) {
        guard !entries.isEmpty else { return }
        for entry in entries where state.messages(for: entry.package.agentId).contains(where: { $0.clientId == entry.id }) {
            forget(entry.id)
        }
    }

    func retry(_ id: String) {
        guard let store, holds(id) else { return }
        store.setError(id, nil)
        rounds[id] = 0
        reload()
        enqueue(id) { [weak self] in
            await self?.again(id)
        }
    }

    func delete(_ id: String) {
        forget(id)
    }

    func handleEvents(identifier: String, completion: @escaping () -> Void) -> Bool {
        guard let id = ShareSession.packageId(identifier) else { return false }
        guard store?.entry(id) != nil else {
            attached(id)?.close()
            sessions[id] = nil
            completion()
            return true
        }
        completions.updateValue(completion, forKey: id)?()
        reload()
        _ = attached(id)
        return true
    }

    private func reload() {
        guard let store else { return }
        let next: [ShareEntry] = store.entries()
        if next != entries {
            entries = next
        }
    }

    private func attached(_ id: String) -> ShareSession? {
        if let session = sessions[id] { return session }
        guard let store else { return nil }
        let session: ShareSession = ShareSession(id: id, store: store) { [weak self] (event: ShareEvent) in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    self?.received(event, id: id)
                }
            }
        }
        sessions[id] = session
        return session
    }

    private func enqueue(_ id: String, _ step: @escaping @MainActor () async -> Void) {
        let before: Task<Void, Never>? = steps[id]
        steps[id] = Task { @MainActor in
            await before?.value
            let assertion = BackgroundAssertion(name: "crew-share")
            await step()
            assertion.end()
        }
    }

    private func received(_ event: ShareEvent, id: String) {
        switch event {
        case .progress(let value):
            if holds(id) {
                progress[id] = value
            }
        case .ended(let reply):
            replies[id, default: []].append(reply)
            enqueue(id) { [weak self] in
                await self?.settle(id)
            }
        case .drained:
            enqueue(id) { [weak self] in
                self?.completions.removeValue(forKey: id)?()
            }
        case .lost:
            sessions[id] = nil
            completions.removeValue(forKey: id)?()
            lookLater(id, after: 5)
        }
    }

    private func lookLater(_ id: String, after seconds: TimeInterval) {
        guard later.insert(id).inserted else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            self?.later.remove(id)
            guard let self, UIApplication.shared.applicationState != .background, self.holds(id), !self.sent.contains(id) else { return }
            self.enqueue(id) { [weak self] in
                await self?.look(id)
            }
        }
    }

    private func look(_ id: String) async {
        guard let entry = store?.entry(id), entry.error == nil, !sent.contains(id), let session = attached(id) else { return }
        let tasks: [URLSessionTask] = await session.running()
        let fresh: Bool = Date().timeIntervalSince(entry.package.createdAt) < ShareOutbox.settleTime
        guard !tasks.isEmpty else {
            let reply: ShareReply = await ShareOutbox.ask(entry.package)
            if fresh, case .submit = entry.step(reply) {
                lookLater(id, after: 5)
                return
            }
            await act(id, reply)
            return
        }
        session.watch(entry.package, tasks: tasks)
        let held: Bool = tasks.allSatisfy { ($0.earliestBeginDate ?? .distantPast) > Date() }
        if !held {
            if fresh { return }
            let before: Int64 = tasks.reduce(0) { $0 + $1.countOfBytesSent }
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(ShareOutbox.stallTime * 1_000_000_000))
                self?.enqueue(id) { [weak self] in
                    await self?.unstick(id, before: before)
                }
            }
            return
        }
        await restart(id, session: session, tasks: tasks)
    }

    private func unstick(_ id: String, before: Int64) async {
        guard UIApplication.shared.applicationState == .active, holds(id), !sent.contains(id), let session = sessions[id] else { return }
        let tasks: [URLSessionTask] = await session.running()
        guard !tasks.isEmpty, tasks.reduce(0, { $0 + $1.countOfBytesSent }) == before else { return }
        guard tasks.contains(where: { $0.countOfBytesExpectedToSend <= 0 || $0.countOfBytesSent < $0.countOfBytesExpectedToSend }) else { return }
        await restart(id, session: session, tasks: tasks)
    }

    private func restart(_ id: String, session: ShareSession, tasks: [URLSessionTask]) async {
        guard let entry = store?.entry(id) else { return }
        let reply: ShareReply = await ShareOutbox.ask(entry.package)
        if reply == .trouble { return }
        session.drop(tasks)
        replies[id] = nil
        await act(id, reply)
    }

    private func settle(_ id: String) async {
        guard let entry = store?.entry(id), entry.error == nil, !sent.contains(id) else {
            replies[id] = nil
            return
        }
        guard let session = attached(id), let got = replies[id], !got.isEmpty else { return }
        let decided: ShareReply? = ShareReply.settled(got)
        if decided == nil {
            guard await session.running().isEmpty else { return }
        }
        replies[id] = nil
        if let decided {
            await act(id, decided)
        } else if got.contains(.trouble) {
            await act(id, .trouble)
        } else {
            await act(id, ShareOutbox.ask(entry.package))
        }
    }

    private func again(_ id: String) async {
        guard let store, let entry = store.entry(id) else { return }
        let reply: ShareReply = await ShareOutbox.ask(entry.package)
        guard case .share(let status) = reply, status.state == .failed else {
            await act(id, reply)
            return
        }
        drop(id)
        guard let renewed = store.renew(id) else { return }
        reload()
        await act(renewed.id, .share(ShareStatus(state: .unknown)))
    }

    private func act(_ id: String, _ reply: ShareReply) async {
        guard let entry = store?.entry(id) else { return }
        switch entry.step(reply) {
        case .finished:
            finish(id)
        case .submit(let parts, let message):
            rounds[id, default: 0] += 1
            let delay: TimeInterval = rounds[id, default: 0] > ShareOutbox.maxRounds ? 60 : 0
            await submit(entry, parts: parts, message: message, delay: delay)
        case .handOver(let files):
            if await handOver?(entry.package, files) == true {
                forget(id)
            }
        case .failed(let error):
            fail(entry, error)
        case .later:
            await postpone(entry)
        }
    }

    private func submit(_ entry: ShareEntry, parts: [Int], message: Bool, delay: TimeInterval) async {
        guard let session = attached(entry.id) else { return }
        _ = await session.running()
        if parts.contains(where: { store?.file(entry.package, part: $0) == nil }) {
            fail(entry, ShareOutbox.lostFile)
            return
        }
        if !session.submit(entry.package, parts: parts, message: message, delay: delay) {
            lookLater(entry.id, after: 5)
        }
    }

    private func postpone(_ entry: ShareEntry) async {
        let age: TimeInterval = Date().timeIntervalSince(entry.package.createdAt)
        if age >= ShareRetry.noteAfter, !entry.noted {
            store?.setNoted(entry.id)
            tell(entry, title: "Waiting to send to \(entry.package.agentName)", body: "Crew can’t be reached. What you shared will be sent when it can.")
        }
        guard let delay = ShareRetry.delay(age: age) else { return }
        await submit(entry, parts: entry.package.files.indices.filter { entry.uploaded[$0] == nil }, message: true, delay: delay)
    }

    private func fail(_ entry: ShareEntry, _ error: String) {
        drop(entry.id)
        store?.setError(entry.id, error)
        reload()
        tell(entry, title: "Not sent to \(entry.package.agentName)", body: error)
    }

    private func finish(_ id: String) {
        sent.insert(id)
        drop(id)
        guard UIApplication.shared.applicationState == .active else {
            forget(id)
            return
        }
        progress[id] = 1
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            self?.forget(id)
        }
    }

    private func forget(_ id: String) {
        drop(id)
        store?.remove(id)
        progress[id] = nil
        rounds[id] = nil
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["share-\(id)"])
        reload()
    }

    private func drop(_ id: String) {
        sessions[id]?.close()
        sessions[id] = nil
        replies[id] = nil
        completions.removeValue(forKey: id)?()
    }

    private func tell(_ entry: ShareEntry, title: String, body: String) {
        guard UIApplication.shared.applicationState != .active else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["agentId": entry.package.agentId]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "share-\(entry.id)", content: content, trigger: nil))
    }

    private static func ask(_ package: SharePackage) async -> ShareReply {
        guard let url = ShareEndpoint.status(socket: package.server, id: package.id) else { return .trouble }
        var request: URLRequest = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpMethod = "GET"
        guard let (data, response) = try? await URLSession.shared.data(for: request), let http = response as? HTTPURLResponse else { return .trouble }
        return ShareReply.parse(status: http.statusCode, body: data)
    }
}
#endif
