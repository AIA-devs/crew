import SwiftUI
import UIKit
import ImageIO
import QuickLook
import UniformTypeIdentifiers
import CrewKit

struct DecodedPicture: @unchecked Sendable {
    let image: UIImage
    let cost: Int
    let animated: Bool
}

final class OriginalPicture: NSObject {
    let data: Data
    let type: UTType

    init(data: Data, type: UTType) {
        self.data = data
        self.type = type
    }
}

@MainActor
final class RemoteImageCache {
    static let shared = RemoteImageCache()

    private let cache = NSCache<NSString, UIImage>()
    private let originals = NSCache<NSString, OriginalPicture>()

    init() {
        cache.countLimit = 120
        cache.totalCostLimit = AnimatedPicture.cacheBudget
        originals.countLimit = 40
        originals.totalCostLimit = 64 * 1024 * 1024
    }

    private static func key(_ url: URL, maxPixel: Int) -> NSString {
        NSString(string: "\(url.absoluteString)|\(maxPixel)")
    }

    func cached(_ url: URL, maxPixel: Int) -> UIImage? {
        cache.object(forKey: RemoteImageCache.key(url, maxPixel: maxPixel))
    }

    func original(_ url: URL) -> OriginalPicture? {
        originals.object(forKey: NSString(string: url.absoluteString))
    }

