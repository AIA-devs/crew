import CrewKit
import Foundation
import ImageIO
import os
import QuickLookThumbnailing
import UIKit
import UniformTypeIdentifiers

enum ShareLoaded: Sendable {
    case file(ShareItem)
    case text(String)
    case link(String)
    case failed(name: String, error: String)
}

enum ShareLoader {
    static let unreadable: String = "Couldn’t read the file"
    static let noRoom: String = "Not enough free space on the iPhone"
    private static let livePhotos: Set<String> = ["com.apple.live-photo", "com.apple.live-photo-bundle"]

    enum Kind: Hashable {
        case file(UTType)
        case fileURL
        case link
        case text
        case unknown
    }

    static func kind(_ provider: NSItemProvider) -> Kind {
        let types: [UTType] = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        let local: Bool = types.contains { $0.conforms(to: .fileURL) }
        let named: Bool = !((provider.suggestedName ?? "") as NSString).pathExtension.isEmpty
        let text: Bool = !local && !named && types.contains { $0.conforms(to: .plainText) }
        let files: [UTType] = types.filter { (type: UTType) -> Bool in
            !type.conforms(to: .url) && !livePhotos.contains(type.identifier) && (type.conforms(to: .data) || type.conforms(to: .directory) || type.conforms(to: .package))
        }
        if !local, text || files.isEmpty, types.contains(where: { $0.conforms(to: .url) }) { return .link }
        if text { return .text }
        if files.first?.conforms(to: .image) == true, let jpeg = files.first(where: { $0.conforms(to: .jpeg) }) { return .file(jpeg) }
        if let first = files.first { return .file(first) }
        return local ? .fileURL : .unknown
    }

