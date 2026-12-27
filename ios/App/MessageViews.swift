import SwiftUI
import UIKit
import CrewKit

struct ChatActions: Equatable {
    let agentId: String
    let agentName: String
    let onJump: (Int) -> Void
    let onOpenImages: ([Attachment], Int) -> Void
    let onToast: (String) -> Void
    let onLoad: (ChatHistorySide) -> Void

    static func == (lhs: ChatActions, rhs: ChatActions) -> Bool {
        lhs.agentId == rhs.agentId && lhs.agentName == rhs.agentName
    }
}

struct TimelineRowView: View, Equatable {
    let item: TimelineItem
    let layout: BubbleLayout
    var tick: TickState? = nil
    let flashed: Bool
    let actions: ChatActions

    static func == (lhs: TimelineRowView, rhs: TimelineRowView) -> Bool {
        lhs.item == rhs.item && lhs.layout == rhs.layout && lhs.tick == rhs.tick && lhs.flashed == rhs.flashed && lhs.actions == rhs.actions
    }

    var body: some View {
        switch item {
        case .day(let pill):
            DaySeparator(label: pill.label)
        case .message(let message):
            ChatMessageRow(message: message, layout: layout, tick: tick, actions: actions)
                .background {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(Palette.flash.opacity(flashed ? 1 : 0))
                        .padding(.horizontal, 6)
                        .padding(.vertical, -3)
                }
                .animation(flashed ? nil : .easeOut(duration: 0.6), value: flashed)
        case .pending(let pending):
            PendingBubble(item: pending, layout: layout, actions: actions)
        case .typing:
            TypingRow(agentId: actions.agentId, agentName: actions.agentName)
        }
    }

    static func gap(_ item: TimelineItem, layout: BubbleLayout) -> CGFloat {
        switch item {
        case .day:
            return 16
        case .typing:
            return Spacing.bubbleGroupGap
        case .pending:
            return layout.groupStart ? Spacing.bubbleGroupGap : Spacing.bubbleGap
        case .message(let message):
            if layout.side != nil {
                return layout.groupStart ? Spacing.bubbleGroupGap : Spacing.bubbleGap
            }
            if message.kind == .notice || message.role == .system {
                return 14
            }
            return Spacing.bubbleGroupGap
        }
    }

    static func sideInset(_ item: TimelineItem) -> CGFloat {
        switch item {
        case .message(let message):
            if message.kind == .question || message.kind == .secret {
                return Metrics.cardSideInset
            }
            return Spacing.gutter
        default:
            return Spacing.gutter
        }
    }
}

struct ChatMessageRow: View {
    let message: Message
    let layout: BubbleLayout
    var tick: TickState? = nil
    let actions: ChatActions

    var body: some View {
        if message.kind == .notice || message.role == .system {
            ChatNotice(message: message)
        } else if message.kind == .question, let card = message.question {
            ChatQuestionCard(message: message, card: card, agentName: actions.agentName)
                .macCardWidth()
        } else if message.kind == .secret, let secret = message.secret {
            SecretCardView(message: message, secret: secret, agentName: actions.agentName)
                .macCardWidth()
        } else if message.kind == .call {
            ChatCallRow(message: message, agentName: actions.agentName)
        } else {
            ChatTextBubble(message: message, layout: layout, tick: tick, actions: actions)
        }
    }
}

struct DaySeparator: View {
    let label: String

    var body: some View {
        Text(label)
            .font(.crew(.caption).weight(.semibold))
            .foregroundStyle(Palette.text2)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(Palette.muted.opacity(0.7), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            .macCentered()
            .accessibilityAddTraits(.isHeader)
    }
}

struct UnreadDividerRow: View {
    var body: some View {
        Text("Unread messages")
            .font(.crew(.footnoteEmphasized))
            .foregroundStyle(Palette.accentText)
            .macTrailShift(0.5)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 5)
            .background(Palette.unreadDivider)
            .accessibilityAddTraits(.isHeader)
    }
}

struct BubbleShape: Shape {
    var mine: Bool
    var tail: Bool
    var radius: CGFloat = Radius.bubble

    func path(in rect: CGRect) -> Path {
        let r: CGFloat = max(0, min(radius, rect.height / 2, rect.width / 2))
        guard tail else {
            return RoundedRectangle(cornerRadius: r, style: .continuous).path(in: rect)
        }
        let corner: CGFloat = min(Radius.bubbleCorner, r)
        return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: mine ? r : corner, bottomTrailingRadius: mine ? corner : r, topTrailingRadius: r, style: .continuous).path(in: rect)
    }
}

struct BubbleModel: Hashable {
    var mine: Bool
    var tail: Bool
    var text: String
    var markdown: Bool
    var voice: Bool
    var voiceStatus: String?
    var reply: ReplyRef?
    var attachments: [Attachment]
    var time: String
    var tick: TickState?
    var seed: String
    var transcriptOpen: Bool = false