    func load(_ url: URL, maxPixel: Int, budget: Int = AnimatedPicture.bubbleBudget) async -> UIImage? {
        if let hit = cached(url, maxPixel: maxPixel) {
            return hit
        }
        guard let result = try? await URLSession.shared.data(from: url) else { return nil }
        let data: Data = result.0
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            return nil
        }
        let decoded: DecodedPicture? = await Task.detached(priority: .userInitiated) {
            RemoteImageCache.picture(data, maxPixel: maxPixel, budget: budget)
        }.value
        guard let decoded else { return nil }
        cache.setObject(decoded.image, forKey: RemoteImageCache.key(url, maxPixel: maxPixel), cost: decoded.cost)
        if decoded.animated {
            keepOriginal(data, for: url)
        }
        return decoded.image
    }

    func ensureOriginal(_ url: URL) async {
        guard original(url) == nil, let result = try? await URLSession.shared.data(from: url) else { return }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            return
        }
        keepOriginal(result.0, for: url)
    }

    func keepOriginal(_ data: Data, for url: URL) {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let identifier = CGImageSourceGetType(source) as String?,
              let type = UTType(identifier) else { return }
        originals.setObject(OriginalPicture(data: data, type: type), forKey: NSString(string: url.absoluteString), cost: data.count)
    }

    nonisolated static func decode(_ data: Data, maxPixel: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = frame(source, index: 0, maxPixel: maxPixel) else { return nil }
        return UIImage(cgImage: image)
    }

    nonisolated static func picture(_ data: Data, maxPixel: Int, budget: Int) -> DecodedPicture? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let frames: Int = CGImageSourceGetCount(source)
        if AnimatedPicture.isAnimated(type: CGImageSourceGetType(source) as String?, frames: frames),
           let animated = animation(source, frames: frames, maxPixel: maxPixel, budget: budget) {
            return animated
        }
        guard let image = frame(source, index: 0, maxPixel: maxPixel) else { return nil }
        return DecodedPicture(image: UIImage(cgImage: image), cost: 0, animated: false)
    }

    nonisolated static func frame(_ source: CGImageSource, index: Int, maxPixel: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary)
    }

    nonisolated static func animation(_ source: CGImageSource, frames: Int, maxPixel: Int, budget: Int) -> DecodedPicture? {
        guard let first = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (first[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (first[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else { return nil }
        let plan: AnimationPlan = AnimatedPicture.plan(frames: frames, width: width, height: height, maxPixel: maxPixel, budget: budget)
        let delays: [Double] = AnimatedPicture.merged(delays: (0..<frames).map { delay(source, index: $0) }, kept: plan.kept)
        var images: [UIImage] = []
        var kept: [Double] = []
        var cost: Int = 0
        for (offset, index) in plan.kept.enumerated() {
            guard let image = frame(source, index: index, maxPixel: plan.maxPixel) else {
                if !kept.isEmpty {
                    kept[kept.count - 1] += delays[offset]
                }
                continue
            }
            cost += image.bytesPerRow * image.height
            images.append(UIImage(cgImage: image))
            kept.append(delays[offset])
        }
        guard images.count > 1 else { return nil }
        let track: AnimationTrack = AnimatedPicture.track(delays: kept)
        guard let animated = UIImage.animatedImage(with: track.slots.map { images[$0] }, duration: track.duration) else { return nil }
        return DecodedPicture(image: animated, cost: cost, animated: true)
    }

    nonisolated static func delay(_ source: CGImageSource, index: Int) -> Double {
        let properties: [CFString: Any] = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] ?? [:]
        let kinds: [(CFString, CFString, CFString)] = [
            (kCGImagePropertyGIFDictionary, kCGImagePropertyGIFUnclampedDelayTime, kCGImagePropertyGIFDelayTime),
            (kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGUnclampedDelayTime, kCGImagePropertyAPNGDelayTime),
            (kCGImagePropertyWebPDictionary, kCGImagePropertyWebPUnclampedDelayTime, kCGImagePropertyWebPDelayTime),
        ]
        for (dictionary, unclamped, clamped) in kinds {
            guard let values = properties[dictionary] as? [CFString: Any] else { continue }
            return AnimatedPicture.delay(unclamped: (values[unclamped] as? NSNumber)?.doubleValue, clamped: (values[clamped] as? NSNumber)?.doubleValue)
        }
        return AnimatedPicture.defaultDelay
    }
}

struct AnimatedImageView: UIViewRepresentable {
    let image: UIImage
    var mode: UIView.ContentMode = .scaleAspectFill

    func makeUIView(context: Context) -> UIImageView {
        let view: UIImageView = UIImageView(image: image)
        view.contentMode = mode
        view.clipsToBounds = true
        view.isAccessibilityElement = false
        for axis in [NSLayoutConstraint.Axis.horizontal, .vertical] {
            view.setContentHuggingPriority(.defaultLow, for: axis)
            view.setContentCompressionResistancePriority(.defaultLow, for: axis)
        }
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        if view.image !== image {
            view.image = image
        }
        if view.contentMode != mode {
            view.contentMode = mode
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIImageView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: image.size)
    }
}

struct PhotoGrid: Layout {
    let count: Int
    let ratio: Double?

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = proposal.width.flatMap { (value: CGFloat) -> CGFloat? in
            value.isFinite && value > 0 ? value : nil
        } ?? CGFloat(PhotoLayout.floor)
        return CGSize(width: width, height: CGFloat(PhotoLayout.height(count: count, ratio: ratio, width: Double(width))))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let frames: [PhotoFrame] = PhotoLayout.frames(count: subviews.count, ratio: ratio, width: Double(bounds.width))
        for (subview, frame) in zip(subviews, frames) {
            subview.place(at: CGPoint(x: bounds.minX + CGFloat(frame.x), y: bounds.minY + CGFloat(frame.y)), anchor: .topLeading, proposal: ProposedViewSize(width: CGFloat(frame.width), height: CGFloat(frame.height)))
        }
    }
}

struct RemoteImage: View {
    let url: URL?
    var maxPixel: Int = 900
    @State private var image: UIImage? = nil
    @State private var failed: Bool = false

    var body: some View {
        let shown: UIImage? = image ?? url.flatMap { RemoteImageCache.shared.cached($0, maxPixel: maxPixel) }
        ZStack {
            Palette.muted
            if let shown, shown.images != nil {
                AnimatedImageView(image: shown)
            } else if let shown {
                Image(uiImage: shown)
                    .resizable()
                    .scaledToFill()
            } else if failed {
                Image(systemName: "photo")
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(Palette.text3)
            } else {
                ProgressView()
                    .tint(Palette.text3)
            }
        }
        .task(id: url) {
            await load()
        }
        .onDisappear {
            if image?.images != nil {
                image = nil
            }
        }
    }

    private func load() async {
        guard let url else {
            failed = true
            return
        }
        if image != nil { return }
        let loaded: UIImage? = await RemoteImageCache.shared.load(url, maxPixel: maxPixel)
        if loaded == nil, Task.isCancelled { return }
        image = loaded
        failed = loaded == nil
    }
}

struct BubbleImages: View {
    let images: [Attachment]
    let onOpen: (Int) -> Void
    @Environment(CrewModel.self) private var model

    var body: some View {
        let single: Bool = images.count == 1
        PhotoGrid(count: images.count, ratio: single ? images.first?.aspectRatio : nil) {
            ForEach(Array(images.enumerated()), id: \.element.id) { (entry: (offset: Int, element: Attachment)) in
                tile(entry.element, index: entry.offset, radius: single ? Radius.photo : 12)
            }
        }
    }

    private func tile(_ image: Attachment, index: Int, radius: CGFloat) -> some View {
        Button {
            onOpen(index)
        } label: {
            RemoteImage(url: model.fileURL(image.id))
                .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(Text("Image \(image.name)"))
        .accessibilityHint("Opens it full screen")
    }
}

struct FileAttachmentRow: View {
    static let iconSide: CGFloat = 40
    static let iconGap: CGFloat = 10
    static let inset: CGFloat = 6

    let file: Attachment
    let mine: Bool
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.chatRowHold) private var hold
    @State private var loading: Bool = false
    @State private var loadingTranscript: Bool = false
    @State private var previewURL: URL? = nil

    private var audio: Bool { file.isAudio }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                open()
            } label: {
                fileLine
            }
            .buttonStyle(PressScale(scale: 0.98))
            .disabled(loading)
            .accessibilityLabel(Text(AttachmentText.spoken(file)))
            .accessibilityHint(audio ? "Opens the recording" : "Opens the file")
            if audio, let transcript = file.transcript {
                TranscriptChip(transcript: transcript, loading: loadingTranscript, onOpen: openTranscript)
                    .padding(.leading, FileAttachmentRow.inset + FileAttachmentRow.iconSide + FileAttachmentRow.iconGap)
                    .padding(.trailing, FileAttachmentRow.inset)
                    .padding(.bottom, FileAttachmentRow.inset)
                    .padding(.top, -2)
            }
        }
        .frame(minWidth: 190, alignment: .leading)
        .quickLookPreview($previewURL)
    }

    private var fileLine: some View {
        HStack(spacing: FileAttachmentRow.iconGap) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(mine ? Palette.surface.opacity(0.7) : Palette.accentSoft)
                if loading {
                    ProgressView()
                        .tint(Palette.accent)
                } else {
                    Image(systemName: FileAttachmentRow.icon(file))
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Palette.accentText)
                }
            }
            .frame(width: FileAttachmentRow.iconSide, height: FileAttachmentRow.iconSide)
            VStack(alignment: .leading, spacing: 1) {
                Text(file.name)
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Text(audio ? AttachmentText.audioDetail(file) : AttachmentText.size(file.size))
                    .font(.crew(.caption))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
            }
            Spacer(minLength: 0)
        }
        .padding(FileAttachmentRow.inset)
        .frame(minWidth: 190, alignment: .leading)
        .contentShape(Rectangle())
    }

    static func icon(_ file: Attachment) -> String {
        icon(mime: file.mime, audio: file.isAudio)
    }

    static func icon(mime type: String, audio: Bool? = nil) -> String {
        let mime: String = type.lowercased()
        if mime.hasPrefix("image/") { return "photo" }
        if mime == "application/pdf" { return "doc.richtext" }
        if mime.hasPrefix("text/") { return "doc.plaintext" }
        if audio ?? mime.hasPrefix("audio/") { return "waveform" }
        if mime.hasPrefix("video/") { return "film" }
        if mime.contains("zip") || mime.contains("compressed") { return "doc.zipper" }
        return "doc"
    }

    private func open() {
        guard let remote = model.fileURL(file.id) else { return }
        loading = true
        let name: String = file.name
        let id: String = file.id
        hold?.begin()
        Task { @MainActor in
            defer { hold?.end() }
            let local: URL? = await FileAttachmentRow.download(remote, id: id, name: name)
            loading = false
            if let local {
                previewURL = local
            } else {
                openURL(remote)
            }
        }
    }

    private func openTranscript() {
        guard let fileId = file.transcript?.fileId, let remote = model.fileURL(fileId) else { return }
        loadingTranscript = true
        let name: String = AttachmentText.transcriptName(for: file.name)
        hold?.begin()
        Task { @MainActor in
            defer { hold?.end() }
            let local: URL? = await FileAttachmentRow.download(remote, id: fileId, name: name)
            loadingTranscript = false
            if let local {
                previewURL = local
            } else {
                openURL(remote)
            }
        }
    }

    static func download(_ remote: URL, id: String, name: String) async -> URL? {
        guard let result = try? await URLSession.shared.download(from: remote) else { return nil }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            return nil
        }
        return DownloadedFiles.keep(result.0, folder: id, name: name)
    }
}

