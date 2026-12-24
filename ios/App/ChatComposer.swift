import SwiftUI
import UIKit
import PhotosUI
import UniformTypeIdentifiers
import CrewKit

struct ChatComposer: View {
    static let limitText: String = "At most 10 attachments per message"
    #if targetEnvironment(macCatalyst)
    static let pasteTitle: String = "Paste"
    static let nothingToPaste: String = "No file or image to paste"
    #else
    static let pasteTitle: String = "Paste Image"
    static let nothingToPaste: String = "No image to paste"
    #endif

    let agentId: String
    let agentName: String
    var active: Bool = true
    var searching: Bool = false
    var regain: Int = 0
    let onSent: () -> Void
    let onToast: (String) -> Void
    var onEscape: () -> Void = {}
    @Environment(CrewModel.self) private var model
    @State private var text: String = ""
    @State private var loaded: Bool = false
    @State private var voice: VoiceDraft = VoiceDraft()
    @State private var showPhotos: Bool = false
    @State private var showFiles: Bool = false
    @State private var picked: [PhotosPickerItem] = []
    @State private var waiting: Bool = false
    @State private var focusRequest: Int = 0
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    private var hasText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        let reply: ReplyRef? = model.replyTargets.reply(for: agentId)
        let drafts: [AttachmentDraft] = model.uploads.list(for: agentId)
        VStack(spacing: 6) {
            if let reply {
                ReplyBar(reply: reply, agentName: agentName) {
                    model.clearReply(agentId: agentId)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if !drafts.isEmpty {
                AttachmentTray(drafts: drafts, onRemove: { (id: String) in
                    model.uploads.remove(id)
                }, onRetry: { (id: String) in
                    model.uploads.retry(id)
                })
                .transition(.opacity)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if !voice.active {
                    plusButton
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
                field(reply: reply, canSend: hasText || !drafts.isEmpty)
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .background(alignment: .bottom) {
            ComposerFade()
        }
        .animation(.easeOut(duration: 0.18), value: reply?.id)
        .animation(.easeOut(duration: 0.2), value: drafts.count)
        .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hasText)
        .animation(.easeOut(duration: 0.2), value: voice.active)
        .voiceAlerts(voice)
        .photosPicker(isPresented: $showPhotos, selection: $picked, maxSelectionCount: max(1, model.uploads.room(for: agentId)), selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { (result: Result<[URL], Error>) in
            importFiles(result)
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            loadPhotos(items)
            picked = []
        }
        .onChange(of: model.uploads.readiness(for: agentId)) { _, value in
            if waiting {
                resolveWaiting(value)
            }
        }
        .onAppear {
            if !loaded {
                text = model.draft(for: agentId)
                loaded = true
            }
            if active, model.composeOnOpen == agentId {
                model.composeOnOpen = nil
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 350_000_000)
                    focusRequest += 1
                }
            }
        }
        .onDisappear {
            voice.cancel()
        }
        .onChange(of: inCall) { _, calling in
            if calling { voice.cancel() }
        }
        .onChange(of: active) { _, shown in
            if !shown { voice.cancel() }
        }
        .onChange(of: text) { _, newValue in
            model.setDraft(newValue, for: agentId)
        }
        .onChange(of: model.serverURL) { _, _ in
            text = model.draft(for: agentId)
        }
        .onChange(of: model.replyTargets.request(for: agentId)) { _, newValue in
            if newValue != nil {
                focusRequest += 1
            }
        }
        #if targetEnvironment(macCatalyst)
        .onChange(of: router?.request) { _, request in
            guard active, let action = request?.action else { return }
            switch action {
            case .attach:
                openPicker { showFiles = true }
            case .record:
                recordShortcut()
            default:
                break
            }
        }
        #endif
    }

    #if targetEnvironment(macCatalyst)
    private func recordShortcut() {
        if voice.recording {
            sendVoice(reply: model.replyTargets.reply(for: agentId))
            return
        }
        guard !voice.starting, !inCall else { return }
        voice.begin(blocked: { [model] in model.calls.session != nil })
    }
    #endif

    private var plusButton: some View {
        Menu {
            Button {
                openPicker { showPhotos = true }
            } label: {
                Label("Photo Library", systemImage: "photo.on.rectangle")
            }
            Button {
                openPicker { showFiles = true }
            } label: {
                Label("Files", systemImage: "folder")
            }
            Button {
                pasteAttachments()
            } label: {
                Label(ChatComposer.pasteTitle, systemImage: "doc.on.clipboard")
            }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 21, weight: .medium))
                .foregroundStyle(Palette.text)
                .frame(width: Metrics.composerHeight, height: Metrics.composerHeight)
                .glassSurface(Circle(), interactive: true)
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Attach")
    }

    private func field(reply: ReplyRef?, canSend: Bool) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            if voice.active {
                VoiceRecordingRow(draft: voice, onCancel: {
                    voice.cancel()
                }, onSend: {
                    sendVoice(reply: reply)
                })
                .padding(.horizontal, 7)
                .frame(minHeight: Metrics.composerHeight)
                .transition(.opacity)
            } else {
                messageField(reply: reply)
                    .padding(.leading, 17)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                trailing(canSend: canSend)
                    .padding(.trailing, 6)
                    .padding(.bottom, 6)
            }
        }
        .frame(minHeight: Metrics.composerHeight)
        .glassSurface(RoundedRectangle(cornerRadius: Metrics.composerHeight / 2, style: .continuous))
    }

    private func messageField(reply: ReplyRef?) -> some View {
        ComposerField(text: $text, focusToken: focusToken, regain: regain, autofocus: autofocus, takesEscape: reply != nil || searching, onReturn: {
            if hasText || !model.uploads.list(for: agentId).isEmpty {
                send()
            }
        }, onEscape: {
            if model.replyTargets.reply(for: agentId) != nil {
                model.clearReply(agentId: agentId)
                return true
            }
            guard searching else { return false }
            onEscape()
            return true
        }, onPasteAttachments: {
            pasteAttachments()
        })
        .overlay(alignment: .topLeading) {
            if text.isEmpty {
                Text("Message")
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text3)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    private var focusToken: Int? {
        #if targetEnvironment(macCatalyst)
        model.replyTargets.request(for: agentId)
        #else
        focusRequest
        #endif
    }

    private var autofocus: Bool {
        #if targetEnvironment(macCatalyst)
        active
        #else
        false
        #endif
    }

    @ViewBuilder
    private func trailing(canSend: Bool) -> some View {
        if canSend {
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(Palette.onAccent)
                    .symbolEffect(.pulse, options: .repeating, isActive: waiting)
                    .frame(width: 34, height: 34)
                    .background(Palette.accent, in: Circle())
            }
            .buttonStyle(PressScale(scale: 0.9))
            .transition(.scale(scale: 0.6).combined(with: .opacity))
            .accessibilityLabel(waiting ? "Sending when the attachments are uploaded" : "Send")
        } else {
            Button {
                voice.begin(blocked: { [model] in model.calls.session != nil })
            } label: {
                Image(systemName: "mic")
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(Palette.text2)
                    .frame(width: 34, height: 34)
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.9))
            .disabled(inCall || voice.starting)
            .opacity(inCall ? 0.45 : 1)
            .transition(.scale(scale: 0.6).combined(with: .opacity))
            .accessibilityLabel("Record a voice message")
        }
    }

    private func openPicker(_ open: () -> Void) {
        if model.uploads.room(for: agentId) <= 0 {
            onToast(ChatComposer.limitText)
            return
        }
        open()
    }

    private func send() {
        switch model.uploads.readiness(for: agentId) {
        case .uploading:
            waiting = true
            return
        case .failed:
            waiting = false
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            onToast("Some attachments didn’t upload. Retry or remove them.")
            return
        case .empty, .ready:
            break
        }
        let files: [Attachment] = model.uploads.take(agentId: agentId)
        waiting = false
        guard hasText || !files.isEmpty else { return }
        model.send(text: text, to: agentId, attachments: files)
        text = ""
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onSent()
    }

    private func resolveWaiting(_ value: AttachmentReadiness) {
        switch value {
        case .uploading:
            return
        case .failed:
            waiting = false
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            onToast("Some attachments didn’t upload. Retry or remove them.")
        case .ready, .empty:
            send()
        }
    }

    private func sendVoice(reply: ReplyRef?) {
        guard let data = voice.finish() else { return }
        let files: [Attachment] = model.uploads.take(agentId: agentId)
        model.sendVoice(agentId: agentId, data: data, mime: VoiceRecorder.mime, replyTo: reply?.id, attachments: files)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onSent()
    }

    private func loadPhotos(_ items: [PhotosPickerItem]) {
        let uploads: AttachmentUploads = model.uploads
        let stamp: String = ComposerNames.stamp(Date())
        for (offset, item) in items.enumerated() {
            let type: UTType? = item.supportedContentTypes.first
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) && !item.supportedContentTypes.contains(where: { $0.conforms(to: .image) }) {
                let movieType: UTType? = item.supportedContentTypes.first { $0.conforms(to: .movie) }
                let ext: String = movieType?.preferredFilenameExtension ?? "mov"
                let name: String = ComposerNames.video(stamp: stamp, index: offset + 1, count: items.count, ext: ext)
                let mime: String = AttachmentPreparer.mime(for: movieType, name: name)
                guard let id = uploads.begin(agentId: agentId, name: name, mime: mime) else {
                    onToast(ChatComposer.limitText)
                    return
                }
                let task: Task<Void, Never> = Task { @MainActor in
                    let movie: PickedMovie? = try? await item.loadTransferable(type: PickedMovie.self)
                    guard let movie else {
                        if uploads.isActive(id) {
                            uploads.prepareFailed(id, error: "Couldn’t read the video")
                        }
                        return
                    }
                    let loadedExt: String = movie.url.pathExtension
                    let finalName: String = loadedExt.isEmpty ? name : ComposerNames.video(stamp: stamp, index: offset + 1, count: items.count, ext: loadedExt)
                    let finalMime: String = AttachmentPreparer.mime(for: UTType(filenameExtension: loadedExt) ?? movieType, name: finalName)
                    await VideoIntake.prepare(id: id, staged: movie.url, name: finalName, mime: finalMime, uploads: uploads)
                }
                uploads.preparing(id, task: task)
                continue
            }
            let mime: String = AttachmentPreparer.mime(for: type, name: "")
            let ext: String = type?.preferredFilenameExtension ?? "jpg"
            let name: String = ComposerNames.photo(stamp: stamp, index: offset + 1, count: items.count, ext: ext)
            guard let id = uploads.begin(agentId: agentId, name: name, mime: mime) else {
                onToast(ChatComposer.limitText)
                return
            }
            Task { @MainActor in
                let data: Data? = try? await item.loadTransferable(type: Data.self)
                guard let data else {
                    uploads.prepareFailed(id, error: "Couldn’t read the photo")
                    return
                }
                await ComposerNames.finish(id: id, data: data, name: name, mime: mime, uploads: uploads)
            }
        }
    }

    private func importFiles(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result else {
            onToast("Couldn’t open the file")
            return
        }
        let uploads: AttachmentUploads = model.uploads
        for url in urls {
            let scoped: Bool = url.startAccessingSecurityScopedResource()
            let values: URLResourceValues? = try? url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
            let name: String = url.lastPathComponent
            let mime: String = AttachmentPreparer.mime(for: values?.contentType, name: name)
            let size: Int = values?.fileSize ?? 0
            guard let id = uploads.begin(agentId: agentId, name: name, mime: mime) else {
                if scoped { url.stopAccessingSecurityScopedResource() }
                onToast(ChatComposer.limitText)
                return
            }
            if size > AttachmentLimits.maxBytes(mime: mime, name: name) && VideoIntake.checksSizeFirst(mime: mime, name: name) {
                if scoped { url.stopAccessingSecurityScopedResource() }
                uploads.prepareFailed(id, error: AttachmentLimits.tooLargeText(mime: mime, name: name))
                continue
            }
            if AttachmentLimits.uploadsFromDisk(mime: mime, name: name, size: size) {
                let video: Bool = VideoFiles.isVideo(mime: mime, name: name)
                if video && !VideoIntake.hasRoom(for: size) {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                    uploads.prepareFailed(id, error: VideoIntake.noRoom)
                    continue
                }
                let task: Task<Void, Never> = Task { @MainActor in
                    let staged: URL? = await Task.detached(priority: .userInitiated) { () -> URL? in
                        defer {
                            if scoped { url.stopAccessingSecurityScopedResource() }
                        }
                        return AttachmentStaging.copy(url, name: name)
                    }.value
                    guard let staged else {
                        if uploads.isActive(id) {
                            uploads.prepareFailed(id, error: "Couldn’t read the file")
                        }
                        return
                    }
                    if video {
                        await VideoIntake.prepare(id: id, staged: staged, name: name, mime: mime, uploads: uploads)
                    } else {
                        uploads.prepared(id, file: staged, name: name, mime: mime)
                    }
                }
                uploads.preparing(id, task: task)
                continue
            }
            Task { @MainActor in
                let prepared: PreparedFile? = await Task.detached(priority: .userInitiated) { () -> PreparedFile? in
                    defer {
                        if scoped { url.stopAccessingSecurityScopedResource() }
                    }
                    guard let data = try? Data(contentsOf: url) else { return nil }
                    return AttachmentPreparer.prepare(data: data, name: name, mime: mime)
                }.value
                guard let prepared else {
                    uploads.prepareFailed(id, error: "Couldn’t read the file")
                    return
                }
                if let preview = prepared.preview {
                    uploads.setPreview(id, preview)
                }
                uploads.prepared(id, data: prepared.data, name: prepared.name, mime: prepared.mime)
            }
        }
    }

    private func pasteAttachments() {
        if model.uploads.room(for: agentId) <= 0 {
            onToast(ChatComposer.limitText)
            return
        }
        #if targetEnvironment(macCatalyst)
        if MacDropLoader.pasteFiles(agentId: agentId, uploads: model.uploads, onToast: onToast) {
            return
        }
        #endif
        let found: [PreparedFile] = ComposerNames.pasted(UIPasteboard.general)
        guard !found.isEmpty else {
            onToast(ChatComposer.nothingToPaste)
            return
        }
        let uploads: AttachmentUploads = model.uploads
        for file in found {
            guard let id = uploads.begin(agentId: agentId, name: file.name, mime: file.mime) else {
                onToast(ChatComposer.limitText)
                return
            }
            Task { @MainActor in
                await ComposerNames.finish(id: id, data: file.data, name: file.name, mime: file.mime, uploads: uploads)
            }
        }
    }
}

