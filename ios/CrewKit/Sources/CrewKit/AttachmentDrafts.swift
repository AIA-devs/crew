import Foundation
import Observation

public struct AttachmentDraft: Hashable, Sendable, Identifiable {
    public enum State: String, Hashable, Sendable {
        case preparing
        case compressing
        case uploading
        case ready
        case failed
    }

    public var id: String
    public var agentId: String
    public var name: String
    public var mime: String
    public var size: Int
    public var state: State
    public var progress: Double
    public var error: String?
    public var file: Attachment?
    public var preview: Data?
    public var readyAt: Date?
    public var duration: Double?

    public init(id: String, agentId: String, name: String, mime: String, size: Int = 0, state: State = .preparing, progress: Double = 0, error: String? = nil, file: Attachment? = nil, preview: Data? = nil, readyAt: Date? = nil, duration: Double? = nil) {
        self.id = id
        self.agentId = agentId
        self.name = name
        self.mime = mime
        self.size = size
        self.state = state
        self.progress = progress
        self.error = error
        self.file = file
        self.preview = preview
        self.readyAt = readyAt
        self.duration = duration
    }

    public var isImage: Bool { mime.lowercased().hasPrefix("image/") }

    public var isAudio: Bool { AudioFiles.isAudio(mime: mime, name: name) }

    public var isVideo: Bool { VideoFiles.isVideo(mime: mime, name: name) }

    public var isBusy: Bool { state == .preparing || state == .compressing || state == .uploading }

    public var isProcessing: Bool { state == .uploading && progress >= 1 }
}

public enum AttachmentReadiness: Hashable, Sendable {
    case empty
    case uploading
    case failed
    case ready([Attachment])
}

public struct AttachmentDrafts: Hashable, Sendable {
    private var items: [AttachmentDraft] = []

    public init() {}

    public var all: [AttachmentDraft] { items }

    public func list(for agentId: String) -> [AttachmentDraft] {
        items.filter { $0.agentId == agentId }
    }

    public func draft(_ id: String) -> AttachmentDraft? {
        items.first { $0.id == id }
    }

    public func room(for agentId: String) -> Int {
        max(0, AttachmentLimits.maxPerMessage - list(for: agentId).count)
    }

    @discardableResult
    public mutating func add(agentId: String, name: String, mime: String, size: Int = 0, preview: Data? = nil, id: String = ClientID.make()) -> AttachmentDraft? {
        guard room(for: agentId) > 0, draft(id) == nil else { return nil }
        let draft = AttachmentDraft(id: id, agentId: agentId, name: name, mime: mime, size: size, state: .preparing, progress: 0, preview: preview)
        items.append(draft)
        return draft
    }

    @discardableResult
    public mutating func restore(agentId: String, files: [DraftFile]) -> [AttachmentDraft] {
        var added: [AttachmentDraft] = []
        for saved in files where room(for: agentId) > 0 {
            guard !items.contains(where: { $0.agentId == agentId && $0.file?.id == saved.file.id }) else { continue }
            let draft = AttachmentDraft(id: ClientID.make(), agentId: agentId, name: saved.file.name, mime: saved.file.mime, size: saved.file.size, state: .ready, progress: 1, file: saved.file, preview: saved.preview, readyAt: saved.readyAt, duration: saved.file.duration)
            items.append(draft)
            added.append(draft)
        }
        return added
    }

    public mutating func removeAll() {
        items = []
    }

    public mutating func setPreview(_ id: String, _ data: Data?) {
        update(id) { $0.preview = data }
    }

    public mutating func setDuration(_ id: String, _ seconds: Double?) {
        update(id) { $0.duration = seconds.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
    }

    public mutating func compressing(_ id: String, _ value: Double) {
        update(id) { draft in
            guard draft.state == .preparing || draft.state == .compressing else { return }
            draft.state = .compressing
            draft.progress = min(1, max(0, value.isFinite ? value : 0))
            draft.error = nil
        }
    }

    public mutating func prepared(_ id: String, name: String, mime: String, size: Int) -> Bool {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return false }
        items[index].name = name
        items[index].mime = mime
        items[index].size = size
        if let problem = AttachmentLimits.problem(size: size, mime: mime, name: name) {
            items[index].state = .failed
            items[index].error = problem
            return false
        }
        items[index].state = .uploading
        items[index].progress = 0
        items[index].error = nil
        return true
    }

    public mutating func progress(_ id: String, _ value: Double) {
        update(id) { draft in
            guard draft.state == .uploading else { return }
            draft.progress = min(1, max(0, value.isFinite ? value : 0))
        }
    }

