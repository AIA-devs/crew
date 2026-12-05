import SwiftUI
import UIKit
import PDFKit
import CrewKit

enum ServerFileMode: Hashable {
    case preview
    case edit
}

enum ServerFileLeave {
    case back
    case close
}

struct ServerFileConflict: Identifiable {
    let id: UUID = UUID()
    let message: String
    let version: String?
}

struct ServerFileFailure: Identifiable {
    let id: UUID = UUID()
    let message: String
}

struct ServerFileAsk: Identifiable {
    let id: UUID = UUID()
    let title: String
    let sessions: [Int]
    let action: @MainActor () -> Void
}

enum ServerFolderFetch {
    case folder(ServerFolder)
    case failed(String)

    static func run(_ path: String, socket: URL?) async -> ServerFolderFetch {
        guard let socket, let url = path.isEmpty ? ServerFileEndpoint.workspace(socket: socket) : ServerFileEndpoint.view(socket: socket, path: path, folder: true) else {
            return .failed("No server yet. Set its address in Settings.")
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch {
            return .failed("Crew couldn’t reach the server. Check the connection and try again.")
        }
        switch ServerFileResponse.decode(result.0) {
        case .folder(let folder):
            return .folder(folder)
        case .refused(let refusal):
            return .failed(refusal.error)
        case .file:
            return .failed("This is a file, not a folder.")
        case nil:
            let status: Int = (result.1 as? HTTPURLResponse)?.statusCode ?? 0
            return .failed(status == 404 ? "This Crew server can’t show folders yet." : "The server’s answer wasn’t understood. Try again.")
        }
    }
}

enum ServerPDFState {
    case idle
    case loading(Double)
    case loaded(PDFDocument)
    case failed
}

@MainActor
@Observable
final class ServerFileSession: Identifiable {
    static let pdfLimit: Int = 64 * 1024 * 1024

    let id: Int
    let target: ServerFileTarget
    private(set) var phase: ServerFilePhase = .loading
    private(set) var attempt: Int = 0
    private(set) var mode: ServerFileMode = .preview
    private(set) var revision: Int = 0
    private(set) var dirty: Bool = false
    private(set) var saving: Bool = false
    var conflict: ServerFileConflict? = nil
    var failure: ServerFileFailure? = nil
    private(set) var downloading: Bool = false
    private(set) var progress: Double = 0
    var shareURL: URL? = nil
    var downloadFailed: Bool = false
    private(set) var pdf: ServerPDFState = .idle
    private(set) var tree: ServerFolderTree? = nil
    @ObservationIgnored private(set) var draft: String = ""
    @ObservationIgnored private var previewed: String = ""
    @ObservationIgnored private var loadedAttempt: Int? = nil
    @ObservationIgnored private var downloadTask: Task<Void, Never>? = nil
    @ObservationIgnored private var pdfTask: Task<Void, Never>? = nil
    @ObservationIgnored private var parseTask: Task<Void, Never>? = nil
    @ObservationIgnored private var folderTasks: [String: Task<Void, Never>] = [:]

    init(id: Int, target: ServerFileTarget) {
        self.id = id
        self.target = target
    }

    var file: ServerFile? {
        if case .loaded(let file, _) = phase { return file }
        return nil
    }

    var editable: Bool {
        file?.editable == true
    }

    var isFolder: Bool {
        tree != nil || target.isWorkspace
    }

    var name: String {
        if let tree { return tree.name }
        if let file { return file.name }
        if target.isWorkspace { return ServerFolderText.workspace }
        return target.path.split(separator: "/").last.map(String.init) ?? target.path
    }

    var display: String {
        if let tree { return tree.display }
        if let file { return file.display }
        if case .refused(let refusal) = phase, let shown = refusal.display ?? refusal.path { return shown }
        if target.isWorkspace { return ServerFolderText.workspace }
        return target.path
    }

    var copyPath: String? {
        if let tree { return tree.isWorkspace ? nil : tree.display }
        if let file { return file.display }
        return target.isWorkspace ? nil : target.path
    }

    func retry() {
        attempt += 1
    }

    func load(socket: URL?) async {
        guard loadedAttempt != attempt else { return }
        guard let socket, let url = target.isWorkspace ? ServerFileEndpoint.workspace(socket: socket) : ServerFileEndpoint.view(socket: socket, path: target.path, folder: true) else {
            phase = .failed("No server yet. Set its address in Settings.")
            return
        }
        phase = .loading
        pdfTask?.cancel()
        pdf = .idle
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch {
            if !Task.isCancelled {
                phase = .failed("Crew couldn’t reach the server. Check the connection and try again.")
            }
            return
        }
        guard let answer = ServerFileResponse.decode(result.0) else {
            let status: Int = (result.1 as? HTTPURLResponse)?.statusCode ?? 0
            let missing: String = target.isWorkspace ? "This Crew server can’t show folders yet." : "This Crew server can’t open files yet."
            phase = .failed(status == 404 ? missing : "The server’s answer wasn’t understood. Try again.")
            return
        }
        switch answer {
        case .refused(let refusal):
            phase = .refused(refusal)
            loadedAttempt = attempt
        case .folder(let folder):
            if tree == nil {
                tree = ServerFolderTree(root: folder)
            } else {
                tree?.loaded(folder, asked: tree?.rootPath ?? folder.path)
            }
            phase = .folder
            loadedAttempt = attempt
            fetchPending(socket: socket)
        case .file(let opened):
            let prepared: ServerFileContent = await Task.detached(priority: .userInitiated) {
                ServerFileContent.make(opened)
            }.value
            guard !Task.isCancelled else { return }
            let text: String = opened.text ?? ""
            draft = text
            previewed = text
            dirty = false
            revision += 1
            phase = .loaded(opened, prepared)
            loadedAttempt = attempt
        }
    }

