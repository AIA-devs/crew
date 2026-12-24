import Foundation
import Observation
import CrewKit

struct ChatFocus: Equatable {
    var serial: Int
    var id: Int
    var side: ChatHistorySide
}

struct ChatListFind: Equatable {
    var query: String
    var matches: Set<Int>
    var current: Int?

    func mark(_ id: Int) -> ChatFind? {
        matches.contains(id) ? ChatFind(query: query, current: id == current) : nil
    }
}

@MainActor
@Observable
final class ChatFinder {
    static let pause: UInt64 = 200_000_000

    private(set) var shown: Bool = false
    private(set) var search: ChatSearch = ChatSearch()
    private(set) var marks: ChatListFind? = nil
    private(set) var focus: ChatFocus? = nil
    private(set) var seeking: Int? = nil
    private(set) var lost: ChatSearchFailure? = nil
    private(set) var history: ChatHistory? = nil
    private(set) var version: Int = 0
    private(set) var stuck: Set<ChatHistorySide> = []
    private(set) var fieldRequest: Int = 0
    private(set) var messageRequest: Int = 0
    @ObservationIgnored private var leaving: Bool = false
    @ObservationIgnored private var serial: Int = 0
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var seekTask: Task<Void, Never>?
    @ObservationIgnored private var pageTasks: [ChatHistorySide: Task<Void, Never>] = [:]
    @ObservationIgnored private weak var model: CrewModel?
    @ObservationIgnored private var agentId: String = ""

    var failure: ChatSearchFailure? {
        if case .failed(let failure) = search.phase { return failure }
        return lost
    }

    var busy: Bool { search.phase == .searching || seeking != nil }

    func open(_ agentId: String, model: CrewModel) {
        self.agentId = agentId
        self.model = model
        shown = true
        fieldRequest += 1
    }

    func close() {
        guard shown else { return }
        end()
        messageRequest += 1
    }

    func leave() {
        end()
        drop()
    }

    func type(_ text: String) {
        guard shown, search.type(text) else { return }
        forgetSeek()
        marks = nil
        searchTask?.cancel()
        if search.phase == .searching {
            ask(after: ChatFinder.pause)
        }
    }

    func again() {
        if lost != nil, let id = search.current {
            seek(id, .older)
            return
        }
        guard case .failed = search.phase else { return }
        search.again()
        ask(after: 0)
    }

    func step(_ side: ChatHistorySide, within: (ChatHistorySide) -> Bool) {
        if failure != nil {
            again()
            return
        }
        guard search.canStep else { return }
        if seeking == nil, within(side) { return }
        guard let id = search.step(side) else { return }
        marks?.current = id
        seek(id, side)
    }

    func load(_ side: ChatHistorySide) {
        guard !stuck.contains(side) else { return }
        fetch(side)
    }

    func retry(_ side: ChatHistorySide) {
        stuck.remove(side)
        fetch(side)
    }

    func goDown() {
        leaving = true
    }

    func settled() {
        if leaving || !shown {
            drop()
        }
    }

    private func end() {
        searchTask?.cancel()
        forgetSeek()
        shown = false
        search = ChatSearch()
        marks = nil
        focus = nil
    }

    private func drop() {
        leaving = false
        dropPages()
        guard history != nil else { return }
        history = nil
        version += 1
    }

    private func dropPages() {
        for task in pageTasks.values {
            task.cancel()
        }
        pageTasks = [:]
        stuck = []
    }

    private func forgetSeek() {
        seekTask?.cancel()
        seeking = nil
        lost = nil
    }

    private func ask(after pause: UInt64) {
        let serial: Int = search.serial
        let url: URL? = model?.serverURL.flatMap { ChatSearchEndpoint.search(socket: $0, agentId: agentId, query: search.query) }
        searchTask?.cancel()
        searchTask = Task { [weak self] in
            if pause > 0 {
                try? await Task.sleep(nanoseconds: pause)
            }
            guard !Task.isCancelled else { return }
            let reply: ChatSearchReply<[Int]> = await ChatFinder.get(url) { ChatSearchEndpoint.found($0, status: $1) }
            guard let self, !Task.isCancelled, self.search.take(reply, serial: serial) else { return }
            self.marks = self.search.matches.isEmpty ? nil : ChatListFind(query: self.search.query, matches: Set(self.search.matches), current: self.search.current)
            if let id = self.search.current {
                self.seek(id, .older)
            }
        }
    }

    private func seek(_ id: Int, _ side: ChatHistorySide) {
        forgetSeek()
        guard !holds(id) else {
            show(id, side)
            return
        }
        seeking = id
        let url: URL? = model?.serverURL.flatMap { ChatSearchEndpoint.around(socket: $0, agentId: agentId, id: id) }
        seekTask = Task { [weak self] in
            let reply: ChatSearchReply<ChatHistoryPage> = await ChatFinder.get(url) { ChatSearchEndpoint.page($0, status: $1) }
            guard let self, !Task.isCancelled else { return }
            self.seeking = nil
            switch reply {
            case .failed(let failure):
                self.lost = failure
            case .value(let page):
                self.dropPages()
                self.history = self.history?.joined(page) ?? ChatHistory(page)
                self.version += 1
                self.show(id, side)
            }
        }
    }

    private func show(_ id: Int, _ side: ChatHistorySide) {
        leaving = false
        serial += 1
        focus = ChatFocus(serial: serial, id: id, side: side)
    }

    private func holds(_ id: Int) -> Bool {
        if history?.contains(id) == true { return true }
        guard let state = model?.state, let start = state.historyStart[agentId], id >= start else { return false }
        return state.message(agentId: agentId, id: id) != nil
    }

    private func fetch(_ side: ChatHistorySide) {
        guard let history, pageTasks[side] == nil, let id = side == .older ? history.messages.first?.id : history.messages.last?.id else { return }
        let url: URL? = model?.serverURL.flatMap { ChatSearchEndpoint.beside(socket: $0, agentId: agentId, side: side, id: id) }
        pageTasks[side] = Task { [weak self] in
            let reply: ChatSearchReply<ChatHistoryPage> = await ChatFinder.get(url) { ChatSearchEndpoint.page($0, status: $1) }
            guard let self, !Task.isCancelled else { return }
            self.pageTasks[side] = nil
            switch reply {
            case .failed:
                self.stuck.insert(side)
            case .value(let page):
                self.history?.add(page, side)
                self.version += 1
            }
        }
    }

    private nonisolated static func get<Value: Sendable>(_ url: URL?, _ read: @Sendable (Data, Int) -> ChatSearchReply<Value>) async -> ChatSearchReply<Value> {
        guard let url else { return .failed(.offline) }
        var request: URLRequest = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 15
        guard let result = try? await URLSession.shared.data(for: request) else { return .failed(.offline) }
        return read(result.0, (result.1 as? HTTPURLResponse)?.statusCode ?? 0)
    }
}
