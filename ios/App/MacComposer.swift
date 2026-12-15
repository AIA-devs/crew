#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import CrewKit

struct MacFileDrop: ViewModifier {
    let agentId: String
    var enabled: Bool = true
    let onToast: (String) -> Void
    @Environment(CrewModel.self) private var model
    @State private var targeted: Bool = false

    func body(content: Content) -> some View {
        content
            .onDrop(of: [UTType.item], delegate: MacDropTarget(targeted: $targeted, enabled: enabled, accept: { (providers: [NSItemProvider]) -> Bool in
                accept(providers)
            }))
            .overlay {
                if targeted {
                    MacDropHint()
                        .macTrailPadding()
                        .transition(.opacity)
                        .allowsHitTesting(false)
                }
            }
            .animation(.easeOut(duration: 0.15), value: targeted)
    }

    private func accept(_ providers: [NSItemProvider]) -> Bool {
        let files: [(NSItemProvider, MacDropKind)] = providers.compactMap { (provider: NSItemProvider) -> (NSItemProvider, MacDropKind)? in
            MacDropKind.of(provider).map { (provider, $0) }
        }
        guard !files.isEmpty else { return false }
        MacDropLoader.attach(files, agentId: agentId, uploads: model.uploads, onToast: onToast)
        return true
    }
}

struct MacDropTarget: DropDelegate {
    @Binding var targeted: Bool
    var enabled: Bool = true
    let accept: ([NSItemProvider]) -> Bool

    func validateDrop(info: DropInfo) -> Bool {
        enabled && info.itemProviders(for: [UTType.item]).contains { (provider: NSItemProvider) -> Bool in
            MacDropKind.of(provider) != nil
        }
    }

    func dropEntered(info: DropInfo) {
        targeted = true
    }

    func dropExited(info: DropInfo) {
        targeted = false
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .copy)
    }

    func performDrop(info: DropInfo) -> Bool {
        targeted = false
        return accept(info.itemProviders(for: [UTType.item]))
    }
}

enum MacDropKind {
    case representation(UTType)
    case fileURL

    var type: UTType? {
        if case .representation(let type) = self { return type }
        return nil
    }

    static let movieTypes: [String] = [UTType.movie, UTType.video, UTType.mpeg4Movie, UTType.quickTimeMovie].map(\.identifier) + ["com.apple.m4v-video"]

    static func of(_ provider: NSItemProvider) -> MacDropKind? {
        let types: [UTType] = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.filter { (type: UTType) -> Bool in
            !type.conforms(to: .url)
        }
        let isFile: Bool = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        let movie: UTType? = types.first { (type: UTType) -> Bool in
            type.conforms(to: .movie)
        }
        if isFile {
            if let type = movie ?? types.first(where: { $0.conforms(to: .data) }) {
                return .representation(type)
            }
            return .fileURL
        }
        let media: UTType? = movie ?? types.first { (type: UTType) -> Bool in
            type.conforms(to: .image) || type.conforms(to: .audiovisualContent) || type.conforms(to: .pdf)
        }
        return media.map { .representation($0) }
    }

    static func provisionalName(_ provider: NSItemProvider, kind: MacDropKind) -> String {
        let base: String = provider.suggestedName ?? (kind.type?.conforms(to: .movie) == true ? "Video" : "File")
        guard (base as NSString).pathExtension.isEmpty, let ext = fileExtension(kind.type) else { return base }
        return "\(base).\(ext)"
    }

    static func fileExtension(_ type: UTType?) -> String? {
        guard let type else { return nil }
        if let ext = type.preferredFilenameExtension {
            return ext
        }
        return type.conforms(to: .movie) ? "mov" : nil
    }
}

enum MacDropLoader {
    static let readFailed: String = "Couldn’t read the file"

    @MainActor
    static func attach(_ files: [(NSItemProvider, MacDropKind)], agentId: String, uploads: AttachmentUploads, onToast: (String) -> Void) {
        for (provider, kind) in files {
            let name: String = MacDropKind.provisionalName(provider, kind: kind)
            let mime: String = AttachmentPreparer.mime(for: kind.type, name: name)
            guard let id = uploads.begin(agentId: agentId, name: name, mime: mime) else {
                onToast(ChatComposer.limitText)
                break
            }
            load(provider, kind: kind, id: id, uploads: uploads)
        }
    }

