import SwiftUI
import UIKit
import AVFoundation
import UniformTypeIdentifiers
import CrewKit

private struct ServerFileBaseKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

extension EnvironmentValues {
    var serverFileBase: String? {
        get { self[ServerFileBaseKey.self] }
        set { self[ServerFileBaseKey.self] = newValue }
    }
}

struct ServerFileSheetItem: Identifiable {
    let id: UUID = UUID()
    let target: ServerFileTarget
}

struct ServerFileLinks: ViewModifier {
    @Environment(CrewModel.self) private var model
    @State private var opened: ServerFileSheetItem? = nil

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
                guard let target = ServerFileLink.parse(url) else { return .systemAction }
                opened = ServerFileSheetItem(target: target)
                return .handled
            })
            .sheet(item: $opened) { (item: ServerFileSheetItem) in
                ServerFileView(target: item.target)
                    .environment(model)
            }
    }
}

extension View {
    func serverFileLinks() -> some View {
        modifier(ServerFileLinks())
    }
}

struct ServerFileView: View {
    let target: ServerFileTarget
    @Environment(\.dismiss) private var dismiss
    @State private var path: [ServerFileTarget] = []

    var body: some View {
        NavigationStack(path: $path) {
            ServerFilePage(target: target, onDone: { dismiss() })
                .navigationDestination(for: ServerFileTarget.self) { (next: ServerFileTarget) in
                    ServerFilePage(target: next, onDone: { dismiss() })
                }
        }
        .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
            guard let next = ServerFileLink.parse(url) else { return .systemAction }
            path.append(next)
            return .handled
        })
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .modifier(SheetTheme())
    }
}

enum ServerFileContent: Sendable {
    case other
    case markdown([MarkdownBlock])
    case text(lines: [String], columns: Int)

    static func make(_ file: ServerFile) -> ServerFileContent {
        switch file.kind {
        case .markdown:
            return .markdown(MarkdownParser.blocks(file.text ?? ""))
        case .text:
            let lines: [String] = ServerFileText.lines(file.text ?? "")
            let columns: Int = lines.reduce(0) { (widest: Int, line: String) -> Int in
                max(widest, line.count)
            }
            return .text(lines: lines, columns: columns)
        default:
            return .other
        }
    }
}

enum ServerFilePhase {
    case loading
    case loaded(ServerFile, ServerFileContent)
    case refused(ServerFileRefusal)
    case failed(String)
}

struct ServerFilePage: View {
    let target: ServerFileTarget
    let onDone: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var phase: ServerFilePhase = .loading
    @State private var attempt: Int = 0
    @State private var loadedAttempt: Int? = nil
    @State private var downloading: Bool = false
    @State private var progress: Double = 0
    @State private var downloadTask: Task<Void, Never>? = nil
    @State private var shareURL: URL? = nil
    @State private var downloadFailed: Bool = false

    private var file: ServerFile? {
        if case .loaded(let file, _) = phase { return file }
        return nil
    }

    private var name: String {
        if let file { return file.name }
        return target.path.split(separator: "/").last.map(String.init) ?? target.path
    }

