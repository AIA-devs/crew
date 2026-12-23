import SwiftUI
import UIKit
import AVFoundation
import AVKit
import Observation
import QuickLook
import UniformTypeIdentifiers
import CrewKit

struct VideoProbe: Sendable {
    var width: Int = 0
    var height: Int = 0
    var duration: Double? = nil
}

enum VideoFrames {
    static func probe(_ url: URL) async -> VideoProbe {
        let asset: AVURLAsset = AVURLAsset(url: url)
        var probe: VideoProbe = VideoProbe()
        if let track = try? await asset.loadTracks(withMediaType: .video).first,
           let loaded = try? await track.load(.naturalSize, .preferredTransform) {
            let rect: CGRect = CGRect(origin: .zero, size: loaded.0).applying(loaded.1)
            probe.width = Int(abs(rect.width).rounded())
            probe.height = Int(abs(rect.height).rounded())
        }
        if let time = try? await asset.load(.duration) {
            let seconds: Double = time.seconds
            if seconds.isFinite, seconds > 0 {
                probe.duration = seconds
            }
        }
        return probe
    }

    static func poster(_ url: URL, maxPixel: Int) async -> CGImage? {
        let generator: AVAssetImageGenerator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: maxPixel, height: maxPixel)
        return await withTaskCancellationHandler {
            try? await generator.image(at: .zero).image
        } onCancel: {
            generator.cancelAllCGImageGeneration()
        }
    }

    static func jpeg(_ image: CGImage) -> Data? {
        UIImage(cgImage: image).jpegData(compressionQuality: 0.72)
    }
}

@MainActor
final class VideoPosterCache {
    static let shared: VideoPosterCache = VideoPosterCache()
    static let tileSide: CGFloat = 300
    static let maxGrabs: Int = 2
    static let retryAfter: TimeInterval = 60

    private let cache: NSCache<NSString, UIImage> = NSCache<NSString, UIImage>()
    private var failed: [String: Date] = [:]
    private var grabbing: Int = 0

    init() {
        cache.totalCostLimit = 40 * 1024 * 1024
    }

    static var maxPixel: Int {
        Int((tileSide * max(1, UITraitCollection.current.displayScale)).rounded())
    }

    func cached(_ id: String) -> UIImage? {
        cache.object(forKey: NSString(string: id))
    }

    func load(_ id: String, poster: URL?, stream: URL?) async -> UIImage? {
        if let hit = cached(id) {
            return hit
        }
        if let last = failed[id], Date().timeIntervalSince(last) < VideoPosterCache.retryAfter {
            return nil
        }
        let pixel: Int = VideoPosterCache.maxPixel
        var image: UIImage? = nil
        if let poster {
            image = await RemoteImageCache.shared.load(poster, maxPixel: pixel)
        }
        if image == nil, let stream, !Task.isCancelled {
            image = await grab(stream, maxPixel: pixel)
        }
        if Task.isCancelled {
            return image
        }
        guard let image else {
            failed[id] = Date()
            return nil
        }
        failed[id] = nil
        cache.setObject(image, forKey: NSString(string: id), cost: VideoPosterCache.cost(image))
        return image
    }

    private func grab(_ url: URL, maxPixel: Int) async -> UIImage? {
        while grabbing >= VideoPosterCache.maxGrabs {
            if Task.isCancelled { return nil }
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
        if Task.isCancelled { return nil }
        grabbing += 1
        defer { grabbing -= 1 }
        guard let frame = await VideoFrames.poster(url, maxPixel: maxPixel) else { return nil }
        return UIImage(cgImage: frame)
    }

    static func cost(_ image: UIImage) -> Int {
        let width: CGFloat = image.size.width * image.scale
        let height: CGFloat = image.size.height * image.scale
        return max(1, Int(width * height * 4))
    }
}

struct VideoPlayGlyph: View {
    var side: CGFloat = 50

    var body: some View {
        Image(systemName: "play.fill")
            .font(.system(size: side * 0.4, weight: .semibold))
            .foregroundStyle(Color.white)
            .offset(x: side * 0.04)
            .frame(width: side, height: side)
            .background(Color.black.opacity(0.45), in: Circle())
            .overlay(Circle().strokeBorder(Color.white.opacity(0.35), lineWidth: 1))
            .accessibilityHidden(true)
    }
}

struct VideoClockBadge: View {
    let text: String
    var small: Bool = false

