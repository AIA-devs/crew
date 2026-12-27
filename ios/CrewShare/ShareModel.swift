import CrewKit
import Foundation
import Observation
import QuickLookThumbnailing
import UIKit

struct SharePiece: Identifiable {
    enum State {
        case loading
        case ready(ShareItem)
        case failed(String)
    }

    let id: Int
    var name: String
    var state: State
    var picture: UIImage?

    var item: ShareItem? {
        if case .ready(let item) = state { return item }
        return nil
    }

    var error: String? {
        if case .failed(let error) = state { return error }
        return nil
    }
}

@MainActor
@Observable
final class ShareModel {
    enum Reach {
        case checking
        case open
        case closed
    }

    static let someFailed: String = "Some files could not be read. Tap Send to send the rest."
    static let noSpace: String = "Couldn’t keep what you shared. Free some space on the iPhone and try again."

    let context: ShareContext?
    let grouped: Bool
    private(set) var pieces: [SharePiece] = []
    private(set) var texts: [String] = []
    private(set) var loading: Bool = true
    private(set) var sending: Bool = false
    private(set) var reach: Reach = .checking
    var problem: String?
    var words: String = ""
    var chat: ShareChat?
    var query: String = ""
    @ObservationIgnored private let store: ShareStore?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var staging: URL?
    @ObservationIgnored private var sessions: [ShareSession] = []
    @ObservationIgnored private var made: Int = 0

    init() {
        let store: ShareStore? = SharedGroup.store
        let context: ShareContext? = store?.context()
        self.store = store
        self.context = context
        grouped = store != nil
        if let context {
            LookArt.shared.setURLs(context.artURLs)
        }
    }

    var chats: [ShareChat] {
        context?.chats(matching: query) ?? []
    }

    var hasContent: Bool {
        loading || pieces.contains { $0.item != nil } || !message.isEmpty
    }

    private var failures: Int {
        pieces.filter { $0.error != nil }.count
    }

    var canSend: Bool {
        chat != nil && hasContent && !sending
    }

    var message: String {
        ShareText.message(words: words, shared: texts)
    }

    func begin(_ inputs: [NSExtensionItem]) {
        guard work == nil, context != nil, let store else { return }
        work = Task { [weak self] in
            await self?.load(inputs, store: store)
        }
        Task { [weak self] in
            await self?.check()
        }
    }

    func leave() {
        work?.cancel()
        if let staging {
            try? FileManager.default.removeItem(at: staging)
        }
    }

    func send() async -> Bool {
        guard canSend, let chat, let context, let store else { return false }
        sending = true
        let failed: Int = failures
        await work?.value
        guard work?.isCancelled == false else { return false }
        if failures > failed, pieces.contains(where: { $0.item != nil }) {
            problem = ShareModel.someFailed
            sending = false
            return false
        }
        let items: [ShareItem] = pieces.compactMap(\.item)
        let text: String = message
        guard !items.isEmpty || !text.isEmpty else {
            sending = false
            return false
        }
        let packages: [SharePackage]? = await Task.detached(priority: .userInitiated) {
            try? store.commit(server: context.server, chat: chat, text: text, items: items, now: Date())
        }.value
        guard let packages else {
            problem = ShareModel.noSpace
            sending = false
            return false
        }
        for package in packages {
            let id: String = package.id
            let session: ShareSession = ShareSession(id: id, store: store, resends: true) { (event: ShareEvent) in
                guard case .ended(let reply) = event else { return }
                switch reply {
                case .share(let status) where status.state == .sent: store.remove(id)
                case .share(let status) where status.state == .failed: store.setError(id, status.error ?? "Not delivered")
                case .refused(let error): store.setError(id, error)
                case .share, .older, .trouble: break
                }
            }
            sessions.append(session)
            _ = session.submit(package, parts: Array(package.files.indices), message: true)
        }
        if let staging {
            try? FileManager.default.removeItem(at: staging)
        }
        ShareSignal.post()
        return true
    }

    private func load(_ inputs: [NSExtensionItem], store: ShareStore) async {
        defer { loading = false }
        guard let folder = try? store.makeStaging() else {
            problem = ShareModel.noSpace
            return
        }
        staging = folder
        var waiting: [(NSItemProvider, Int?, String?)] = []
        for input in inputs {
            let title: String? = input.attributedContentText?.string ?? input.attributedTitle?.string
            let providers: [NSItemProvider] = input.attachments ?? []
            if providers.isEmpty, let title {
                texts.append(title)
            }
            for provider in providers {
                switch ShareLoader.kind(provider) {
                case .link, .text:
                    waiting.append((provider, nil, title))
                case .file, .fileURL, .unknown:
                    waiting.append((provider, add(provider.suggestedName ?? "File"), title))
                }
            }
        }
        for (provider, id, title) in waiting {
            if Task.isCancelled { return }
            take(await ShareLoader.load(provider, into: folder), id: id, title: title)
        }
    }

    private func take(_ loaded: ShareLoaded, id: Int?, title: String?) {
        switch loaded {
        case .text(let text):
            texts.append(text)
            drop(id)
        case .link(let url):
            texts.append(ShareText.link(url, title: title))
            drop(id)
        case .file(let item):
            let slot: Int = id ?? add(item.name)
            set(slot, name: item.name, state: .ready(item))
            Task { [weak self] in
                await self?.draw(item, id: slot)
            }
        case .failed(let name, let error):
            let slot: Int = id ?? add(name)
            set(slot, name: name, state: .failed(error))
        }
    }

    private func add(_ name: String) -> Int {
        made += 1
        pieces.append(SharePiece(id: made, name: name, state: .loading))
        return made
    }

    private func drop(_ id: Int?) {
        guard let id else { return }
        pieces.removeAll { $0.id == id }
    }

    private func set(_ id: Int, name: String, state: SharePiece.State) {
        guard let index = pieces.firstIndex(where: { $0.id == id }) else { return }
        pieces[index].name = name
        pieces[index].state = state
    }

    private func draw(_ item: ShareItem, id: Int) async {
        let side: CGFloat = 80
        let request = QLThumbnailGenerator.Request(fileAt: item.url, size: CGSize(width: side, height: side), scale: 3, representationTypes: .thumbnail)
        guard let made = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request), let index = pieces.firstIndex(where: { $0.id == id }) else { return }
        pieces[index].picture = made.uiImage
    }

    private func check() async {
        guard let context, let url = ShareEndpoint.status(socket: context.server, id: ClientID.make()) else { return }
        let request: URLRequest = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        let answer: (Data, URLResponse)? = try? await URLSession.shared.data(for: request)
        let status: Int = (answer?.1 as? HTTPURLResponse)?.statusCode ?? 0
        reach = status > 0 && status < 500 ? .open : .closed
    }
}