    var images: [Attachment] { attachments.filter(\.isInlineImage) }
    var videos: [Attachment] { attachments.filter(\.isPlayableVideo) }
    var files: [Attachment] { attachments.filter { !$0.isInlineImage && !$0.isPlayableVideo } }
    var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var fill: Color { mine ? Palette.me : Palette.agent }
    var metaColor: Color { mine ? Palette.metaMe : Palette.text3 }
}

struct BubbleMeta: View {
    let time: String
    let tick: TickState?
    var color: Color = Palette.text3
    var tickTint: Color = Palette.tick
    var readTint: Color = Palette.read

    var body: some View {
        HStack(spacing: 3) {
            Text(time)
                .font(.crew(.meta))
                .monospacedDigit()
                .foregroundStyle(color)
            if let tick {
                TickView(state: tick, tint: tickTint, readTint: readTint)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .combine)
    }

    static func placeholderText(time: String, tick: Bool) -> String {
        let pad: String = tick ? "\u{2007}\u{2007}\u{2007}\u{2007}" : ""
        return " \u{2007}" + pad + time
    }

    static func placeholder(time: String, tick: Bool) -> Text {
        Text(verbatim: placeholderText(time: time, tick: tick))
            .font(.crew(.meta))
            .monospacedDigit()
            .foregroundStyle(Color.clear)
    }
}

struct BubbleBody: View {
    let model: BubbleModel
    let agentName: String
    let onJump: (Int) -> Void
    let onOpenImages: ([Attachment], Int) -> Void
    var onToggleTranscript: (() -> Void)? = nil
    @State private var transcriptSize: CGSize = .zero
    @State private var lineSize: CGSize = .zero

    private var transcriptLong: Bool {
        model.voice && model.hasText && lineSize.width > 0 && transcriptSize.width > lineSize.width + 0.5
    }

    private var metaOnMedia: Bool {
        (!model.images.isEmpty || !model.videos.isEmpty) && !model.hasText && model.files.isEmpty && !model.voice && model.videos.allSatisfy { $0.transcript == nil }
    }

    private var metaOnImage: Bool {
        metaOnMedia && model.videos.isEmpty
    }

    private var metaOnVideo: Bool {
        metaOnMedia && !model.videos.isEmpty
    }

    private var noMedia: Bool {
        model.images.isEmpty && model.videos.isEmpty && model.files.isEmpty && !model.voice
    }

    private var onlyText: Bool {
        model.hasText && noMedia
    }

    private var plain: Bool {
        model.reply == nil && noMedia
    }