    static func load(_ provider: NSItemProvider, into folder: URL) async -> ShareLoaded {
        switch kind(provider) {
        case .file(let type):
            let taken: Taken = await represent(provider, type: type, folder: folder)
            if let file = taken.url {
                let loaded: ShareLoaded = await finish(file, provider: provider, type: type)
                if case .file = loaded { return loaded }
                if case .failed(_, let error) = loaded, error != unreadable { return loaded }
            }
            if taken.full { return .failed(name: title(provider), error: noRoom) }
            return await item(provider, type: provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) ? .fileURL : type, folder: folder)
        case .fileURL:
            return await item(provider, type: .fileURL, folder: folder)
        case .link:
            return await item(provider, type: .url, folder: folder)
        case .text:
            return await item(provider, type: .plainText, folder: folder)
        case .unknown:
            return .failed(name: title(provider), error: unreadable)
        }
    }

    private struct Taken: Sendable {
        var url: URL?
        var full: Bool
    }

    private static func title(_ provider: NSItemProvider) -> String {
        let name: String = provider.suggestedName ?? ""
        return name.isEmpty ? "File" : name
    }

    private static func represent(_ provider: NSItemProvider, type: UTType, folder: URL) async -> Taken {
        await withCheckedContinuation { (continuation: CheckedContinuation<Taken, Never>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { (url: URL?, error: Error?) in
                guard let url else {
                    continuation.resume(returning: Taken(url: nil, full: isFull(error)))
                    return
                }
                continuation.resume(returning: take(url, into: folder))
            }
        }
    }

    private static func item(_ provider: NSItemProvider, type: UTType, folder: URL) async -> ShareLoaded {
        let failed: ShareLoaded = .failed(name: title(provider), error: unreadable)
        guard provider.hasItemConformingToTypeIdentifier(type.identifier) else { return failed }
        let loaded: ShareLoaded? = await withCheckedContinuation { (continuation: CheckedContinuation<ShareLoaded?, Never>) in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { (value: NSSecureCoding?, _: Error?) in
                continuation.resume(returning: read(value, folder: folder, type: type))
            }
        }
        guard let loaded else { return failed }
        if case .file(let item) = loaded {
            return await finish(item.url, provider: provider, type: UTType(filenameExtension: item.url.pathExtension) ?? type)
        }
        return loaded
    }

    private static func read(_ value: NSSecureCoding?, folder: URL, type: UTType) -> ShareLoaded? {
        let packed: URL? = type.conforms(to: .fileURL) ? (value as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) } : nil
        if let url = value as? URL ?? packed {
            guard url.isFileURL else { return .link(url.absoluteString) }
            let scoped: Bool = url.startAccessingSecurityScopedResource()
            defer {
                if scoped { url.stopAccessingSecurityScopedResource() }
            }
            let taken: Taken = copy(url, into: folder)
            guard let file = taken.url else { return .failed(name: url.lastPathComponent, error: taken.full ? noRoom : unreadable) }
            return .file(ShareItem(url: file, name: "", mime: "", size: 0))
        }
        if let text = value as? String { return type.conforms(to: .url) ? .link(text) : .text(text) }
        if let text = value as? NSAttributedString { return .text(text.string) }
        if let data = value as? Data, type.conforms(to: .url) || type.conforms(to: .plainText) {
            let text: String = String(decoding: data, as: UTF8.self)
            return type.conforms(to: .url) ? .link(text) : .text(text)
        }
        let data: Data?
        let ext: String
        if let image = value as? UIImage {
            data = image.jpegData(compressionQuality: 0.9)
            ext = "jpg"
        } else if let raw = value as? Data {
            data = raw
            ext = CGImageSourceCreateWithData(raw as CFData, nil).flatMap { CGImageSourceGetType($0) as String? }.flatMap { UTType($0)?.preferredFilenameExtension } ?? ""
        } else {
            return nil
        }
        guard let data, let target = place(ext.isEmpty ? "file" : "Photo.\(ext)", in: folder), (try? data.write(to: target)) != nil else { return nil }
        return .file(ShareItem(url: target, name: "", mime: "", size: 0))
    }

    private static func place(_ name: String, in folder: URL) -> URL? {
        let slot: URL = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard (try? FileManager.default.createDirectory(at: slot, withIntermediateDirectories: true)) != nil else { return nil }
        return slot.appendingPathComponent(name.isEmpty ? "file" : name)
    }

    private static func take(_ source: URL, into folder: URL) -> Taken {
        guard !isFolder(source) else { return copy(source, into: folder) }
        guard let target = place(source.lastPathComponent, in: folder) else { return Taken(url: nil, full: false) }
        if (try? FileManager.default.moveItem(at: source, to: target)) != nil {
            return Taken(url: target, full: false)
        }
        return copy(source, into: folder)
    }

    private static func copy(_ source: URL, into folder: URL) -> Taken {
        let zipped: Bool = isFolder(source)
        let name: String = zipped ? source.lastPathComponent + ".zip" : source.lastPathComponent
        guard let target = place(name, in: folder) else { return Taken(url: nil, full: false) }
        var taken: Taken = Taken(url: nil, full: false)
        var failure: NSError? = nil
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: source, options: zipped ? [.forUploading] : [.withoutChanges], error: &failure) { (url: URL) in
            do {
                try FileManager.default.copyItem(at: url, to: target)
                taken.url = target
            } catch {
                taken.full = isFull(error)
            }
        }
        return taken
    }

    private static func isFolder(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
    }

    private static func isFull(_ error: Error?) -> Bool {
        var next: NSError? = error.map { $0 as NSError }
        while let current = next {
            if current.domain == NSCocoaErrorDomain && current.code == CocoaError.fileWriteOutOfSpace.rawValue { return true }
            if current.domain == NSPOSIXErrorDomain && current.code == Int(ENOSPC) { return true }
            next = current.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    private static func finish(_ file: URL, provider: NSItemProvider, type: UTType) async -> ShareLoaded {
        let name: String = fileName(file, suggested: provider.suggestedName, type: type)
        return await Task.detached(priority: .userInitiated) {
            await ready(file, name: name, type: type)
        }.value
    }

    private static func fileName(_ file: URL, suggested: String?, type: UTType) -> String {
        let own: String = file.pathExtension
        var base: String = suggested ?? ""
        let current: String = (base as NSString).pathExtension
        if !current.isEmpty, UTType(filenameExtension: current)?.isDeclared == true {
            base = (base as NSString).deletingPathExtension
        }
        return ShareText.fileName(suggested: base, file: file.lastPathComponent, ext: own.isEmpty ? type.preferredFilenameExtension : own)
    }

    private static func ready(_ file: URL, name: String, type: UTType) async -> ShareLoaded {
        let mime: String = AttachmentPreparer.mime(for: UTType(filenameExtension: (name as NSString).pathExtension) ?? type, name: name)
        let size: Int = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        var item: ShareItem = ShareItem(url: file, name: name, mime: mime, size: size)
        if AttachmentPreparer.isImage(mime) {
            if let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary), CGImageSourceGetCount(source) > 0 {
                item = await picture(source, item: item)
            } else if type == .image {
                return .failed(name: name, error: unreadable)
            }
        }
        if let problem = AttachmentLimits.problem(size: item.size, mime: item.mime, name: item.name) {
            try? FileManager.default.removeItem(at: item.url)
            return .failed(name: item.name, error: problem)
        }
        return .file(item)
    }

    private static func picture(_ source: CGImageSource, item: ShareItem) async -> ShareItem {
        var next: ShareItem = item
        if let shrunk = await shrink(source, item: item) {
            let target: URL = item.url.deletingLastPathComponent().appendingPathComponent("small-\((shrunk.name as NSString).lastPathComponent)")
            if (try? shrunk.data.write(to: target, options: .atomic)) != nil {
                try? FileManager.default.removeItem(at: item.url)
                next = ShareItem(url: target, name: shrunk.name, mime: shrunk.mime, size: shrunk.data.count)
            }
        }
        if let shown = CGImageSourceCreateWithURL(next.url as CFURL, nil), let size = AttachmentPreparer.pixels(shown) {
            next.width = size.width
            next.height = size.height
        }
        return next
    }

    private static func shrink(_ source: CGImageSource, item: ShareItem) async -> PreparedFile? {
        guard let plan = AttachmentPreparer.imagePlan(source, bytes: item.size, name: item.name, mime: item.mime) else { return nil }
        if fits(source) {
            return autoreleasepool {
                AttachmentPreparer.shrink(source, bytes: item.size, name: item.name, mime: item.mime)
            }
        }
        let side: CGFloat = CGFloat(max(plan.width, plan.height))
        let request = QLThumbnailGenerator.Request(fileAt: item.url, size: CGSize(width: side, height: side), scale: 1, representationTypes: .thumbnail)
        guard let drawn = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) else { return nil }
        return autoreleasepool {
            AttachmentPreparer.encoded(drawn.cgImage, plan: plan)
        }
    }

    private static func fits(_ source: CGImageSource) -> Bool {
        guard let size = AttachmentPreparer.pixels(source) else { return false }
        if (CGImageSourceGetType(source) as String?) == UTType.jpeg.identifier { return true }
        let free: Int = Int(os_proc_available_memory())
        return free <= 0 || size.width * size.height * 4 < free / 2
    }
}