    var body: some View {
        Text(verbatim: text)
            .font(small ? .system(size: 10, weight: .semibold) : .crew(.meta).weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Color.white)
            .lineLimit(1)
            .padding(.horizontal, small ? 4 : 7)
            .padding(.vertical, small ? 1 : 2)
            .background(Color.black.opacity(0.45), in: Capsule())
            .accessibilityHidden(true)
    }
}

struct VideoTile: View {
    let file: Attachment
    let radius: CGFloat
    @Environment(CrewModel.self) private var model
    @State private var image: UIImage? = nil

    var body: some View {
        let shape: RoundedRectangle = RoundedRectangle(cornerRadius: radius, style: .continuous)
        Button {
            VideoScreen.open(file, model: model)
        } label: {
            ZStack {
                Palette.muted
                if let shown = image ?? VideoPosterCache.shared.cached(file.id) {
                    Image(uiImage: shown)
                        .resizable()
                        .scaledToFill()
                }
                VideoPlayGlyph()
            }
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
            .overlay(alignment: .bottomLeading) {
                if let clock = AttachmentText.videoClock(file) {
                    VideoClockBadge(text: clock)
                        .padding(.leading, 9)
                        .padding(.bottom, 9)
                }
            }
            .clipShape(shape)
            .contentShape(shape)
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(Text(AttachmentText.spokenVideo(file)))
        .accessibilityHint("Plays it full screen")
        .task(id: file.id) {
            guard image == nil else { return }
            image = await VideoPosterCache.shared.load(file.id, poster: file.poster ? model.posterURL(file.id) : nil, stream: model.fileURL(file.id))
        }
    }
}

struct BubbleVideos: View {
    let videos: [Attachment]

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(videos) { (file: Attachment) in
                VStack(alignment: .leading, spacing: 0) {
                    PhotoGrid(count: 1, ratio: file.videoRatio) {
                        VideoTile(file: file, radius: Radius.photo)
                    }
                    if let transcript = file.transcript {
                        VideoTranscriptLine(file: file, transcript: transcript)
                            .padding(.horizontal, 9)
                            .padding(.top, 3)
                    }
                }
            }
        }
    }
}

struct VideoTranscriptLine: View {
    let file: Attachment
    let transcript: AttachmentTranscript
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.chatRowHold) private var hold
    @State private var loading: Bool = false
    @State private var previewURL: URL? = nil

    var body: some View {
        TranscriptChip(transcript: transcript, loading: loading, onOpen: open)
            .frame(maxWidth: .infinity, alignment: .leading)
            .quickLookPreview($previewURL)
    }

    private func open() {
        guard let fileId = transcript.fileId, let remote = model.fileURL(fileId) else { return }
        loading = true
        let name: String = AttachmentText.transcriptName(for: file.name)
        hold?.begin()
        Task { @MainActor in
            defer { hold?.end() }
            let local: URL? = await FileAttachmentRow.download(remote, id: fileId, name: name)
            loading = false
            if let local {
                previewURL = local
            } else {
                openURL(remote)
            }
        }
    }
}

@MainActor
enum VideoScreen {
    static func open(_ file: Attachment, model: CrewModel) {
        guard let url = model.fileURL(file.id) else { return }
        VideoPlayback.start(url: url, model: model)
    }

    static func top() -> UIViewController? {
        let windows: [UIWindow] = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        var top: UIViewController? = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        return top
    }
}

final class CrewPlayerController: AVPlayerViewController {
    var onGone: (() -> Void)?

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil {
            onGone?()
        }
    }
}

final class MacVideoScreen: UIViewController {
    let content: AVPlayerViewController
    var onGone: (() -> Void)?

    init(content: AVPlayerViewController) {
        self.content = content
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        addChild(content)
        content.view.frame = view.bounds
        content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(content.view)
        content.didMove(toParent: self)
        var configuration: UIButton.Configuration = UIButton.Configuration.filled()
        configuration.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        configuration.baseBackgroundColor = UIColor.black.withAlphaComponent(0.55)
        configuration.baseForegroundColor = .white
        configuration.cornerStyle = .capsule
        let close: UIButton = UIButton(configuration: configuration, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        close.accessibilityLabel = "Close"
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)
        NSLayoutConstraint.activate([
            close.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            close.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            close.widthAnchor.constraint(equalToConstant: 36),
            close.heightAnchor.constraint(equalToConstant: 36),
        ])
    }

    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(closeFromKey))]
    }

    override var canBecomeFirstResponder: Bool { true }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        becomeFirstResponder()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed {
            onGone?()
        }
    }

    @objc private func closeFromKey() {
        dismiss(animated: true)
    }
}