    func toggle(_ path: String, socket: URL?) {
        guard tree?.toggle(path) == true else { return }
        fetch(path, socket: socket)
    }

    func retryFolder(_ path: String, socket: URL?) {
        guard tree?.retry(path) == true else { return }
        fetch(path, socket: socket)
    }

    func reroot(_ path: String, socket: URL?) {
        guard let tree else { return }
        guard path != tree.rootPath else { return }
        if self.tree?.reroot(path) == true {
            fetch(path, socket: socket)
        } else {
            fetchPending(socket: socket)
        }
    }

    func refresh(socket: URL?) async {
        guard let tree else {
            retry()
            return
        }
        let tasks: [Task<Void, Never>] = tree.refreshPaths.map { (path: String) -> Task<Void, Never> in
            fetch(path, socket: socket)
        }
        for task in tasks {
            await task.value
        }
    }

    @discardableResult
    private func fetch(_ path: String, socket: URL?) -> Task<Void, Never> {
        folderTasks[path]?.cancel()
        tree?.begin(path)
        let task: Task<Void, Never> = Task { @MainActor in
            let answer: ServerFolderFetch = await ServerFolderFetch.run(path, socket: socket)
            guard !Task.isCancelled else { return }
            self.folderTasks[path] = nil
            switch answer {
            case .folder(let folder):
                self.tree?.loaded(folder, asked: path)
            case .failed(let message):
                self.tree?.failed(path, message: message)
            }
            self.fetchPending(socket: socket)
        }
        folderTasks[path] = task
        return task
    }

    private func fetchPending(socket: URL?) {
        guard let pending = tree?.pending else { return }
        for path in pending where folderTasks[path] == nil {
            fetch(path, socket: socket)
        }
    }

    func edit(_ text: String) {
        draft = text
        let changed: Bool = text != (file?.text ?? "")
        if dirty != changed {
            dirty = changed
        }
    }

    func show(_ next: ServerFileMode) {
        guard mode != next, editable else { return }
        mode = next
        if next == .preview {
            refreshPreview()
        }
    }

    private func refreshPreview() {
        guard draft != previewed else { return }
        let text: String = draft
        parseTask?.cancel()
        parseTask = Task { @MainActor in
            let blocks: [MarkdownBlock] = await Task.detached(priority: .userInitiated) {
                MarkdownParser.blocks(text)
            }.value
            guard !Task.isCancelled, case .loaded(let current, _) = self.phase else { return }
            self.previewed = text
            self.phase = .loaded(current, .markdown(blocks))
        }
    }

    func reload() {
        conflict = nil
        failure = nil
        parseTask?.cancel()
        dirty = false
        attempt += 1
    }

    @discardableResult
    func save(socket: URL?, version: String? = nil) async -> Bool {
        guard !saving, case .loaded(let file, let content) = phase, file.editable else { return false }
        guard let socket, let request = ServerFileEndpoint.save(socket: socket, path: file.path, text: draft, version: version ?? file.version ?? "") else {
            failure = ServerFileFailure(message: "No server yet. Set its address in Settings.")
            return false
        }
        saving = true
        let data: Data
        do {
            data = try await URLSession.shared.data(for: request).0
        } catch {
            saving = false
            failure = ServerFileFailure(message: ServerFileText.unreachable)
            return false
        }
        saving = false
        switch ServerFileSaveResult.of(data) {
        case .saved(let saved):
            guard case .loaded = phase else { return false }
            phase = .loaded(saved, content)
            let changed: Bool = draft != (saved.text ?? "")
            if dirty != changed {
                dirty = changed
            }
            return true
        case .changed(let message, let current):
            conflict = ServerFileConflict(message: message, version: current)
            return false
        case .refused(let message):
            failure = ServerFileFailure(message: message)
            return false
        }
    }