enum DownloadedFiles {
    static func keep(_ temp: URL, folder: String, name: String) -> URL? {
        let directory: URL = FileManager.default.temporaryDirectory.appendingPathComponent("crew-files", isDirectory: true).appendingPathComponent(folder, isDirectory: true)
        let safe: String = name.replacingOccurrences(of: "/", with: "-")
        let target: URL = directory.appendingPathComponent(safe.isEmpty ? "file" : safe)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: target.path) {
                try FileManager.default.removeItem(at: target)
            }
            try FileManager.default.moveItem(at: temp, to: target)
            return target
        } catch {
            return nil
        }
    }
}

struct TranscriptChip: View {
    let transcript: AttachmentTranscript
    let loading: Bool
    let onOpen: () -> Void

    var body: some View {
        switch transcript.state {
        case .pending:
            HStack(spacing: 6) {
                SmallSpinner(tint: Palette.text2)
                Text(AttachmentText.transcript(transcript))
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
            }
            .padding(.vertical, 3)
            .accessibilityElement(children: .combine)
        case .done:
            Button(action: onOpen) {
                HStack(spacing: 5) {
                    if loading {
                        SmallSpinner(tint: Palette.accentText)
                    } else {
                        Image(systemName: "text.alignleft")
                            .font(.crew(.caption).weight(.semibold))
                            .foregroundStyle(Palette.accentText)
                    }
                    Text(AttachmentText.transcript(transcript))
                        .font(.crew(.caption).weight(.semibold))
                        .foregroundStyle(Palette.accentText)
                    if let detail = AttachmentText.transcriptDetail(transcript) {
                        Text("· \(detail)")
                            .font(.crew(.caption))
                            .monospacedDigit()
                            .foregroundStyle(Palette.text2)
                    }
                }
                .lineLimit(1)
                .padding(.vertical, 3)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressScale(scale: 0.96))
            .disabled(loading || transcript.fileId == nil)
            .accessibilityLabel(Text(spoken))
            .accessibilityHint("Opens the transcript")
        case .failed:
            HStack(spacing: 5) {
                Image(systemName: "exclamationmark.circle")
                    .font(.crew(.caption).weight(.semibold))
                Text(AttachmentText.transcript(transcript))
                    .font(.crew(.caption).weight(.semibold))
            }
            .foregroundStyle(Palette.urgentText)
            .padding(.vertical, 3)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(spoken))
        case .skipped:
            VStack(alignment: .leading, spacing: 1) {
                Text(AttachmentText.transcript(transcript))
                    .font(.crew(.caption).weight(.semibold))
                    .foregroundStyle(Palette.text2)
                if let detail = AttachmentText.transcriptDetail(transcript) {
                    Text(detail)
                        .font(.crew(.caption))
                        .foregroundStyle(Palette.text3)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, 3)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(spoken))
        }
    }

    private var spoken: String {
        let title: String = AttachmentText.transcript(transcript)
        guard let detail = AttachmentText.transcriptDetail(transcript) else { return title }
        return "\(title), \(detail)"
    }
}