    private var display: String {
        if let file { return file.display }
        if case .refused(let refusal) = phase, let shown = refusal.display ?? refusal.path { return shown }
        return target.path
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.canvas.ignoresSafeArea())
            .navigationTitle(name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                toolbarContent
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if downloading {
                    downloadBar
                }
            }
            .background(SharePresenter(url: $shareURL))
            .alert("Download failed", isPresented: $downloadFailed) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Crew couldn’t download the file. Try again.")
            }
            .task(id: attempt) {
                guard loadedAttempt != attempt else { return }
                await load()
            }
            .onDisappear {
                downloadTask?.cancel()
            }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            ProgressView()
                .tint(Palette.text3)
        case .failed(let message):
            failure(message)
        case .refused(let refusal):
            ServerFileRefusalView(refusal: refusal, path: display)
        case .loaded(let file, let prepared):
            loaded(file, prepared)
        }
    }

    @ViewBuilder
    private func loaded(_ file: ServerFile, _ prepared: ServerFileContent) -> some View {
        switch prepared {
        case .markdown(let blocks):
            VStack(spacing: 0) {
                if file.truncated {
                    ServerFileNote(text: ServerFileText.truncatedNote(size: file.size))
                }
                ServerMarkdownBody(blocks: blocks, base: file.folder)
            }
        case .text(let lines, let columns):
            VStack(spacing: 0) {
                if file.truncated {
                    ServerFileNote(text: ServerFileText.truncatedNote(size: file.size))
                }
                ServerTextBody(lines: lines, columns: columns, line: target.line)
            }
        case .other:
            switch file.kind {
            case .image:
                ServerImageBody(url: rawURL(file), name: file.name)
            case .audio:
                ServerAudioBody(file: file, url: rawURL(file), downloading: downloading) {
                    startDownload()
                }
            default:
                ServerFileCard(file: file, downloading: downloading) {
                    startDownload()
                }
            }
        }
    }

    private func failure(_ message: String) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 30, weight: .regular))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            Text(verbatim: message)
                .font(.crew(.body))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                attempt += 1
            } label: {
                Text("Try Again")
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.accentText)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(Palette.accentSoft, in: Capsule())
            }
            .buttonStyle(PressScale())
        }
        .padding(Spacing.xxl)
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 1) {
                Text(verbatim: name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(verbatim: display)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .accessibilityElement(children: .combine)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button {
                    UIPasteboard.general.string = file?.display ?? target.path
                } label: {
                    Label("Copy Path", systemImage: "doc.on.doc")
                }
                Button {
                    startDownload()
                } label: {
                    Label("Download", systemImage: "arrow.down.circle")
                }
                .disabled(file == nil || downloading)
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("More")
        }
        ToolbarItem(placement: .confirmationAction) {
            Button("Done") {
                onDone()
            }
        }
    }

    private var downloadLabel: String {
        guard progress > 0 else { return "Downloading…" }
        return "Downloading… \(Int((min(progress, 1) * 100).rounded()))%"
    }

    private var downloadBar: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: downloadLabel)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
                    .monospacedDigit()
                ProgressView(value: min(max(progress, 0), 1))
                    .tint(Palette.accent)
            }
            Button {
                downloadTask?.cancel()
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(Palette.text3)
                    .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                    .contentShape(Rectangle())
            }
            .buttonStyle(DimOnPress())
            .accessibilityLabel("Cancel Download")
        }
        .padding(.leading, Spacing.gutter)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .background(Palette.surface)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 0.5)
        }
    }

    private func rawURL(_ file: ServerFile) -> URL? {
        guard let socket = model.serverURL else { return nil }
        return ServerFileEndpoint.raw(socket: socket, path: file.path)
    }

    private func load() async {
        guard let socket = model.serverURL, let url = ServerFileEndpoint.view(socket: socket, path: target.path) else {
            phase = .failed("No server yet. Set its address in Settings.")
            return
        }
        phase = .loading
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
            phase = .failed(status == 404 ? "This Crew server can’t open files yet." : "The server’s answer wasn’t understood. Try again.")
            return
        }
        switch answer {
        case .refused(let refusal):
            phase = .refused(refusal)
            loadedAttempt = attempt
        case .file(let opened):
            let prepared: ServerFileContent = await Task.detached(priority: .userInitiated) {
                ServerFileContent.make(opened)
            }.value
            if !Task.isCancelled {
                phase = .loaded(opened, prepared)
                loadedAttempt = attempt
            }
        }
    }

    private func startDownload() {
        guard !downloading, let file, let socket = model.serverURL, let remote = ServerFileEndpoint.raw(socket: socket, path: file.path, download: true) else { return }
        downloading = true
        progress = 0
        let name: String = file.name
        downloadTask = Task { @MainActor in
            let local: URL? = await ServerFileDownload.fetch(remote, name: name) { (value: Double) in
                progress = value
            }
            let cancelled: Bool = Task.isCancelled
            downloading = false
            downloadTask = nil
            if let local, !cancelled {
                shareURL = local
            } else if !cancelled {
                downloadFailed = true
            }
        }
    }
}

struct ServerFileNote: View {
    let text: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "scissors")
                .font(.system(size: 12, weight: .semibold))
                .accessibilityHidden(true)
            Text(verbatim: text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.crew(.footnote))
        .foregroundStyle(Palette.wait)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 8)
        .background(Palette.waitSoft)
    }
}