    var body: some View {
        let images: [Attachment] = model.images
        let videos: [Attachment] = model.videos
        BubbleStack(fill: fixedWidth != nil, photos: !images.isEmpty || !videos.isEmpty) {
            if let reply = model.reply {
                QuoteBlock(reply: reply, agentName: agentName) {
                    onJump(reply.id)
                }
                .padding(.horizontal, 8)
                .padding(.top, 8)
                .padding(.bottom, onlyText ? 0 : 2)
            }
            if !images.isEmpty {
                imageSection(images)
            }
            if !videos.isEmpty {
                videoSection(videos, after: !images.isEmpty)
            }
            if model.voice {
                VoiceHead(seed: model.seed, mine: model.mine, open: transcriptLong ? model.transcriptOpen : nil)
                    .padding(.leading, 8)
                    .padding(.trailing, 12)
                    .padding(.top, 8)
            }
            if !model.files.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(model.files) { (file: Attachment) in
                        FileAttachmentRow(file: file, mine: model.mine)
                    }
                }
                .padding(.horizontal, 6)
                .padding(.top, 6)
            }
            if !metaOnMedia {
                textSection
            }
        }
        .frame(width: fixedWidth, alignment: .leading)
        .background {
            BubbleShape(mine: model.mine, tail: model.tail)
                .fill(model.fill)
        }
        .modifier(TranscriptToggle(action: model.voice ? onToggleTranscript : nil, enabled: transcriptLong))
    }

    static func parse(_ text: String) -> [MarkdownBlock] {
        #if CREW_PERF
        let started: CFTimeInterval = CACurrentMediaTime()
        defer { SwitchProbe.shared.spend("markdown", since: started) }
        #endif
        return TextCache.shared.blocks(text)
    }

    private var fixedWidth: CGFloat? {
        if model.voice {
            return 262
        }
        return nil
    }

    private func imageSection(_ images: [Attachment]) -> some View {
        BubbleImages(images: images, onOpen: { index in
            onOpenImages(images, index)
        })
        .padding(3)
        .overlay(alignment: .bottomTrailing) {
            if metaOnImage {
                BubbleMeta(time: model.time, tick: model.tick, color: Color.white, tickTint: Color.white, readTint: Color.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.black.opacity(0.38), in: Capsule())
                    .padding(.trailing, 10)
                    .padding(.bottom, 9)
            }
        }
        .layoutValue(key: BubbleFillsWidth.self, value: true)
    }

    private func videoSection(_ videos: [Attachment], after images: Bool) -> some View {
        BubbleVideos(videos: videos)
            .padding(.horizontal, 3)
            .padding(.top, images ? 0 : 3)
            .padding(.bottom, 3)
            .overlay(alignment: .bottomTrailing) {
                if metaOnVideo {
                    BubbleMeta(time: model.time, tick: model.tick, color: Color.white, tickTint: Color.white, readTint: Color.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Color.black.opacity(0.38), in: Capsule())
                        .padding(.trailing, 10)
                        .padding(.bottom, 9)
                }
            }
            .layoutValue(key: BubbleFillsWidth.self, value: true)
    }

    @ViewBuilder
    private var textSection: some View {
        let trailer: Text = BubbleMeta.placeholder(time: model.time, tick: model.tick != nil)
        Group {
            if model.voice {
                voiceText(trailer: trailer)
            } else if !model.hasText {
                Color.clear
                    .frame(width: 44, height: 14)
            } else {
                richText(trailer: trailer)
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, plain ? 7 : 5)
        .padding(.bottom, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottomTrailing) {
            BubbleMeta(time: model.time, tick: model.tick, color: model.metaColor)
                .padding(.trailing, 11)
                .padding(.bottom, 5)
        }
    }

    #if CREW_PERF
    static let selectable: Bool = !UserDefaults.standard.bool(forKey: "crewPerfPlainText")
    #else
    static let selectable: Bool = true
    #endif

    @ViewBuilder
    private func richText(trailer: Text) -> some View {
        #if targetEnvironment(macCatalyst)
        if BubbleBody.selectable {
            SelectableBubbleText(text: model.text, markdown: model.markdown, owner: model.seed, meta: BubbleMeta.placeholderText(time: model.time, tick: model.tick != nil))
        } else {
            swiftText(trailer: trailer)
        }
        #else
        swiftText(trailer: trailer)
        #endif
    }

    @ViewBuilder
    private func swiftText(trailer: Text) -> some View {
        if model.markdown {
            markdownText(trailer: trailer)
        } else {
            Text("\(Text(RichText.linkified(model.text)))\(trailer)")
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func voiceText(trailer: Text) -> some View {
        if model.hasText {
            let quoted: String = "«" + model.text + "»"
            Group {
                if model.transcriptOpen {
                    FoundText(text: AttributedString(quoted), trailer: trailer)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    HStack(alignment: .lastTextBaseline, spacing: 0) {
                        FoundText(text: AttributedString(quoted))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        trailer
                            .fixedSize()
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(alignment: .leading) {
                Text("\(Text(verbatim: quoted))\(trailer)")
                    .lineLimit(1)
                    .fixedSize()
                    .background(BubbleSizeReader(size: $transcriptSize))
                    .opacity(0)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            .background(BubbleSizeReader(size: $lineSize))
            .font(.crew(.subheadline))
            .foregroundStyle(Palette.text2)
            .padding(.leading, 2)
        } else {
            Text("\(Text(verbatim: model.voiceStatus ?? "Voice message"))\(trailer)")
                .font(.crew(.subheadline))
                .foregroundStyle(Palette.text3)
                .padding(.leading, 2)
        }
    }

    @ViewBuilder
    private func markdownText(trailer: Text) -> some View {
        let blocks: [MarkdownBlock] = BubbleBody.parse(model.text)
        if MarkdownView.takesTrailer(blocks) {
            MarkdownView(blocks: blocks, trailer: trailer)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
        } else {
            VStack(alignment: .leading, spacing: 2) {
                MarkdownView(blocks: blocks)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                Color.clear
                    .frame(width: 44, height: 13)
            }
        }
    }
}

struct BubbleFillsWidth: LayoutValueKey {
    static let defaultValue: Bool = false
}

struct BubbleStack: Layout {
    var fill: Bool = false
    var photos: Bool = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = contentWidth(proposal: proposal, subviews: subviews)
        var height: CGFloat = 0
        for subview in subviews {
            height += subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        }
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y: CGFloat = bounds.minY
        for subview in subviews {
            let height: CGFloat = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil)).height
            subview.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: height))
            y += height
        }
    }

    private func contentWidth(proposal: ProposedViewSize, subviews: Subviews) -> CGFloat {
        let limit: CGFloat = proposal.width ?? .infinity
        if fill, limit.isFinite {
            return limit
        }
        var widest: CGFloat = 0
        for subview in subviews where !subview[BubbleFillsWidth.self] {
            let ideal: CGFloat = subview.sizeThatFits(.unspecified).width
            widest = max(widest, min(ideal, limit))
        }
        let content: CGFloat = min(limit, widest.rounded(.up))
        guard photos else { return content }
        return CGFloat(PhotoLayout.bubbleWidth(content: Double(content), limit: Double(limit)))
    }
}

struct TranscriptToggle: ViewModifier {
    let action: (() -> Void)?
    let enabled: Bool

    func body(content: Content) -> some View {
        if let action {
            content
                .contentShape(Rectangle())
                .gesture(TapGesture().onEnded { action() }, including: enabled ? .all : .subviews)
        } else {
            content
        }
    }
}

final class BubbleSizeBox {
    var size: CGSize = .zero
}

struct BubbleSizeProbe: View {
    let box: BubbleSizeBox

    var body: some View {
        GeometryReader { (proxy: GeometryProxy) in
            Color.clear
                .onAppear {
                    box.size = proxy.size
                }
                .onChange(of: proxy.size) { _, newValue in
                    box.size = newValue
                }
        }
    }
}

struct BubbleMenuPreview: View {
    let box: BubbleSizeBox
    let bubble: BubbleModel
    let agentName: String

    var body: some View {
        BubbleBody(model: bubble, agentName: agentName, onJump: { _ in }, onOpenImages: { _, _ in })
            .frame(width: box.size.width > 0 ? box.size.width : nil)
            .padding(8)
            .background(Palette.canvas)
    }
}

struct BubbleSizeReader: View {
    @Binding var size: CGSize

    var body: some View {
        GeometryReader { (proxy: GeometryProxy) in
            Color.clear
                .onAppear {
                    size = proxy.size
                }
                .onChange(of: proxy.size) { _, newValue in
                    size = newValue
                }
        }
    }
}

struct ChatTextBubble: View {
    let message: Message
    let layout: BubbleLayout
    var tick: TickState? = nil
    let actions: ChatActions
    @Environment(CrewModel.self) private var model
    @State private var size: BubbleSizeBox = BubbleSizeBox()
    @State private var selecting: Bool = false
    @State private var unfolded: Bool? = nil
    @Environment(\.chatFind) private var find: ChatFind?

    private var found: Bool { message.isVoice && find?.current == true }
    private var transcriptOpen: Bool { unfolded ?? found }
    private var mine: Bool { message.role == .andrei }
    private var text: String { message.text ?? "" }

    var body: some View {
        let bubble: BubbleModel = bubbleModel
        let replyable: Bool = TextCache.shared.canReply(message)
        HStack(spacing: 0) {
            if mine {
                Spacer(minLength: Spacing.bubbleSideInset)
            }
            BubbleBody(model: bubble, agentName: actions.agentName, onJump: actions.onJump, onOpenImages: actions.onOpenImages, onToggleTranscript: toggleTranscript)
                .background(BubbleSizeProbe(box: size))
                .contentShape(.contextMenuPreview, BubbleShape(mine: mine, tail: layout.tail))
                .contextMenu {
                    menuItems(replyable: replyable)
                } preview: {
                    BubbleMenuPreview(box: size, bubble: bubble, agentName: actions.agentName)
                        .environment(model)
                }
                .macBubbleWidth(mine: mine)
            if !mine {
                Spacer(minLength: Spacing.bubbleSideInset)
            }
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
        .modifier(DoubleTapToReply(enabled: replyable) {
            model.setReply(message)
        })
        .modifier(SwipeToReply(enabled: replyable) {
            model.setReply(message)
        })
        .sheet(isPresented: $selecting) {
            SelectTextSheet(text: copyText, markdown: bubble.markdown && !text.isEmpty)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAction(named: "Reply") {
            model.setReply(message)
        }
        .onChange(of: found, initial: true) { _, now in
            if now {
                unfolded = true
            }
        }
    }

    private var bubbleModel: BubbleModel {
        #if CREW_PERF
        SwitchProbe.shared.note("bubble")
        #endif
        return BubbleModel(
            mine: mine,
            tail: layout.tail,
            text: text,
            markdown: !mine && !message.isVoice,
            voice: message.isVoice,
            voiceStatus: nil,
            reply: message.replyTo,
            attachments: message.attachments,
            time: TimeText.clock(message.createdDate),
            tick: mine ? tick : nil,
            seed: String(message.id),
            transcriptOpen: transcriptOpen
        )
    }

    private func toggleTranscript() {
        withAnimation(.snappy(duration: 0.25)) {
            unfolded = !transcriptOpen
        }
    }

    private var copyText: String {
        if !text.isEmpty { return text }
        return AttachmentText.summary(message.attachments)
    }

    @ViewBuilder
    private func menuItems(replyable: Bool) -> some View {
        if replyable {
            Button {
                model.setReply(message)
            } label: {
                Label("Reply", systemImage: "arrowshape.turn.up.left")
            }
        }
        if !text.isEmpty {
            Button {
                UIPasteboard.general.string = CrewTextView.selection(owner: String(message.id)) ?? text
            } label: {
                Label("Copy", systemImage: "doc.on.doc")
            }
            Button {
                selecting = true
            } label: {
                Label("Select Text", systemImage: "character.cursor.ibeam")
            }
        }
        let videos: [Attachment] = message.attachments.filter(\.isPlayableVideo)
        ForEach(videos) { (file: Attachment) in
            Button {
                VideoShare.share(file, model: model, onToast: actions.onToast)
            } label: {
                Label(videos.count > 1 ? "Share \(file.name)" : "Share Video", systemImage: "film")
            }
        }
        Divider()
        ShareLink(item: copyText) {
            Label("Share…", systemImage: "square.and.arrow.up")
        }
    }
}

struct PendingBubble: View {
    let item: OutboxItem
    let layout: BubbleLayout
    let actions: ChatActions
    @Environment(CrewModel.self) private var model
    @State private var size: BubbleSizeBox = BubbleSizeBox()
    @State private var selecting: Bool = false

    var body: some View {
        let bubble: BubbleModel = bubbleModel
        VStack(alignment: .trailing, spacing: 4) {
            HStack(spacing: 0) {
                Spacer(minLength: Spacing.bubbleSideInset)
                BubbleBody(model: bubble, agentName: actions.agentName, onJump: actions.onJump, onOpenImages: actions.onOpenImages)
                    .background(BubbleSizeProbe(box: size))
                    .opacity(item.failed ? 1 : 0.94)
                    .contentShape(.contextMenuPreview, BubbleShape(mine: true, tail: layout.tail))
                    .contextMenu {
                        menuItems
                    } preview: {
                        BubbleMenuPreview(box: size, bubble: bubble, agentName: actions.agentName)
                            .environment(model)
                    }
                    .macBubbleWidth(mine: true)
            }
            if item.failed {
                failedLine
            } else if let status = model.shareStatus(item.clientId) {
                waitingLine(status)
            }
        }
        .sheet(isPresented: $selecting) {
            SelectTextSheet(text: item.text, markdown: false)
        }
        .onChange(of: item.failed) { _, failed in
            if failed {
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
        }
    }

    private var bubbleModel: BubbleModel {
        let voice: Bool = item.kind == .voice
        let online: Bool = model.state.connection == .open
        let status: String? = voice ? PendingBubble.voiceStatus(item, online: online) : nil
        return BubbleModel(
            mine: true,
            tail: layout.tail,
            text: voice ? "" : item.text,
            markdown: false,
            voice: voice,
            voiceStatus: status,
            reply: item.replyTo,
            attachments: item.attachments,
            time: TimeText.clock(item.createdAt),
            tick: item.tick,
            seed: item.clientId
        )
    }

    static func voiceStatus(_ item: OutboxItem, online: Bool) -> String {
        if item.failed { return "Voice message" }
        if item.ackedAt != nil { return "Recognizing…" }
        if item.sentAt == nil && !online { return "Waiting for connection…" }
        return "Sending…"
    }

    private var failedLine: some View {
        HStack(spacing: 0) {
            Text(verbatim: PendingBubble.failedText(item) + " · ")
                .foregroundStyle(Palette.urgentText)
            Button("Retry") {
                model.retry(item.clientId)
            }
            .font(.crew(.caption).weight(.semibold))
            .foregroundStyle(Palette.accentText)
            Text(verbatim: " · ")
                .foregroundStyle(Palette.urgentText)
            Button("Delete") {
                model.discard(item.clientId)
            }
            .foregroundStyle(Palette.text2)
        }
        .font(.crew(.caption))
        .buttonStyle(.plain)
        .padding(.trailing, 4)
        .accessibilityElement(children: .contain)
    }

    private func waitingLine(_ status: String) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: status + " · ")
                .monospacedDigit()
            Button("Delete") {
                model.discard(item.clientId)
            }
        }
        .font(.crew(.caption))
        .foregroundStyle(Palette.text2)
        .buttonStyle(.plain)
        .padding(.trailing, 4)
        .accessibilityElement(children: .contain)
    }

    static func failedText(_ item: OutboxItem) -> String {
        if let error = item.error, !error.isEmpty { return "Not delivered: \(error)" }
        return "Not delivered"
    }

    @ViewBuilder
    private var menuItems: some View {
        if item.failed {
            Button {
                model.retry(item.clientId)
            } label: {
                Label("Retry", systemImage: "arrow.clockwise")
            }
        }
        if !item.text.isEmpty {
            Button {
                UIPasteboard.general.string = CrewTextView.selection(owner: item.clientId) ?? item.text
            } label: {
                Label("Copy", systemImage: "doc.on.doc")
            }
            Button {
                selecting = true
            } label: {
                Label("Select Text", systemImage: "character.cursor.ibeam")
            }
        }
        if item.failed || model.shareStatus(item.clientId) != nil {
            Divider()
            Button(role: .destructive) {
                model.discard(item.clientId)
            } label: {
                Label("Delete", systemImage: "trash")
            }
        }
    }
}

struct SwipeTrack: Equatable {
    var horizontal: Bool? = nil
    var offset: CGFloat = 0
    var armed: Bool = false
}

struct SwipeToReply: ViewModifier {
    static let threshold: CGFloat = 56
    static let limit: CGFloat = 88
    static let edgeGuard: CGFloat = 28

    let enabled: Bool
    let onReply: () -> Void
    @GestureState(resetTransaction: Transaction(animation: .spring(response: 0.3, dampingFraction: 0.78))) private var track: SwipeTrack = SwipeTrack()
    @State private var pan: SwipeTrack = SwipeTrack()

    func body(content: Content) -> some View {
        let shown: SwipeTrack = track.offset != 0 ? track : pan
        return recognized(
            content
                .offset(x: shown.offset)
                .overlay(alignment: shown.offset < 0 ? .trailing : .leading) {
                    if shown.offset != 0 {
                        SwipeHint(progress: min(1, abs(shown.offset) / SwipeToReply.threshold), armed: shown.armed)
                            .padding(.horizontal, 6)
                            .allowsHitTesting(false)
                    }
                }
        )
    }

    @ViewBuilder
    private func recognized(_ view: some View) -> some View {
        #if targetEnvironment(macCatalyst)
        view
        #else
        if #available(iOS 18, *) {
            view.gesture(SwipeReplyPan(enabled: enabled, onChange: moved, onEnd: ended))
        } else {
            view.simultaneousGesture(drag, including: enabled ? .all : .subviews)
        }
        #endif
    }

    private func moved(_ dx: CGFloat) {
        let armed: Bool = abs(dx) >= SwipeToReply.threshold
        if armed && !pan.armed {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        pan = SwipeTrack(horizontal: true, offset: SwipeToReply.resisted(dx), armed: armed)
    }

    private func ended(_ dx: CGFloat) {
        if abs(dx) >= SwipeToReply.threshold {
            onReply()
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.78)) {
            pan = SwipeTrack()
        }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 14, coordinateSpace: .global)
            .updating($track) { value, state, _ in
                if state.horizontal == nil {
                    let dx: CGFloat = abs(value.translation.width)
                    let dy: CGFloat = abs(value.translation.height)
                    state.horizontal = value.startLocation.x > SwipeToReply.edgeGuard && dx > dy * 1.4
                }
                guard state.horizontal == true else { return }
                let dx: CGFloat = value.translation.width
                state.offset = SwipeToReply.resisted(dx)
                let armed: Bool = abs(dx) >= SwipeToReply.threshold
                if armed && !state.armed {
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                }
                state.armed = armed
            }
            .onEnded { (value: DragGesture.Value) in
                let dx: CGFloat = value.translation.width
                let dy: CGFloat = value.translation.height
                guard value.startLocation.x > SwipeToReply.edgeGuard, abs(dx) > abs(dy) * 1.4, abs(dx) >= SwipeToReply.threshold else { return }
                onReply()
            }
    }

    static func resisted(_ dx: CGFloat) -> CGFloat {
        let sign: CGFloat = dx < 0 ? -1 : 1
        let distance: CGFloat = abs(dx)
        if distance <= threshold { return dx }
        let extra: CGFloat = distance - threshold
        let damping: CGFloat = 1 / (1 + extra / 60)
        let room: CGFloat = limit - threshold
        let eased: CGFloat = threshold + room * (1 - damping)
        return sign * eased
    }
}