    func loadPDF(socket: URL?) {
        guard case .idle = pdf else { return }
        guard let file, file.size <= ServerFileSession.pdfLimit, let socket, let url = ServerFileEndpoint.raw(socket: socket, path: file.path) else {
            pdf = .failed
            return
        }
        pdf = .loading(0)
        pdfTask = Task { @MainActor in
            var request = URLRequest(url: url)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let delegate = DownloadProgress { (value: Double) in
                Task { @MainActor in
                    if case .loading = self.pdf {
                        self.pdf = .loading(value)
                    }
                }
            }
            let result: (Data, URLResponse)? = try? await URLSession.shared.data(for: request, delegate: delegate)
            guard !Task.isCancelled else { return }
            guard let result, (result.1 as? HTTPURLResponse)?.statusCode == 200 else {
                self.pdf = .failed
                return
            }
            if let document = PDFDocument(data: result.0), document.pageCount > 0 {
                self.pdf = .loaded(document)
            } else {
                self.pdf = .failed
            }
        }
    }

    func startDownload(socket: URL?) {
        guard !downloading, let file, let socket, let remote = ServerFileEndpoint.raw(socket: socket, path: file.path, download: true) else { return }
        downloading = true
        progress = 0
        let name: String = file.name
        downloadTask = Task { @MainActor in
            let local: URL? = await ServerFileDownload.fetch(remote, name: name) { (value: Double) in
                self.progress = value
            }
            let cancelled: Bool = Task.isCancelled
            self.downloading = false
            self.downloadTask = nil
            if let local, !cancelled {
                self.shareURL = local
            } else if !cancelled {
                self.downloadFailed = true
            }
        }
    }

    func cancelDownload() {
        downloadTask?.cancel()
    }

    func stop() {
        downloadTask?.cancel()
        pdfTask?.cancel()
        parseTask?.cancel()
        for task in folderTasks.values {
            task.cancel()
        }
        folderTasks = [:]
    }
}

@MainActor
@Observable
final class ServerFileStack {
    private(set) var sessions: [ServerFileSession] = []
    var ask: ServerFileAsk? = nil
    @ObservationIgnored private var serial: Int = 0

    init() {}

    init(root: ServerFileTarget) {
        sessions = [make(root)]
    }

    var top: ServerFileSession? {
        sessions.last
    }

    var dirty: Bool {
        sessions.contains { (session: ServerFileSession) -> Bool in session.dirty }
    }

    func session(_ id: Int) -> ServerFileSession? {
        sessions.first { (session: ServerFileSession) -> Bool in session.id == id }
    }

    static let limit: Int = 8

    @discardableResult
    func push(_ target: ServerFileTarget) -> ServerFileSession {
        let session: ServerFileSession = make(target)
        sessions.append(session)
        return session
    }

    func open(_ target: ServerFileTarget) {
        if let top, top.target == target {
            return
        }
        push(target)
        while sessions.count > ServerFileStack.limit, let index = sessions.dropLast().firstIndex(where: { (session: ServerFileSession) -> Bool in !session.dirty }) {
            sessions.remove(at: index).stop()
        }
    }

    func pop() {
        guard sessions.count > 1 else { return }
        sessions.removeLast().stop()
    }

    func clear() {
        for session in sessions {
            session.stop()
        }
        sessions = []
        ask = nil
    }

    func keepPushed(_ ids: [Int]) {
        let wanted: Set<Int> = Set(ids)
        let kept: [ServerFileSession] = sessions.enumerated().filter { (pair: (offset: Int, element: ServerFileSession)) -> Bool in
            pair.offset == 0 || wanted.contains(pair.element.id)
        }.map { (pair: (offset: Int, element: ServerFileSession)) -> ServerFileSession in pair.element }
        guard kept.count != sessions.count else { return }
        for session in sessions where !kept.contains(where: { $0 === session }) {
            session.stop()
        }
        sessions = kept
    }

    func leave(_ kind: ServerFileLeave, then action: @escaping @MainActor () -> Void) {
        let affected: [ServerFileSession] = kind == .back ? Array(sessions.suffix(1)) : sessions
        let unsaved: [ServerFileSession] = affected.filter { (session: ServerFileSession) -> Bool in session.dirty }
        guard let first = unsaved.first else {
            action()
            return
        }
        let title: String = unsaved.count == 1 ? "Save changes to “\(first.name)”?" : "Save changes to \(unsaved.count) files?"
        ask = ServerFileAsk(title: title, sessions: unsaved.map { (session: ServerFileSession) -> Int in session.id }, action: action)
    }

    func answer(_ question: ServerFileAsk, save: Bool, socket: URL?) async {
        if ask?.id == question.id {
            ask = nil
        }
        guard save else {
            question.action()
            return
        }
        for id in question.sessions.reversed() {
            guard let session = self.session(id) else { continue }
            if await session.save(socket: socket) { continue }
            if let index = sessions.firstIndex(where: { $0 === session }), index < sessions.count - 1 {
                for dropped in sessions[(index + 1)...] {
                    dropped.stop()
                }
                sessions = Array(sessions[...index])
            }
            return
        }
        question.action()
    }

    private func make(_ target: ServerFileTarget) -> ServerFileSession {
        serial += 1
        return ServerFileSession(id: serial, target: target)
    }
}