    public mutating func uploaded(_ id: String, file: Attachment, now: Date = Date()) {
        update(id) { draft in
            draft.state = .ready
            draft.progress = 1
            draft.error = nil
            draft.file = file
            draft.readyAt = now
            draft.mime = file.mime
            draft.size = file.size
        }
    }

    public mutating func failed(_ id: String, error: String) {
        update(id) { draft in
            draft.state = .failed
            draft.error = error
        }
    }

    @discardableResult
    public mutating func retry(_ id: String) -> Bool {
        guard let index = items.firstIndex(where: { $0.id == id }), items[index].state == .failed else { return false }
        items[index].state = .uploading
        items[index].progress = 0
        items[index].error = nil
        return true
    }

    @discardableResult
    public mutating func restart(_ id: String) -> Bool {
        guard let index = items.firstIndex(where: { $0.id == id }), items[index].state == .failed else { return false }
        items[index].state = .preparing
        items[index].progress = 0
        items[index].error = nil
        return true
    }

    public mutating func remove(_ id: String) {
        items.removeAll { $0.id == id }
    }

    public func readiness(for agentId: String) -> AttachmentReadiness {
        let list = list(for: agentId)
        if list.isEmpty { return .empty }
        if list.contains(where: { $0.state == .failed }) { return .failed }
        if list.contains(where: \.isBusy) { return .uploading }
        return .ready(list.compactMap(\.file))
    }

    public mutating func takeReady(agentId: String) -> [Attachment] {
        let taken = items.filter { $0.agentId == agentId && $0.state == .ready }
        guard !taken.isEmpty else { return [] }
        let ids = Set(taken.map(\.id))
        items.removeAll { ids.contains($0.id) }
        return taken.compactMap(\.file)
    }

    private mutating func update(_ id: String, _ change: (inout AttachmentDraft) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[index])
    }
}

enum UploadSource: Sendable {
    case data(Data)
    case file(URL)
}

@MainActor
@Observable
public final class AttachmentUploads {
    public private(set) var drafts = AttachmentDrafts()

    @ObservationIgnored private let uploader: any FileUploading
    @ObservationIgnored private let socketURL: @MainActor () -> URL?
    @ObservationIgnored private var sources: [String: UploadSource] = [:]
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var preparations: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var again: [String: @MainActor () -> Task<Void, Never>] = [:]
    @ObservationIgnored private var held: [String: URL] = [:]
    @ObservationIgnored private var generations: [String: Int] = [:]
    @ObservationIgnored private var counter = 0
    @ObservationIgnored public var onChange: (@MainActor () -> Void)?

    public init(uploader: any FileUploading, socketURL: @escaping @MainActor () -> URL?) {
        self.uploader = uploader
        self.socketURL = socketURL
    }

    public func list(for agentId: String) -> [AttachmentDraft] {
        drafts.list(for: agentId)
    }

    public func room(for agentId: String) -> Int {
        drafts.room(for: agentId)
    }

    public func readiness(for agentId: String) -> AttachmentReadiness {
        drafts.readiness(for: agentId)
    }

    @discardableResult
    public func begin(agentId: String, name: String, mime: String, preview: Data? = nil) -> String? {
        drafts.add(agentId: agentId, name: name, mime: mime, preview: preview)?.id
    }

    public func setPreview(_ id: String, _ data: Data?) {
        drafts.setPreview(id, data)
    }

    public func setDuration(_ id: String, _ seconds: Double?) {
        drafts.setDuration(id, seconds)
    }

    public func compressing(_ id: String, progress: Double) {
        drafts.compressing(id, progress)
    }

    public func isActive(_ id: String) -> Bool {
        drafts.draft(id) != nil
    }

    public func preparing(_ id: String, task: Task<Void, Never>) {
        guard drafts.draft(id) != nil else {
            task.cancel()
            return
        }
        preparations.removeValue(forKey: id)?.cancel()
        preparations[id] = task
    }

    public func prepared(_ id: String, data: Data, name: String, mime: String) {
        guard drafts.draft(id) != nil else { return }
        preparations[id] = nil
        drop(id)
        if drafts.prepared(id, name: name, mime: mime, size: data.count) {
            sources[id] = .data(data)
            start(id)
        }
    }