final class SwipeReplyRecognizer: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        let moved: CGPoint = translation(in: nil)
        let speed: CGPoint = velocity(in: nil)
        let startX: CGFloat = location(in: nil).x - moved.x
        guard startX > SwipeToReply.edgeGuard else { return false }
        if abs(moved.x) + abs(moved.y) > 1 {
            return abs(moved.x) > abs(moved.y) * 1.4
        }
        return abs(speed.x) > abs(speed.y) * 1.4
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        otherGestureRecognizer.view is UIScrollView
    }
}

@available(iOS 18.0, *)
struct SwipeReplyPan: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let onChange: (CGFloat) -> Void
    let onEnd: (CGFloat) -> Void

    func makeUIGestureRecognizer(context: Context) -> SwipeReplyRecognizer {
        let recognizer: SwipeReplyRecognizer = SwipeReplyRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = recognizer
        recognizer.isEnabled = enabled
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: SwipeReplyRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: SwipeReplyRecognizer, context: Context) {
        switch recognizer.state {
        case .began, .changed:
            onChange(recognizer.translation(in: nil).x)
        case .ended:
            onEnd(recognizer.translation(in: nil).x)
        case .cancelled, .failed:
            onEnd(0)
        default:
            break
        }
    }
}

struct DoubleTapToReply: ViewModifier {
    let enabled: Bool
    let onReply: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.gesture(DoubleTapReplyGesture(enabled: enabled, onReply: onReply))
        } else {
            content.simultaneousGesture(TapGesture(count: 2).onEnded { onReply() }, including: enabled ? .all : .subviews)
        }
    }
}