enum ComposerNames {
    static func stamp(_ date: Date) -> String {
        let parts: DateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let year: Int = parts.year ?? 0
        let month: Int = parts.month ?? 0
        let day: Int = parts.day ?? 0
        let hour: Int = parts.hour ?? 0
        let minute: Int = parts.minute ?? 0
        let second: Int = parts.second ?? 0
        return String(format: "%04d-%02d-%02d at %02d.%02d.%02d", year, month, day, hour, minute, second)
    }

    static func photo(stamp: String, index: Int, count: Int, ext: String) -> String {
        let suffix: String = count > 1 ? " (\(index))" : ""
        return "Photo \(stamp)\(suffix).\(ext.lowercased())"
    }

    static func video(stamp: String, index: Int, count: Int, ext: String) -> String {
        let suffix: String = count > 1 ? " (\(index))" : ""
        return "Video \(stamp)\(suffix).\(ext.lowercased())"
    }

    static func pasted(_ board: UIPasteboard) -> [PreparedFile] {
        let gifs: [Data] = board.data(forPasteboardType: UTType.gif.identifier, inItemSet: nil) ?? []
        if !gifs.isEmpty && gifs.count == board.numberOfItems {
            return gifs.enumerated().map { (offset: Int, data: Data) -> PreparedFile in
                PreparedFile(data: data, name: gifs.count > 1 ? "Pasted image \(offset + 1).gif" : "Pasted image.gif", mime: "image/gif", preview: nil)
            }
        }
        if let png = board.data(forPasteboardType: UTType.png.identifier) {
            return [PreparedFile(data: png, name: "Pasted image.png", mime: "image/png", preview: nil)]
        }
        if let jpeg = board.data(forPasteboardType: UTType.jpeg.identifier) {
            return [PreparedFile(data: jpeg, name: "Pasted image.jpg", mime: "image/jpeg", preview: nil)]
        }
        let images: [UIImage] = board.images ?? []
        var files: [PreparedFile] = []
        for (offset, image) in images.enumerated() {
            guard let data = image.pngData() else { continue }
            let name: String = images.count > 1 ? "Pasted image \(offset + 1).png" : "Pasted image.png"
            files.append(PreparedFile(data: data, name: name, mime: "image/png", preview: nil))
        }
        return files
    }