@MainActor
final class VideoAudio {
    private var holds: Bool = false
    private var observation: NSKeyValueObservation?

    func watch(_ player: AVPlayer) {
        observation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] (observed: AVPlayer, _: NSKeyValueObservedChange<AVPlayer.TimeControlStatus>) in
            let playing: Bool = observed.timeControlStatus != .paused
            Task { @MainActor in
                self?.changed(playing: playing)
            }
        }
    }

    func take() {
        guard !holds, AudioSession.use == nil else { return }
        holds = (try? AudioSession.activate(.playback)) != nil
    }

    func release() {
        guard holds else { return }
        holds = false
        AudioSession.deactivate(.playback)
    }

    func stop() {
        observation = nil
        release()
    }

    private func changed(playing: Bool) {
        if playing {
            take()
        } else {
            release()
        }
    }
}

@MainActor
final class CallWatch {
    private weak var model: CrewModel?
    private let onCall: () -> Void
    private var calling: Bool = false
    private var active: Bool = true

    init(model: CrewModel, onCall: @escaping () -> Void) {
        self.model = model
        self.onCall = onCall
        calling = model.calls.session != nil
        track()
    }

    func stop() {
        active = false
    }

    private func track() {
        guard active, let model else { return }
        let now: Bool = withObservationTracking {
            model.calls.session != nil
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.track()
            }
        }
        if now && !calling {
            onCall()
        }
        calling = now
    }
}

@MainActor
final class VideoPlayback: NSObject, AVPlayerViewControllerDelegate {
    private static var current: VideoPlayback?

    private let player: AVPlayer
    private let playerController: CrewPlayerController
    private let screen: UIViewController
    private let audio: VideoAudio = VideoAudio()
    private var calls: CallWatch?
    private var pictureInPicture: Bool = false
    private var shown: Bool = false
    private var finished: Bool = false

    static func start(url: URL, model: CrewModel) {
        current?.finish()
        guard let top = VideoScreen.top() else { return }
        let playback: VideoPlayback = VideoPlayback(url: url)
        current = playback
        playback.begin(from: top, model: model)
    }

    private init(url: URL) {
        let player: AVPlayer = AVPlayer(playerItem: AVPlayerItem(url: url))
        let controller: CrewPlayerController = CrewPlayerController()
        controller.player = player
        controller.videoGravity = .resizeAspect
        controller.view.accessibilityIdentifier = "crew.video.player"
        #if !targetEnvironment(macCatalyst)
        controller.allowsPictureInPicturePlayback = true
        #endif
        #if targetEnvironment(macCatalyst)
        let screen: UIViewController = MacVideoScreen(content: controller)
        #else
        let screen: UIViewController = controller
        #endif
        screen.modalPresentationStyle = .fullScreen
        self.player = player
        playerController = controller
        self.screen = screen
        super.init()
        controller.delegate = self
        #if targetEnvironment(macCatalyst)
        (screen as? MacVideoScreen)?.onGone = { [weak self] in
            self?.gone()
        }
        #else
        controller.onGone = { [weak self] in
            self?.gone()
        }
        #endif
    }

    private func begin(from top: UIViewController, model: CrewModel) {
        let calling: Bool = model.calls.session != nil
        calls = CallWatch(model: model) { [weak self] in
            self?.player.pause()
        }
        audio.watch(player)
        shown = true
        top.present(screen, animated: true) { [weak self] in
            guard let self, !calling, !self.finished else { return }
            self.audio.take()
            self.player.play()
        }
    }

    private func gone() {
        shown = false
        if pictureInPicture { return }
        finish()
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        player.pause()
        player.replaceCurrentItem(with: nil)
        playerController.player = nil
        audio.stop()
        calls?.stop()
        calls = nil
        if VideoPlayback.current === self {
            VideoPlayback.current = nil
        }
    }

    private func restore(_ done: @escaping (Bool) -> Void) {
        if finished {
            done(false)
            return
        }
        if shown {
            done(true)
            return
        }
        guard let top = VideoScreen.top() else {
            done(false)
            return
        }
        shown = true
        top.present(screen, animated: true) {
            done(true)
        }
    }