final class DoubleTapReplyRecognizer: UITapGestureRecognizer, UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var view: UIView? = touch.view
        while let current = view, current !== gestureRecognizer.view {
            if current is CrewTextView || current is CrewTextHost { return false }
            view = current.superview
        }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        otherGestureRecognizer.view is UIScrollView
    }
}

@available(iOS 18.0, *)
struct DoubleTapReplyGesture: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let onReply: () -> Void

    func makeUIGestureRecognizer(context: Context) -> DoubleTapReplyRecognizer {
        let recognizer: DoubleTapReplyRecognizer = DoubleTapReplyRecognizer()
        recognizer.numberOfTapsRequired = 2
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesEnded = false
        recognizer.delegate = recognizer
        recognizer.isEnabled = enabled
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: DoubleTapReplyRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: DoubleTapReplyRecognizer, context: Context) {
        if recognizer.state == .ended {
            onReply()
        }
    }
}

struct SwipeHint: View {
    let progress: CGFloat
    let armed: Bool

    var body: some View {
        Image(systemName: "arrowshape.turn.up.left.fill")
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(armed ? Palette.onAccent : Palette.text2)
            .frame(width: 32, height: 32)
            .background(armed ? Palette.accent : Palette.muted, in: Circle())
            .scaleEffect(0.6 + 0.4 * progress)
            .opacity(Double(progress))
            .animation(.easeOut(duration: 0.16), value: armed)
    }
}