struct SmallSpinner: View {
    var tint: Color = Palette.text2

    var body: some View {
        ProgressView()
            .controlSize(.small)
            .tint(tint)
            .scaleEffect(0.7)
            .frame(width: 12, height: 12)
    }
}

struct ImageViewerItem: Identifiable {
    let id: UUID = UUID()
    let images: [Attachment]
    let index: Int
}

struct ImageViewer: View {
    let item: ImageViewerItem
    @Environment(\.dismiss) private var dismiss
    @Environment(CrewModel.self) private var model
    @State private var index: Int
    @State private var loaded: [String: UIImage] = [:]
    @State private var animated: Set<String> = []

    init(item: ImageViewerItem) {
        self.item = item
        _index = State(initialValue: item.index)
    }

    var body: some View {
        ZStack(alignment: .top) {
            Color.black
                .ignoresSafeArea()
            pages
            topBar
        }
        .preferredColorScheme(.dark)
    }

    private var pages: some View {
        TabView(selection: $index) {
            ForEach(Array(item.images.enumerated()), id: \.offset) { pair in
                ImageViewerPage(attachment: pair.element) { (image: UIImage) in
                    loaded[pair.element.id] = image.images?.first ?? image
                    if image.images != nil {
                        animated.insert(pair.element.id)
                    }
                }
                .tag(pair.offset)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: item.images.count > 1 ? .always : .never))
        .ignoresSafeArea()
    }