    #if !targetEnvironment(macCatalyst)
    nonisolated func playerViewControllerWillStartPictureInPicture(_ playerViewController: AVPlayerViewController) {
        MainActor.assumeIsolated {
            self.pictureInPicture = true
        }
    }

    nonisolated func playerViewControllerDidStopPictureInPicture(_ playerViewController: AVPlayerViewController) {
        MainActor.assumeIsolated {
            self.pictureInPicture = false
            if !self.shown {
                self.finish()
            }
        }
    }

    nonisolated func playerViewController(_ playerViewController: AVPlayerViewController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
        MainActor.assumeIsolated {
            self.restore(completionHandler)
        }
    }
    #endif
}

struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { (movie: PickedMovie) -> SentTransferredFile in
            SentTransferredFile(movie.url)
        } importing: { (received: ReceivedTransferredFile) -> PickedMovie in
            let name: String = received.file.lastPathComponent
            let staged: URL? = received.isOriginalFile ? AttachmentStaging.copy(received.file, name: name) : AttachmentStaging.take(received.file, name: name)
            guard let staged else { throw CocoaError(.fileReadUnknown) }
            return PickedMovie(url: staged)
        }
    }
}

enum VideoCompression {
    enum Outcome {
        case done(URL)
        case cancelled
        case failed
        case unsupported
    }

    static let presets: [String] = [AVAssetExportPresetHEVC1920x1080, AVAssetExportPreset1920x1080]

    @MainActor
    static func run(_ source: URL, progress: @escaping @MainActor (Double) -> Void) async -> Outcome {
        let asset: AVURLAsset = AVURLAsset(url: source)
        var chosen: String? = nil
        for preset in presets {
            if await compatible(preset, asset: asset) {
                chosen = preset
                break
            }
        }
        if Task.isCancelled { return .cancelled }
        guard let chosen, let session = AVAssetExportSession(asset: asset, presetName: chosen) else {
            return .unsupported
        }
        guard let output = AttachmentStaging.target(for: "video.mp4") else {
            return .failed
        }
        let grant: BackgroundGrant = BackgroundGrant("crew.video.compress")
        defer { grant.end() }
        session.outputURL = output
        session.outputFileType = .mp4
        session.shouldOptimizeForNetworkUse = true
        let export: ExportHandle = ExportHandle(session)
        let poll: Task<Void, Never> = Task { @MainActor in
            while !Task.isCancelled {
                progress(Double(export.progress))
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
        }
        await withTaskCancellationHandler {
            await export.run()
        } onCancel: {
            export.cancel()
        }
        poll.cancel()
        switch export.status {
        case .completed:
            progress(1)
            return .done(output)
        case .cancelled:
            AttachmentStaging.remove(output)
            return .cancelled
        default:
            AttachmentStaging.remove(output)
            return Task.isCancelled ? .cancelled : .failed
        }
    }
}

extension VideoCompression {
    static func compatible(_ preset: String, asset: AVAsset) async -> Bool {
        await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            AVAssetExportSession.determineCompatibility(ofExportPreset: preset, with: asset, outputFileType: .mp4) { (compatible: Bool) in
                continuation.resume(returning: compatible)
            }
        }
    }
}

@MainActor
final class BackgroundGrant {
    private var id: UIBackgroundTaskIdentifier = .invalid

    init(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated {
                self?.end()
            }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

final class ExportHandle: @unchecked Sendable {
    private let session: AVAssetExportSession

    init(_ session: AVAssetExportSession) {
        self.session = session
    }

    var progress: Float { session.progress }

    var status: AVAssetExportSession.Status { session.status }

    func run() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            session.exportAsynchronously {
                continuation.resume()
            }
        }
    }

    func cancel() {
        session.cancelExport()
    }
}

@MainActor
enum VideoIntake {
    static var compresses: Bool {
        #if targetEnvironment(macCatalyst)
        false
        #else
        true
        #endif
    }

    static func checksSizeFirst(mime: String, name: String) -> Bool {
        !(compresses && VideoFiles.isVideo(mime: mime, name: name))
    }

    static func attach(id: String, staged: URL, name: String, mime: String, uploads: AttachmentUploads) {
        let task: Task<Void, Never> = Task { @MainActor in
            await prepare(id: id, staged: staged, name: name, mime: mime, uploads: uploads)
        }
        uploads.preparing(id, task: task)
    }