struct ServerMarkdownBody: View {
    let blocks: [MarkdownBlock]
    let base: String

    var body: some View {
        ScrollView {
            if blocks.isEmpty {
                Text("This file is empty.")
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text3)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Spacing.xxl)
            } else {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(0..<blocks.count, id: \.self) { (index: Int) in
                        MarkdownBlockView(block: blocks[index])
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .padding(.horizontal, Spacing.gutter)
                .padding(.top, 14)
                .padding(.bottom, Spacing.xxl)
                .environment(\.serverFileBase, base)
            }
        }
    }
}

struct ServerTextBody: View {
    let lines: [String]
    let columns: Int
    let line: Int?

    var body: some View {
        let font: UIFont = UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
        let charWidth: CGFloat = ("0" as NSString).size(withAttributes: [.font: font]).width
        let gutter: CGFloat = ceil(CGFloat(String(lines.count).count) * charWidth) + 2
        let textWidth: CGFloat = ceil(CGFloat(columns) * charWidth)
        GeometryReader { (geometry: GeometryProxy) in
            let rowWidth: CGFloat = max(geometry.size.width, gutter + textWidth + 14 + Spacing.gutter * 2 + 8)
            ScrollViewReader { (proxy: ScrollViewProxy) in
                ScrollView([.vertical, .horizontal]) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(0..<lines.count, id: \.self) { (index: Int) in
                            row(index, gutter: gutter, width: rowWidth)
                                .id(index + 1)
                        }
                    }
                    .padding(.vertical, 10)
                }
                .task {
                    guard let line, line >= 1, line <= lines.count else { return }
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    proxy.scrollTo(line, anchor: UnitPoint(x: 0, y: 0.5))
                }
            }
        }
    }

    private func row(_ index: Int, gutter: CGFloat, width: CGFloat) -> some View {
        let number: Int = index + 1
        let marked: Bool = number == line
        let text: String = lines[index]
        return HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text(verbatim: String(number))
                .foregroundStyle(marked ? Palette.accentText : Palette.text3)
                .frame(width: gutter, alignment: .trailing)
                .accessibilityHidden(true)
            Text(verbatim: text.isEmpty ? " " : text)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: true, vertical: false)
        }
        .font(.crew(.mono))
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 1)
        .frame(minWidth: width, alignment: .leading)
        .background(marked ? Palette.accentSoft : Color.clear)
    }
}

struct ServerImageBody: View {
    let url: URL?
    let name: String
    @State private var image: UIImage? = nil
    @State private var failed: Bool = false

    var body: some View {
        ZStack {
            if let image {
                ZoomableImage(image: image)
                    .accessibilityLabel(Text(verbatim: name))
            } else if failed {
                VStack(spacing: 8) {
                    Image(systemName: "photo")
                        .font(.system(size: 28, weight: .regular))
                        .accessibilityHidden(true)
                    Text("Couldn’t load the image")
                        .font(.crew(.footnote))
                }
                .foregroundStyle(Palette.text3)
            } else {
                ProgressView()
                    .tint(Palette.text3)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: url) {
            await load()
        }
    }

    private func load() async {
        guard let url else {
            failed = true
            return
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch {
            if !Task.isCancelled {
                failed = true
            }
            return
        }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            failed = true
            return
        }
        let data: Data = result.0
        let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
            RemoteImageCache.decode(data, maxPixel: 2400)
        }.value
        image = decoded
        failed = decoded == nil
    }
}

@MainActor
@Observable
final class ServerAudioPlayer {
    private(set) var playing: Bool = false
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    private(set) var failed: Bool = false
    var scrubbing: Bool = false

    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var endObserver: NSObjectProtocol?
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?
    @ObservationIgnored private var holdsSession: Bool = false