    @MainActor
    static func finish(id: String, data: Data, name: String, mime: String, uploads: AttachmentUploads) async {
        let prepared: PreparedFile = await Task.detached(priority: .userInitiated) {
            AttachmentPreparer.prepare(data: data, name: name, mime: mime)
        }.value
        if let preview = prepared.preview {
            uploads.setPreview(id, preview)
        }
        uploads.prepared(id, data: prepared.data, name: prepared.name, mime: prepared.mime)
    }
}

struct ComposerFade: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: Palette.canvas.opacity(0), location: 0),
                .init(color: Palette.canvas.opacity(0.88), location: 0.45),
                .init(color: Palette.canvas, location: 1),
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        .padding(.top, -26)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
}

struct ReplyBar: View {
    let reply: ReplyRef
    let agentName: String
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrowshape.turn.up.left.fill")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.accentText)
            VStack(alignment: .leading, spacing: 0) {
                Text(reply.composerTitle(agentName: agentName))
                    .font(.crew(.footnoteEmphasized))
                    .foregroundStyle(Palette.accentText)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(reply.text)
                        .font(.crew(.footnote))
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text2)
            }
            .padding(.leading, 10)
            .overlay(alignment: .leading) {
                Capsule()
                    .fill(Palette.accentText)
                    .frame(width: 3)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Palette.text2)
                    .frame(width: 30, height: 30)
                    .background(Palette.muted, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.9))
            .accessibilityLabel("Cancel reply")
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 7)
        .glassSurface(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}