    static func prepare(id: String, staged: URL, name: String, mime: String, uploads: AttachmentUploads) async {
        let probe: VideoProbe = await VideoFrames.probe(staged)
        let frame: CGImage? = await VideoFrames.poster(staged, maxPixel: 240)
        guard !Task.isCancelled, uploads.isActive(id) else {
            AttachmentStaging.remove(staged)
            return
        }
        uploads.setPreview(id, frame.flatMap(VideoFrames.jpeg))
        uploads.setDuration(id, probe.duration)
        let plan: VideoPlan = VideoShrink.plan(name: name, mime: mime, width: probe.width, height: probe.height, bytes: AttachmentUploads.fileSize(staged))
        guard compresses, plan.compress else {
            uploads.prepared(id, file: staged, name: name, mime: mime)
            return
        }
        await compress(id: id, staged: staged, name: name, mime: mime, plan: plan, uploads: uploads)
    }

    static func compress(id: String, staged: URL, name: String, mime: String, plan: VideoPlan, uploads: AttachmentUploads) async {
        uploads.compressing(id, progress: 0)
        let outcome: VideoCompression.Outcome = await VideoCompression.run(staged) { (value: Double) in
            uploads.compressing(id, progress: value)
        }
        switch outcome {
        case .done(let output):
            AttachmentStaging.remove(staged)
            uploads.prepared(id, file: output, name: plan.name, mime: plan.mime)
        case .cancelled:
            AttachmentStaging.remove(staged)
        case .unsupported:
            uploads.prepared(id, file: staged, name: name, mime: mime)
        case .failed:
            guard !Task.isCancelled, uploads.isActive(id) else {
                AttachmentStaging.remove(staged)
                return
            }
            uploads.prepareFailed(id, error: compressionFailed, keeping: staged) {
                Task { @MainActor in
                    await compress(id: id, staged: staged, name: name, mime: mime, plan: plan, uploads: uploads)
                }
            }
        }
    }

    static let compressionFailed: String = "Couldn’t compress the video"
    static let noRoom: String = "Not enough free space on the iPhone for this video"

    static func hasRoom(for bytes: Int) -> Bool {
        guard compresses, bytes > 0 else { return true }
        let folder: URL = FileManager.default.temporaryDirectory
        guard let free = try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage else { return true }
        return free >= VideoShrink.spaceNeeded(bytes: bytes)
    }
}

@MainActor
enum VideoShare {
    static func share(_ file: Attachment, model: CrewModel, onToast: @escaping (String) -> Void) {
        guard let remote = model.fileURL(file.id) else { return }
        onToast("Downloading the video…")
        Task { @MainActor in
            guard let local = await FileAttachmentRow.download(remote, id: file.id, name: file.name) else {
                onToast("Couldn’t download the video")
                return
            }
            present(local)
        }
    }

    static func present(_ url: URL) {
        guard let top = VideoScreen.top() else {
            discard(url)
            return
        }
        let activity: UIActivityViewController = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        activity.completionWithItemsHandler = { (_: UIActivity.ActivityType?, _: Bool, _: [Any]?, _: Error?) in
            VideoShare.discard(url)
        }
        if let popover = activity.popoverPresentationController {
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        top.present(activity, animated: true)
    }

    nonisolated static func discard(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
        let folder: URL = url.deletingLastPathComponent()
        if let left = try? FileManager.default.contentsOfDirectory(atPath: folder.path), left.isEmpty {
            try? FileManager.default.removeItem(at: folder)
        }
    }
}

@MainActor
@Observable
final class ServerVideoPlayer {
    private(set) var player: AVPlayer?
    private(set) var failed: Bool = false
    private(set) var ratio: Double? = nil
    private(set) var started: Bool = false
    @ObservationIgnored var fullScreen: Bool = false

    @ObservationIgnored private let audio: VideoAudio = VideoAudio()
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?
    @ObservationIgnored private var sizeObservation: NSKeyValueObservation?
    @ObservationIgnored private var playObservation: NSKeyValueObservation?