    private var current: Attachment? {
        guard index >= 0, index < item.images.count else { return nil }
        return item.images[index]
    }

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Color.white)
                    .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                    .glassSurface(Circle(), interactive: true)
            }
            .buttonStyle(PressScale(scale: 0.94))
            .accessibilityLabel("Close")
            Spacer(minLength: 0)
            if let current, let still = loaded[current.id] {
                if animated.contains(current.id), let url = model.fileURL(current.id), let original = RemoteImageCache.shared.original(url) {
                    ShareLink(item: SharedPicture(data: original.data, type: original.type, name: current.name), preview: SharePreview(current.name, image: Image(uiImage: still))) {
                        shareFace
                    }
                    .accessibilityLabel("Share")
                } else {
                    ShareLink(item: Image(uiImage: still), preview: SharePreview(current.name, image: Image(uiImage: still))) {
                        shareFace
                    }
                    .accessibilityLabel("Share")
                }
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, 8)
    }

    private var shareFace: some View {
        Image(systemName: "square.and.arrow.up")
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(Color.white)
            .frame(width: Metrics.glassButton, height: Metrics.glassButton)
            .glassSurface(Circle(), interactive: true)
    }
}

struct SharedPicture: Transferable {
    let data: Data
    let type: UTType
    let name: String

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .gif) { (picture: SharedPicture) -> Data in
            picture.data
        }
        .exportingCondition { (picture: SharedPicture) -> Bool in
            picture.type == .gif
        }
        .suggestedFileName { (picture: SharedPicture) -> String? in
            picture.name
        }
        DataRepresentation(exportedContentType: .png) { (picture: SharedPicture) -> Data in
            picture.data
        }
        .exportingCondition { (picture: SharedPicture) -> Bool in
            picture.type == .png
        }
        .suggestedFileName { (picture: SharedPicture) -> String? in
            picture.name
        }
        DataRepresentation(exportedContentType: .webP) { (picture: SharedPicture) -> Data in
            picture.data
        }
        .exportingCondition { (picture: SharedPicture) -> Bool in
            picture.type == .webP
        }
        .suggestedFileName { (picture: SharedPicture) -> String? in
            picture.name
        }
    }
}

struct ImageViewerPage: View {
    let attachment: Attachment
    let onLoaded: (UIImage) -> Void
    @Environment(CrewModel.self) private var model
    @State private var image: UIImage? = nil
    @State private var failed: Bool = false