    func load(_ url: URL) {
        guard player == nil else { return }
        playing = false
        position = 0
        duration = 0
        failed = false
        let item = AVPlayerItem(url: url)
        let player = AVPlayer(playerItem: item)
        self.player = player
        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] (observed: AVPlayerItem, _: NSKeyValueObservedChange<AVPlayerItem.Status>) in
            let failed: Bool = observed.status == .failed
            let seconds: Double = observed.duration.seconds
            Task { @MainActor in
                self?.statusChanged(failed: failed, duration: seconds)
            }
        }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] (time: CMTime) in
            let seconds: Double = time.seconds
            MainActor.assumeIsolated {
                self?.tick(seconds)
            }
        }
        endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.ended()
            }
        }
    }

    func toggle() {
        if playing {
            pause()
        } else {
            play()
        }
    }

    func play() {
        guard let player, !failed else { return }
        takeSession()
        player.play()
        playing = true
    }

    func pause() {
        player?.pause()
        playing = false
        releaseSession()
    }

    func seek(to seconds: Double) {
        position = seconds
        player?.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func stop() {
        pause()
        if let timeObserver {
            player?.removeTimeObserver(timeObserver)
        }
        timeObserver = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        statusObservation = nil
        player = nil
    }

    private func statusChanged(failed: Bool, duration seconds: Double) {
        if failed {
            self.failed = true
            pause()
            return
        }
        if seconds.isFinite, seconds > 0 {
            duration = seconds
        }
    }

    private func tick(_ seconds: Double) {
        if let total = player?.currentItem?.duration.seconds, total.isFinite, total > 0 {
            duration = total
        }
        if !scrubbing, seconds.isFinite {
            position = max(0, seconds)
        }
    }

    private func ended() {
        playing = false
        position = 0
        player?.seek(to: .zero)
        releaseSession()
    }

    private func takeSession() {
        guard !holdsSession, AudioSession.use == nil else { return }
        holdsSession = (try? AudioSession.activate(.playback)) != nil
    }

    private func releaseSession() {
        guard holdsSession else { return }
        holdsSession = false
        AudioSession.deactivate(.playback)
    }
}

struct ServerAudioBody: View {
    let file: ServerFile
    let url: URL?
    let downloading: Bool
    let onDownload: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var player: ServerAudioPlayer = ServerAudioPlayer()
    @State private var scrub: Double = 0

    private var shownPosition: Double {
        player.scrubbing ? scrub : player.position
    }

    private var scrubBinding: Binding<Double> {
        Binding(get: {
            player.scrubbing ? scrub : player.position
        }, set: { (value: Double) in
            scrub = value
            if !player.scrubbing {
                player.seek(to: value)
            }
        })
    }

    var body: some View {
        VStack(spacing: 18) {
            Spacer(minLength: 0)
            ZStack {
                Circle()
                    .fill(Palette.accentSoft)
                Image(systemName: "waveform")
                    .font(.system(size: 40, weight: .medium))
                    .foregroundStyle(Palette.accent)
            }
            .frame(width: 112, height: 112)
            .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(verbatim: file.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: AttachmentText.size(file.size))
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
            }
            if player.failed || url == nil {
                Text("This audio can’t be played here. Download it to open it in another app.")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                ServerDownloadButton(downloading: downloading, action: onDownload)
                    .padding(.top, 8)
            } else {
                controls
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 28)
        .onAppear {
            if let url {
                player.load(url)
            }
        }
        .onDisappear {
            player.stop()
        }
        .onChange(of: model.calls.session != nil) { (_: Bool, calling: Bool) in
            if calling {
                player.pause()
            }
        }
    }

    private var controls: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Slider(value: scrubBinding, in: 0...max(player.duration, 1), onEditingChanged: { (editing: Bool) in
                    if editing {
                        scrub = player.position
                        player.scrubbing = true
                    } else {
                        player.seek(to: scrub)
                        player.scrubbing = false
                    }
                })
                .tint(Palette.accent)
                .disabled(player.duration <= 0)
                .accessibilityLabel("Position")
                .accessibilityValue(Text(verbatim: ServerFileText.clock(shownPosition)))
                HStack {
                    Text(verbatim: ServerFileText.clock(shownPosition))
                    Spacer(minLength: 0)
                    Text(verbatim: player.duration > 0 ? ServerFileText.clock(player.duration) : "–:––")
                }
                .font(.crew(.caption))
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
            }
            Button {
                player.toggle()
            } label: {
                Image(systemName: player.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(Palette.onAccent)
                    .frame(width: Metrics.callButton, height: Metrics.callButton)
                    .background(Palette.accent, in: Circle())
            }
            .buttonStyle(PressScale())
            .accessibilityLabel(player.playing ? Text("Pause") : Text("Play"))
        }
    }
}