    func load(_ url: URL) {
        guard player == nil else { return }
        failed = false
        let item: AVPlayerItem = AVPlayerItem(url: url)
        let player: AVPlayer = AVPlayer(playerItem: item)
        self.player = player
        audio.watch(player)
        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] (observed: AVPlayerItem, _: NSKeyValueObservedChange<AVPlayerItem.Status>) in
            let failed: Bool = observed.status == .failed
            Task { @MainActor in
                if failed {
                    self?.failed = true
                }
            }
        }
        sizeObservation = item.observe(\.presentationSize, options: [.initial, .new]) { [weak self] (observed: AVPlayerItem, _: NSKeyValueObservedChange<CGSize>) in
            let size: CGSize = observed.presentationSize
            Task { @MainActor in
                if size.width > 0, size.height > 0 {
                    self?.ratio = Double(size.width / size.height)
                }
            }
        }
        playObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] (observed: AVPlayer, _: NSKeyValueObservedChange<AVPlayer.TimeControlStatus>) in
            let playing: Bool = observed.timeControlStatus != .paused
            Task { @MainActor in
                if playing {
                    self?.started = true
                }
            }
        }
    }

    func play() {
        guard let player else { return }
        started = true
        player.play()
    }

    func pause() {
        player?.pause()
    }

    func stop() {
        player?.pause()
        audio.stop()
        statusObservation = nil
        sizeObservation = nil
        playObservation = nil
        started = false
        player = nil
    }
}

struct InlineVideoPlayer: UIViewControllerRepresentable {
    let player: AVPlayer
    let onFullScreen: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onFullScreen: onFullScreen)
    }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller: AVPlayerViewController = AVPlayerViewController()
        controller.player = player
        controller.videoGravity = .resizeAspect
        controller.delegate = context.coordinator
        #if !targetEnvironment(macCatalyst)
        controller.allowsPictureInPicturePlayback = false
        controller.entersFullScreenWhenPlaybackBegins = false
        controller.exitsFullScreenWhenPlaybackEnds = true
        #endif
        controller.view.backgroundColor = .black
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        context.coordinator.onFullScreen = onFullScreen
        if controller.player !== player {
            controller.player = player
        }
    }

    final class Coordinator: NSObject, AVPlayerViewControllerDelegate {
        var onFullScreen: (Bool) -> Void

        init(onFullScreen: @escaping (Bool) -> Void) {
            self.onFullScreen = onFullScreen
        }

        func playerViewController(_ playerViewController: AVPlayerViewController, willBeginFullScreenPresentationWithAnimationCoordinator coordinator: UIViewControllerTransitionCoordinator) {
            onFullScreen(true)
        }

        func playerViewController(_ playerViewController: AVPlayerViewController, willEndFullScreenPresentationWithAnimationCoordinator coordinator: UIViewControllerTransitionCoordinator) {
            coordinator.animate(alongsideTransition: nil) { [weak self] (context: UIViewControllerTransitionCoordinatorContext) in
                if !context.isCancelled {
                    self?.onFullScreen(false)
                }
            }
        }
    }
}

struct ServerVideoBody: View {
    let file: ServerFile
    let url: URL?
    let downloading: Bool
    let onDownload: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var video: ServerVideoPlayer = ServerVideoPlayer()

    var body: some View {
        Group {
            if video.failed || url == nil {
                VStack(spacing: 16) {
                    Spacer(minLength: 0)
                    Image(systemName: "film")
                        .font(.system(size: 38, weight: .medium))
                        .foregroundStyle(Palette.accentText)
                        .frame(width: 96, height: 96)
                        .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                        .accessibilityHidden(true)
                    Text("This video can’t be played here. Download it to open it in another app.")
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    ServerDownloadButton(downloading: downloading, action: onDownload)
                        .padding(.top, 8)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 28)
            } else if let player = video.player {
                InlineVideoPlayer(player: player) { (full: Bool) in
                    video.fullScreen = full
                }
                    .aspectRatio(CGFloat(video.ratio ?? ServerVideoBody.ratio(file)), contentMode: .fit)
                    .overlay {
                        if !video.started {
                            Button {
                                video.play()
                            } label: {
                                VideoPlayGlyph(side: 64)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(DimOnPress())
                            .accessibilityLabel("Play")
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: Radius.photo, style: .continuous))
                    .padding(16)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(Text(verbatim: "Video \(file.name)"))
            } else {
                ProgressView()
                    .tint(Palette.text3)
            }
        }
        .onAppear {
            if let url {
                video.load(url)
            }
        }
        .onDisappear {
            if !video.fullScreen {
                video.stop()
            }
        }
        .onChange(of: model.calls.session != nil) { (_: Bool, calling: Bool) in
            if calling {
                video.pause()
            }
        }
    }

    static func ratio(_ file: ServerFile) -> Double {
        guard let width = file.width, let height = file.height, width > 0, height > 0 else { return 16.0 / 9.0 }
        return Double(width) / Double(height)
    }
}