    var body: some View {
        ZStack {
            if let image {
                ZoomableImage(image: image)
            } else if failed {
                VStack(spacing: 8) {
                    Image(systemName: "photo")
                        .font(.system(size: 28))
                    Text("Couldn’t load the image")
                        .font(.crew(.footnote))
                }
                .foregroundStyle(Color.white.opacity(0.7))
            } else {
                ProgressView()
                    .tint(Color.white)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: attachment.id) {
            guard image == nil, let url = model.fileURL(attachment.id) else {
                if image == nil { failed = true }
                return
            }
            let loaded: UIImage? = await RemoteImageCache.shared.load(url, maxPixel: 2400, budget: AnimatedPicture.viewerBudget)
            if loaded?.images != nil {
                await RemoteImageCache.shared.ensureOriginal(url)
            }
            image = loaded
            failed = loaded == nil
            if let loaded {
                onLoaded(loaded)
            }
        }
    }
}

struct ZoomableImage: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> ZoomingImageView {
        ZoomingImageView(image: image)
    }

    func updateUIView(_ view: ZoomingImageView, context: Context) {
        view.show(image)
    }
}

final class ZoomingImageView: UIScrollView, UIScrollViewDelegate {
    private let imageView: UIImageView = UIImageView()

    init(image: UIImage) {
        super.init(frame: .zero)
        delegate = self
        minimumZoomScale = 1
        maximumZoomScale = 4
        bouncesZoom = true
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        backgroundColor = .clear
        imageView.contentMode = .scaleAspectFit
        imageView.image = image
        imageView.isAccessibilityElement = true
        imageView.accessibilityTraits = .image
        addSubview(imageView)
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        addGestureRecognizer(doubleTap)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func show(_ image: UIImage) {
        if imageView.image !== image {
            imageView.image = image
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if zoomScale <= minimumZoomScale {
            imageView.frame = CGRect(origin: .zero, size: bounds.size)
            contentSize = bounds.size
        }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        imageView
    }

    @objc private func doubleTapped(_ recognizer: UITapGestureRecognizer) {
        if zoomScale > minimumZoomScale {
            setZoomScale(minimumZoomScale, animated: true)
            return
        }
        let point: CGPoint = recognizer.location(in: imageView)
        let width: CGFloat = bounds.width / 2.5
        let height: CGFloat = bounds.height / 2.5
        zoom(to: CGRect(x: point.x - width / 2, y: point.y - height / 2, width: width, height: height), animated: true)
    }
}

struct PreparedFile: Sendable {
    var data: Data
    var name: String
    var mime: String
    var preview: Data?
}

enum AttachmentPreparer {
    static func mime(for type: UTType?, name: String) -> String {
        if let mime = type?.preferredMIMEType {
            return mime.lowercased()
        }
        let ext: String = (name as NSString).pathExtension
        if !ext.isEmpty, let guessed = UTType(filenameExtension: ext)?.preferredMIMEType {
            return guessed.lowercased()
        }
        if let audio = AudioFiles.mime(forName: name) {
            return audio
        }
        if let video = VideoFiles.mime(forName: name) {
            return video
        }
        return "application/octet-stream"
    }

    static func isImage(_ mime: String) -> Bool {
        mime.lowercased().hasPrefix("image/")
    }

    static func prepare(data: Data, name: String, mime: String) -> PreparedFile {
        guard isImage(mime) else {
            return PreparedFile(data: data, name: name, mime: mime, preview: nil)
        }
        let preview: Data? = thumbnail(data, maxPixel: 240)
        let shrunk: PreparedFile = shrink(data: data, name: name, mime: mime)
        return PreparedFile(data: shrunk.data, name: shrunk.name, mime: shrunk.mime, preview: preview)
    }

    static func thumbnail(_ data: Data, maxPixel: Int) -> Data? {
        if let animated = animatedThumbnail(data, maxPixel: maxPixel) {
            return animated
        }
        guard let image = RemoteImageCache.decode(data, maxPixel: maxPixel) else { return nil }
        return image.jpegData(compressionQuality: 0.7)
    }

    static func animatedThumbnail(_ data: Data, maxPixel: Int) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let frames: Int = CGImageSourceGetCount(source)
        guard AnimatedPicture.isAnimated(type: CGImageSourceGetType(source) as String?, frames: frames),
              let first = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (first[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (first[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else { return nil }
        let plan: AnimationPlan = AnimatedPicture.plan(frames: frames, width: width, height: height, maxPixel: maxPixel, budget: AnimatedPicture.tileBudget)
        let delays: [Double] = AnimatedPicture.merged(delays: (0..<frames).map { RemoteImageCache.delay(source, index: $0) }, kept: plan.kept)
        let images: [(CGImage, Double)] = plan.kept.enumerated().compactMap { (offset: Int, index: Int) -> (CGImage, Double)? in
            RemoteImageCache.frame(source, index: index, maxPixel: plan.maxPixel).map { ($0, delays[offset]) }
        }
        guard images.count > 1 else { return nil }
        let output: NSMutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output as CFMutableData, UTType.gif.identifier as CFString, images.count, nil) else { return nil }
        CGImageDestinationSetProperties(destination, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
        for (image, delay) in images {
            CGImageDestinationAddImage(destination, image, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: delay, kCGImagePropertyGIFUnclampedDelayTime: delay]] as CFDictionary)
        }
        guard CGImageDestinationFinalize(destination) else { return nil }
        return output as Data
    }

    static func shrink(data: Data, name: String, mime: String) -> PreparedFile {
        let original = PreparedFile(data: data, name: name, mime: mime, preview: nil)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else {
            return original
        }
        var plan: ImagePlan = ImageShrink.plan(mime: mime, name: name, width: width, height: height, bytes: data.count)
        if plan.format == .original {
            return original
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(plan.width, plan.height),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return original
        }
        var best: PreparedFile? = nil
        for _ in 0..<6 {
            guard let encoded = encode(image, plan: plan) else { break }
            best = PreparedFile(data: encoded, name: plan.name, mime: plan.mime, preview: nil)
            guard let next = ImageShrink.next(after: plan, encodedBytes: encoded.count) else { break }
            plan = next
        }
        return best ?? original
    }

    static func encode(_ image: CGImage, plan: ImagePlan) -> Data? {
        let picture = UIImage(cgImage: image)
        switch plan.format {
        case .png:
            return picture.pngData()
        case .jpeg:
            let size = CGSize(width: image.width, height: image.height)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            return renderer.jpegData(withCompressionQuality: CGFloat(plan.quality)) { (context: UIGraphicsImageRendererContext) in
                UIColor.white.setFill()
                context.fill(CGRect(origin: .zero, size: size))
                picture.draw(in: CGRect(origin: .zero, size: size))
            }
        case .original:
            return nil
        }
    }
}

struct AttachmentTray: View {
    let drafts: [AttachmentDraft]
    let onRemove: (String) -> Void
    let onRetry: (String) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(drafts) { (draft: AttachmentDraft) in
                    AttachmentTile(draft: draft, onRemove: {
                        onRemove(draft.id)
                    }, onRetry: {
                        onRetry(draft.id)
                    })
                }
            }
            .padding(.horizontal, 4)
            .padding(.top, 8)
            .padding(.bottom, 2)
        }
        .scrollClipDisabled()
    }
}