struct QuoteBlock: View {
    let reply: ReplyRef
    let agentName: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Text(reply.author(agentName: agentName))
                    .font(.crew(.footnoteEmphasized))
                    .foregroundStyle(Palette.accentText)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(reply.text)
                        .font(.crew(.subheadline))
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 11)
            .padding(.trailing, 9)
            .padding(.top, 4)
            .padding(.bottom, 5)
            .background(Palette.quote, in: RoundedRectangle(cornerRadius: Radius.quote, style: .continuous))
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: Radius.quote, bottomLeadingRadius: Radius.quote, bottomTrailingRadius: 0, topTrailingRadius: 0, style: .continuous)
                    .fill(Palette.accentText)
                    .frame(width: 3)
            }
            .clipShape(RoundedRectangle(cornerRadius: Radius.quote, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(Text("Quote from \(reply.author(agentName: agentName)): \(reply.text)"))
        .accessibilityHint("Shows the original message")
    }
}

struct VoiceHead: View {
    let seed: String
    var mine: Bool = true
    var open: Bool? = nil

    var body: some View {
        let heights: [Int] = VoiceWave.heights(seed: seed, count: 30)
        HStack(spacing: 9) {
            Image(systemName: "mic.fill")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Palette.onAccent)
                .frame(width: 36, height: 36)
                .background(Palette.accent, in: RoundedRectangle(cornerRadius: Radius.voice, style: .continuous))
            HStack(alignment: .center, spacing: 2) {
                ForEach(Array(heights.enumerated()), id: \.offset) { bar in
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(mine ? Palette.wave : Palette.text3.opacity(0.6))
                        .frame(width: 3, height: CGFloat(min(26, bar.element)))
                }
            }
            .frame(height: 28)
            .frame(maxWidth: .infinity, alignment: .leading)
            .clipped()
            if let open {
                Image(systemName: "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.text3)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Voice message")
    }
}

struct ChatNotice: View {
    let message: Message
    @Environment(\.openURL) private var openURL