    @MainActor
    static func pasteFiles(agentId: String, uploads: AttachmentUploads, onToast: (String) -> Void) -> Bool {
        guard ComposerTextView.pastesFiles else { return false }
        let files: [(NSItemProvider, MacDropKind)] = UIPasteboard.general.itemProviders.compactMap { (provider: NSItemProvider) -> (NSItemProvider, MacDropKind)? in
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                return (provider, .fileURL)
            }
            guard let kind = MacDropKind.of(provider), kind.type?.conforms(to: .movie) == true else { return nil }
            return (provider, kind)
        }
        guard !files.isEmpty else { return false }
        attach(files, agentId: agentId, uploads: uploads, onToast: onToast)
        return true
    }

    @MainActor
    static func load(_ provider: NSItemProvider, kind: MacDropKind, id: String, uploads: AttachmentUploads) {
        switch kind {
        case .representation(let type):
            let fallback: String = MacDropKind.provisionalName(provider, kind: kind)
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { (url: URL?, _: Error?) in
                let name: String = url.map { MacDropLoader.name($0, type: type) } ?? fallback
                let staged: URL? = url.flatMap { AttachmentStaging.take($0, name: name) }
                Task { @MainActor in
                    finish(staged: staged, name: name, type: type, id: id, uploads: uploads)
                }
            }
        case .fileURL:
            _ = provider.loadObject(ofClass: URL.self) { (url: URL?, _: Error?) in
                guard let url, url.isFileURL else {
                    Task { @MainActor in
                        uploads.prepareFailed(id, error: readFailed)
                    }
                    return
                }
                let scoped: Bool = url.startAccessingSecurityScopedResource()
                defer {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                }
                let values: URLResourceValues? = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey])
                if values?.isDirectory == true {
                    Task { @MainActor in
                        uploads.prepareFailed(id, error: "Folders can’t be attached")
                    }
                    return
                }
                let name: String = MacDropLoader.name(url)
                let staged: URL? = AttachmentStaging.copy(url, name: name)
                let type: UTType? = values?.contentType
                Task { @MainActor in
                    finish(staged: staged, name: name, type: type, id: id, uploads: uploads)
                }
            }
        }
    }

    static func name(_ url: URL) -> String {
        let name: String = url.lastPathComponent
        return name.isEmpty ? "File" : name
    }

    static func name(_ url: URL, type: UTType) -> String {
        let name: String = self.name(url)
        guard (name as NSString).pathExtension.isEmpty, let ext = MacDropKind.fileExtension(type) else { return name }
        return "\(name).\(ext)"
    }

    @MainActor
    static func finish(staged: URL?, name: String, type: UTType?, id: String, uploads: AttachmentUploads) {
        guard let staged else {
            uploads.prepareFailed(id, error: readFailed)
            return
        }
        let mime: String = AttachmentPreparer.mime(for: type, name: name)
        let size: Int = AttachmentUploads.fileSize(staged)
        if size > AttachmentLimits.maxBytes(mime: mime, name: name) {
            AttachmentStaging.remove(staged)
            uploads.prepareFailed(id, error: AttachmentLimits.tooLargeText(mime: mime, name: name))
            return
        }
        if VideoFiles.isVideo(mime: mime, name: name) {
            VideoIntake.attach(id: id, staged: staged, name: name, mime: mime, uploads: uploads)
            return
        }
        if AttachmentLimits.uploadsFromDisk(mime: mime, name: name, size: size) {
            uploads.prepared(id, file: staged, name: name, mime: mime)
            return
        }
        Task { @MainActor in
            let prepared: PreparedFile? = await Task.detached(priority: .userInitiated) { () -> PreparedFile? in
                defer {
                    AttachmentStaging.remove(staged)
                }
                guard let data = try? Data(contentsOf: staged) else { return nil }
                return AttachmentPreparer.prepare(data: data, name: name, mime: mime)
            }.value
            guard let prepared else {
                uploads.prepareFailed(id, error: readFailed)
                return
            }
            if let preview = prepared.preview {
                uploads.setPreview(id, preview)
            }
            uploads.prepared(id, data: prepared.data, name: prepared.name, mime: prepared.mime)
        }
    }
}

struct MacDropHint: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
            .fill(Palette.accentSoft.opacity(0.55))
            .overlay {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .strokeBorder(Palette.accent, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
            }
            .overlay {
                Label("Drop to attach", systemImage: "paperclip")
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.accentText)
            }
            .padding(12)
            .accessibilityHidden(true)
    }
}
#endif