struct AttachmentTile: View {
    static let side: CGFloat = 64

    let draft: AttachmentDraft
    let onRemove: () -> Void
    let onRetry: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        Button {
            if draft.state == .failed {
                onRetry()
            }
        } label: {
            face
                .frame(width: AttachmentTile.side, height: AttachmentTile.side)
                .clipShape(shape)
                .overlay {
                    videoMarks
                }
                .overlay {
                    status
                }
                .overlay {
                    shape.strokeBorder(draft.state == .failed ? Palette.urgent : Palette.glassEdge, lineWidth: draft.state == .failed ? 2 : 0.5)
                }
        }
        .buttonStyle(PressScale(scale: 0.96))
        .overlay(alignment: .topTrailing) {
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Color.white)
                    .frame(width: 22, height: 22)
                    .background(Color.black.opacity(0.62), in: Circle())
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.85), lineWidth: 1.5))
                    .contentShape(Circle().inset(by: -8))
            }
            .buttonStyle(PressScale(scale: 0.9))
            .offset(x: 6, y: -6)
            .accessibilityLabel(Text("Remove \(draft.name)"))
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(AttachmentTile.spoken(draft)))
    }

    @ViewBuilder
    private var face: some View {
        if let data = draft.preview, AnimatedPreview.isAnimated(data) {
            AnimatedPreview(data: data)
        } else if let data = draft.preview, let image = UIImage(data: data) {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
        } else {
            VStack(spacing: 4) {
                Image(systemName: draft.isImage ? "photo" : (draft.isAudio ? "waveform" : (draft.isVideo ? "film" : "doc")))
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Palette.accentText)
                Text(AttachmentTile.ext(draft.name))
                    .font(.crew(.meta).weight(.semibold))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
            .padding(4)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.surface)
        }
    }

    @ViewBuilder
    private var videoMarks: some View {
        if draft.isVideo {
            ZStack {
                if draft.state == .ready {
                    VideoPlayGlyph(side: 26)
                }
                if let duration = draft.duration, draft.state != .compressing, !draft.isProcessing {
                    VideoClockBadge(text: AttachmentText.clock(duration), small: true)
                        .padding(4)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                }
            }
            .allowsHitTesting(false)
        }
    }

    @ViewBuilder
    private var status: some View {
        switch draft.state {
        case .preparing:
            ZStack {
                Color.black.opacity(0.28)
                ProgressView()
                    .tint(Color.white)
            }
        case .compressing:
            ZStack {
                Color.black.opacity(0.4)
                UploadRing(progress: draft.progress)
                    .frame(width: 24, height: 24)
                    .padding(.bottom, 12)
                Text("Compressing…")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Color.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .padding(.horizontal, 3)
                    .padding(.bottom, 4)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            }
        case .uploading where draft.isProcessing:
            ZStack {
                Color.black.opacity(draft.isVideo ? 0.4 : 0.28)
                ProgressView()
                    .tint(Color.white)
                    .padding(.bottom, draft.isVideo ? 12 : 0)
                if draft.isVideo {
                    Text("Processing…")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Color.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .padding(.horizontal, 3)
                        .padding(.bottom, 4)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                }
            }
        case .uploading:
            ZStack {
                Color.black.opacity(0.28)
                UploadRing(progress: draft.progress)
                    .frame(width: 26, height: 26)
            }
        case .failed:
            ZStack {
                Color.black.opacity(0.34)
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(Color.white)
            }
        case .ready:
            EmptyView()
        }
    }

    static func ext(_ name: String) -> String {
        let value: String = (name as NSString).pathExtension.uppercased()
        return value.isEmpty ? "FILE" : value
    }

    static func spoken(_ draft: AttachmentDraft) -> String {
        switch draft.state {
        case .preparing: return "\(draft.name), preparing"
        case .compressing: return "\(draft.name), compressing \(Int((draft.progress * 100).rounded())) percent"
        case .uploading where draft.isProcessing: return "\(draft.name), processing"
        case .uploading: return "\(draft.name), uploading \(Int((draft.progress * 100).rounded())) percent"
        case .ready: return "\(draft.name), ready"
        case .failed: return "\(draft.name), \(draft.error ?? "upload failed"). Tap to retry"
        }
    }
}

struct AnimatedPreview: View {
    let data: Data
    @State private var image: UIImage? = nil

    static func isAnimated(_ data: Data) -> Bool {
        data.starts(with: Array("GIF8".utf8))
    }

    var body: some View {
        ZStack {
            Palette.muted
            if let image {
                AnimatedImageView(image: image)
            }
        }
        .task(id: data) {
            let source: Data = data
            let pixel: Int = Int(AttachmentTile.side * 3)
            image = await Task.detached(priority: .userInitiated) {
                RemoteImageCache.picture(source, maxPixel: pixel, budget: AnimatedPicture.tileBudget)?.image
            }.value
        }
    }
}

struct UploadRing: View {
    let progress: Double

    var body: some View {
        ZStack {
            Circle()
                .stroke(Color.white.opacity(0.35), lineWidth: 3)
            Circle()
                .trim(from: 0, to: CGFloat(max(0.04, min(1, progress))))
                .stroke(Color.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.linear(duration: 0.15), value: progress)
        }
    }
}
