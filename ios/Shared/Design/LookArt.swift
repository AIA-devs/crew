import Foundation
import Observation
import SwiftUI
import UIKit
import CrewKit

@MainActor
@Observable
final class LookArt {
    static let shared = LookArt()

    private(set) var urls: [String: URL] = [:]
    private(set) var revision: Int = 0
    @ObservationIgnored private let memory = NSCache<NSString, UIImage>()
    @ObservationIgnored private var loading: Set<URL> = []
    @ObservationIgnored private var failed: [URL: Date] = [:]
    @ObservationIgnored private let folder: URL?

    init() {
        memory.countLimit = 300
        let caches: URL? = SharedGroup.container?.appendingPathComponent("Library/Caches", isDirectory: true) ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        folder = caches?.appendingPathComponent("crew-art", isDirectory: true)
    }

    func setURLs(_ next: [String: URL]) {
        guard next != urls else { return }
        urls = next
    }

    func url(for agentId: String) -> URL? {
        urls[agentId]
    }

    func image(for agentId: String) -> UIImage? {
        guard let url = urls[agentId] else { return nil }
        return image(url)
    }

    func image(_ url: URL) -> UIImage? {
        _ = revision
        let key = NSString(string: url.absoluteString)
        if let hit = memory.object(forKey: key) {
            return hit
        }
        if let file = file(for: url), let data = try? Data(contentsOf: file), let image = UIImage(data: data, scale: 3) {
            memory.setObject(image, forKey: key)
            return image
        }
        fetch(url)
        return nil
    }

    func prefetch(_ list: [URL]) {
        for url in list {
            _ = image(url)
        }
    }

    private func file(for url: URL) -> URL? {
        folder?.appendingPathComponent(ArtEndpoint.cacheName(url))
    }

    private func fetch(_ url: URL) {
        guard !loading.contains(url) else { return }
        if let at = failed[url], Date().timeIntervalSince(at) < 20 { return }
        loading.insert(url)
        let target: URL? = file(for: url)
        let folder: URL? = self.folder
        Task { [weak self] in
            let data: Data? = await LookArt.download(url)
            let image: UIImage? = data.flatMap { UIImage(data: $0, scale: 3) }
            if let data, image != nil, let target, let folder {
                await Task.detached(priority: .utility) {
                    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try? data.write(to: target, options: .atomic)
                }.value
            }
            guard let self else { return }
            self.loading.remove(url)
            guard let image else {
                self.failed[url] = Date()
                return
            }
            self.failed[url] = nil
            self.memory.setObject(image, forKey: NSString(string: url.absoluteString))
            self.revision += 1
        }
    }

    nonisolated static func download(_ url: URL) async -> Data? {
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        guard let (data, response) = try? await URLSession.shared.data(for: request) else { return nil }
        if let http = response as? HTTPURLResponse, http.statusCode != 200 {
            return nil
        }
        return data
    }
}