    public func prepared(_ id: String, file: URL, name: String, mime: String) {
        guard drafts.draft(id) != nil else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        preparations[id] = nil
        drop(id)
        let size: Int = AttachmentUploads.fileSize(file)
        if drafts.prepared(id, name: name, mime: mime, size: size) {
            sources[id] = .file(file)
            start(id)
        } else {
            try? FileManager.default.removeItem(at: file)
        }
    }

    public func prepareFailed(_ id: String, error: String) {
        preparations[id] = nil
        stop(id)
        drop(id)
        drafts.failed(id, error: error)
    }

    public func prepareFailed(_ id: String, error: String, keeping file: URL, retry: @escaping @MainActor () -> Task<Void, Never>) {
        guard drafts.draft(id) != nil else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        prepareFailed(id, error: error)
        release(id)
        held[id] = file
        again[id] = retry
    }

    public func retry(_ id: String) {
        if let rerun = again[id] {
            guard drafts.restart(id) else { return }
            again[id] = nil
            held[id] = nil
            preparing(id, task: rerun())
            return
        }
        guard sources[id] != nil, drafts.retry(id) else { return }
        start(id)
    }

    public func remove(_ id: String) {
        preparations.removeValue(forKey: id)?.cancel()
        stop(id)
        drop(id)
        release(id)
        drafts.remove(id)
        onChange?()
    }

    public func take(agentId: String) -> [Attachment] {
        let ids = drafts.list(for: agentId).filter { $0.state == .ready }.map(\.id)
        let files = drafts.takeReady(agentId: agentId)
        for id in ids {
            stop(id)
            drop(id)
        }
        onChange?()
        return files
    }

    public func restore(_ chats: [String: ChatDraft]) {
        for (agentId, chat) in chats.sorted(by: { $0.key < $1.key }) where !chat.files.isEmpty {
            drafts.restore(agentId: agentId, files: chat.files)
        }
    }

    public func removeAll() {
        for id in Array(preparations.keys) {
            preparations.removeValue(forKey: id)?.cancel()
        }
        for id in Array(held.keys) {
            release(id)
        }
        again = [:]
        for id in Array(tasks.keys) {
            stop(id)
        }
        for id in Array(sources.keys) {
            drop(id)
        }
        drafts.removeAll()
    }

    public nonisolated static func fileSize(_ file: URL) -> Int {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: file.path) else { return 0 }
        return (attributes[.size] as? NSNumber)?.intValue ?? 0
    }

    private func release(_ id: String) {
        again[id] = nil
        if let file = held.removeValue(forKey: id) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    private func drop(_ id: String) {
        guard let source = sources.removeValue(forKey: id) else { return }
        if case .file(let url) = source {
            try? FileManager.default.removeItem(at: url)
        }
    }

    private func stop(_ id: String) {
        tasks.removeValue(forKey: id)?.cancel()
        generations[id] = nil
    }

    private func start(_ id: String) {
        stop(id)
        guard let draft = drafts.draft(id), let source = sources[id] else { return }
        guard let socket = socketURL(), let url = FileEndpoint.upload(socket: socket, agentId: draft.agentId, name: draft.name) else {
            drafts.failed(id, error: "No server")
            return
        }
        counter += 1
        let generation = counter
        generations[id] = generation
        let uploader = self.uploader
        let mime = draft.mime
        let report: @Sendable (Double) -> Void = { [weak self] value in
            guard let self else { return }
            Task { @MainActor in
                self.progressed(id, generation: generation, value: value)
            }
        }
        tasks[id] = Task { [weak self] in
            let result: Result<Attachment, Error>
            do {
                let file: Attachment
                switch source {
                case .data(let data):
                    file = try await uploader.upload(data, to: url, mime: mime, progress: report)
                case .file(let path):
                    file = try await uploader.upload(file: path, to: url, mime: mime, progress: report)
                }
                result = .success(file)
            } catch {
                result = .failure(error)
            }
            self?.finished(id, generation: generation, result: result)
        }
    }

    private func progressed(_ id: String, generation: Int, value: Double) {
        guard generations[id] == generation else { return }
        drafts.progress(id, value)
    }

    private func finished(_ id: String, generation: Int, result: Result<Attachment, Error>) {
        guard generations[id] == generation else { return }
        tasks[id] = nil
        switch result {
        case .success(let file):
            drop(id)
            drafts.uploaded(id, file: file)
            onChange?()
        case .failure(let error):
            if let failure = error as? UploadFailure {
                if failure == .cancelled { return }
                drafts.failed(id, error: failure.message)
            } else {
                drafts.failed(id, error: "No connection")
            }
        }
    }
}