    private var request: T3Request? { message.t3Request }
    private var link: URL? { AgentPanelModel.safeURL(request?.link) }

    var body: some View {
        if request != nil {
            t3Notice
        } else {
            plainNotice
        }
    }

    private var plainNotice: some View {
        ChatNotice.styled(message.text ?? "")
            .font(.crew(.footnote))
            .foregroundStyle(Palette.text2)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .background(Palette.muted.opacity(0.55), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 32)
            .macCentered()
    }

    private var t3Notice: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12, weight: .semibold))
            Text(RichText.linkified(message.text ?? ""))
                .font(.crew(.footnote))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            if let link {
                Button {
                    openURL(link)
                } label: {
                    Text("Open in T3")
                        .font(.crew(.footnoteEmphasized))
                        .foregroundStyle(Palette.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
                }
                .buttonStyle(PressScale())
            }
        }
        .foregroundStyle(Palette.waitText)
        .padding(.leading, 12)
        .padding(.trailing, link == nil ? 12 : 6)
        .padding(.vertical, 6)
        .background(Palette.waitSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 20)
        .macCentered()
    }

    static func styled(_ text: String) -> Text {
        guard let range = text.range(of: " · ") else {
            return Text(RichText.linkified(text))
        }
        let head: String = String(text[text.startIndex..<range.lowerBound])
        let tail: String = String(text[range.lowerBound...])
        return Text("\(Text(verbatim: head).fontWeight(.semibold))\(Text(RichText.linkified(tail)))")
    }
}

struct ChatCallRow: View {
    let message: Message
    let agentName: String
    @Environment(CrewModel.self) private var model
    @Environment(\.chatFind) private var find: ChatFind?
    @State private var unfolded: Bool? = nil

    private var found: Bool { find?.current == true }

    private var open: Binding<Bool> {
        Binding(get: { unfolded ?? found }, set: { unfolded = $0 })
    }