struct ServerFileCard: View {
    let file: ServerFile
    let downloading: Bool
    let onDownload: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Spacer(minLength: 0)
            ZStack {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .fill(Palette.accentSoft)
                Image(systemName: FileAttachmentRow.icon(mime: ServerFileCard.mime(file)))
                    .font(.system(size: 38, weight: .medium))
                    .foregroundStyle(Palette.accent)
            }
            .frame(width: 96, height: 96)
            .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(verbatim: file.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: "\(AttachmentText.size(file.size)) · \(ServerFileCard.typeName(file))")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ServerDownloadButton(downloading: downloading, action: onDownload)
                .padding(.top, 8)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 28)
    }

    static func mime(_ file: ServerFile) -> String {
        let ext: String = (file.name as NSString).pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext), let mime = type.preferredMIMEType {
            return mime
        }
        return file.mime
    }

    static func typeName(_ file: ServerFile) -> String {
        let ext: String = (file.name as NSString).pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext), let description = type.localizedDescription {
            return description
        }
        return file.mime
    }
}

struct ServerDownloadButton: View {
    let downloading: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if downloading {
                    ProgressView()
                        .tint(Palette.onAccent)
                } else {
                    Image(systemName: "arrow.down.circle.fill")
                }
                Text("Download")
            }
            .font(.crew(.headline))
            .foregroundStyle(Palette.onAccent)
            .frame(maxWidth: .infinity)
            .frame(height: Metrics.sheetButtonHeight)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
        }
        .buttonStyle(PressScale(scale: 0.98))
        .disabled(downloading)
    }
}

struct ServerFileRefusalView: View {
    let refusal: ServerFileRefusal
    let path: String

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            Text(verbatim: refusal.error)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: path)
                .font(.crew(.mono))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .padding(Spacing.xxl)
    }

    private var icon: String {
        switch refusal.reason {
        case .missing: return "questionmark.folder"
        case .folder: return "folder"
        case .denied, .outside, .off: return "lock"
        default: return "exclamationmark.triangle"
        }
    }
}

final class DownloadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let report: @Sendable (Double) -> Void
    private let lock: NSLock = NSLock()
    private var observation: NSKeyValueObservation?
    private var reported: Int = -1

    init(report: @escaping @Sendable (Double) -> Void) {
        self.report = report
    }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        observation = task.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] (progress: Progress, _: NSKeyValueObservedChange<Double>) in
            self?.changed(progress.fractionCompleted)
        }
    }

    private func changed(_ fraction: Double) {
        let percent: Int = Int((fraction * 100).rounded(.down))
        let fresh: Bool = lock.withLock {
            guard percent != reported else { return false }
            reported = percent
            return true
        }
        if fresh {
            report(fraction)
        }
    }
}

enum ServerFileDownload {
    static func fetch(_ remote: URL, name: String, progress: @escaping @MainActor (Double) -> Void) async -> URL? {
        var request = URLRequest(url: remote)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let delegate = DownloadProgress { (value: Double) in
            Task { @MainActor in
                progress(value)
            }
        }
        guard let result = try? await URLSession.shared.download(for: request, delegate: delegate) else { return nil }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            try? FileManager.default.removeItem(at: result.0)
            return nil
        }
        return DownloadedFiles.keep(result.0, folder: "server-" + UUID().uuidString, name: name)
    }
}

struct SharePresenter: UIViewControllerRepresentable {
    @Binding var url: URL?

    final class Coordinator {
        var presenting: Bool = false
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIViewController(context: Context) -> UIViewController {
        UIViewController()
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        guard let url, !context.coordinator.presenting else { return }
        let coordinator: Coordinator = context.coordinator
        let binding: Binding<URL?> = $url
        coordinator.presenting = true
        DispatchQueue.main.async {
            var top: UIViewController? = controller.view.window?.rootViewController
            while let next = top?.presentedViewController, !next.isBeingDismissed {
                top = next
            }
            guard let top else {
                coordinator.presenting = false
                binding.wrappedValue = nil
                return
            }
            let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            activity.completionWithItemsHandler = { (_: UIActivity.ActivityType?, _: Bool, _: [Any]?, _: Error?) in
                coordinator.presenting = false
                binding.wrappedValue = nil
            }
            activity.popoverPresentationController?.sourceView = top.view
            top.present(activity, animated: true)
        }
    }
}