    var body: some View {
        content
            .onChange(of: found, initial: true) { _, now in
                if now {
                    unfolded = true
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        if let row = model.state.callRow(for: message, agentName: agentName, now: Date(), calendar: Calendar.current) {
            if row.live {
                TimelineView(.periodic(from: Date(), by: 1)) { context in
                    CallRowContent(row: model.state.callRow(for: message, agentName: agentName, now: context.date, calendar: Calendar.current) ?? row, agentName: agentName, expanded: open)
                }
            } else {
                CallRowContent(row: row, agentName: agentName, expanded: open)
            }
        }
    }
}

struct CallRowContent: View {
    let row: CallRowModel
    let agentName: String
    @Binding var expanded: Bool

    private var icon: String {
        switch row.icon {
        case .live: return "phone.fill"
        case .outgoing: return "phone.arrow.up.right.fill"
        case .incoming: return "phone.arrow.down.left.fill"
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            if row.mine {
                Spacer(minLength: 40)
            }
            card
                .macBubbleWidth(mine: row.mine)
            if !row.mine {
                Spacer(minLength: 40)
            }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if row.expandable {
                    withAnimation(.snappy(duration: 0.25)) {
                        expanded.toggle()
                    }
                }
            } label: {
                head
            }
            .buttonStyle(.plain)
            .allowsHitTesting(row.expandable)
            .accessibilityAddTraits(row.expandable ? .isButton : [])
            if expanded {
                transcript
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .background(row.mine ? Palette.me : Palette.agent, in: RoundedRectangle(cornerRadius: Radius.bubble, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: Radius.bubble, style: .continuous))
    }

    private var head: some View {
        HStack(spacing: 11) {
            Image(systemName: icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(row.bad ? Palette.urgentText : Palette.workText)
                .frame(width: 36, height: 36)
                .background(row.bad ? Palette.urgentSoft : Palette.workSoft, in: Circle())
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title)
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                Text(row.subtitle)
                    .font(.crew(.caption))
                    .monospacedDigit()
                    .foregroundStyle(row.live ? Palette.workText : Palette.text2)
                    .lineLimit(1)
                    .frame(maxWidth: 220, alignment: .leading)
            }
            if row.expandable {
                Image(systemName: "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.text3)
                    .rotationEffect(.degrees(expanded ? 180 : 0))
                    .padding(.leading, 2)
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 14)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }

    private var transcript: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let reason = row.call.reason, !reason.isEmpty {
                FoundText(text: RichText.piece("Reason: ", font: Font.crew(.footnote).weight(.semibold)) + RichText.piece(reason), within: NSRange(location: 8, length: (reason as NSString).length))
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(row.call.transcript.enumerated()), id: \.offset) { line in
                VStack(alignment: .leading, spacing: 1) {
                    Text(row.speaker(line.element, agentName: agentName))
                        .textRole(.tag)
                        .foregroundStyle(Palette.text3)
                    FoundText(text: AttributedString(line.element.text))
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 55)
        .padding(.trailing, 16)
        .padding(.top, 2)
        .padding(.bottom, 14)
        .textSelection(.enabled)
    }
}

struct TypingRow: View {
    let agentId: String
    let agentName: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        let kind: ActivityKind? = model.state.typingActivity(agentId: agentId)
        HStack(spacing: 8) {
            TypingDots(color: Palette.text3, size: 7, spacing: 4)
                .padding(.horizontal, 14)
                .padding(.vertical, 14)
                .background {
                    BubbleShape(mine: false, tail: true)
                        .fill(Palette.agent)
                }
            if let kind {
                ActivityTag(kind: kind)
                    .id(kind.rawValue)
                    .transition(.opacity)
            }
            Spacer(minLength: 0)
        }
        .animation(.easeOut(duration: 0.2), value: kind)
        .transition(.scale(scale: 0.7, anchor: .bottomLeading).combined(with: .opacity))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(TypingRow.spoken(label: kind?.label, agentName: agentName)))
    }
}

extension TypingRow {
    static func spoken(label: String?, agentName: String) -> String {
        guard let label else { return agentName + " is working on it" }
        return agentName + ": " + label
    }
}

struct SelectTextSheet: View {
    let text: String
    var markdown: Bool = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SelectableTextView(text: BubbleText.sheet(text, markdown: markdown))
                .background(Palette.canvas.ignoresSafeArea())
                .navigationTitle("Select Text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            dismiss()
                        }
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .sheetSize(.document)
    }
}

struct SelectableTextView: UIViewRepresentable {
    let text: NSAttributedString

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
        view.linkTextAttributes = [.foregroundColor: PaletteUI.accentText, .underlineStyle: NSUnderlineStyle.single.rawValue]
        view.delegate = context.coordinator
        view.attributedText = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if !view.attributedText.isEqual(to: text) {
            view.attributedText = text
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content, ServerFileLink.parse(url) != nil else { return defaultAction }
            return nil
        }
    }
}
