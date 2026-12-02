import SwiftUI
import UIKit
import CrewKit

struct TimelineRowView: View {
    let item: TimelineItem
    let agentName: String
    let flashed: Bool
    let onJump: (Int) -> Void

    var body: some View {
        switch item {
        case .day(let pill):
            DayPillView(label: pill.label)
        case .message(let message):
            ChatMessageRow(message: message, agentName: agentName, onJump: onJump)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Palette.accent.opacity(flashed ? 0.14 : 0))
                        .padding(-4)
                )
                .animation(flashed ? nil : .easeOut(duration: 0.6), value: flashed)
        case .pending(let pending):
            PendingBubble(item: pending, agentName: agentName, onJump: onJump)
        case .typing:
            TypingIndicator(agentName: agentName)
        }
    }
}

struct ChatMessageRow: View {
    let message: Message
    let agentName: String
    let onJump: (Int) -> Void

    var body: some View {
        if message.kind == .notice || message.role == .system {
            ChatNotice(message: message)
        } else if message.kind == .question, let card = message.question {
            ChatQuestionCard(message: message, card: card, agentName: agentName)
        } else if message.kind == .call {
            ChatCallRow(message: message, agentName: agentName)
        } else {
            ChatTextBubble(message: message, agentName: agentName, onJump: onJump)
        }
    }
}

struct PillLabel<Content: View>: View {
    var background: Color = Palette.muted
    var foreground: Color = Palette.text2
    var leading: CGFloat = 10
    var trailing: CGFloat = 10
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(spacing: 6) {
            content()
        }
        .font(.caption)
        .foregroundStyle(foreground)
        .padding(.leading, leading)
        .padding(.trailing, trailing)
        .padding(.vertical, 4)
        .background(background, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

struct DayPillView: View {
    let label: String

    var body: some View {
        PillLabel {
            Text(label)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 4)
        .accessibilityAddTraits(.isHeader)
    }
}

enum BubbleShape {
    static func of(mine: Bool) -> UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: 18,
            bottomLeadingRadius: mine ? 18 : 6,
            bottomTrailingRadius: mine ? 6 : 18,
            topTrailingRadius: 18,
            style: .continuous
        )
    }
}

struct BubbleBackground: ViewModifier {
    let mine: Bool

    func body(content: Content) -> some View {
        if mine {
            content
                .background(Palette.me, in: BubbleShape.of(mine: true))
        } else {
            content
                .background(Palette.agent, in: BubbleShape.of(mine: false))
                .cardShadow()
        }
    }
}

extension View {
    func bubble(mine: Bool) -> some View {
        modifier(BubbleBackground(mine: mine))
    }
}

struct SwipeHint: View {
    let progress: CGFloat
    let armed: Bool

    var body: some View {
        Image(systemName: "arrowshape.turn.up.left")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(armed ? Color.white : Palette.text2)
            .frame(width: 32, height: 32)
            .background(armed ? Palette.accent : Palette.muted, in: Circle())
            .opacity(Double(progress))
            .animation(.easeOut(duration: 0.16), value: armed)
    }
}

struct ChatTextBubble: View {
    static let swipeThreshold: CGFloat = 56
    static let swipeLimit: CGFloat = 80

    let message: Message
    let agentName: String
    let onJump: (Int) -> Void
    @Environment(CrewModel.self) private var model
    @State private var dragX: CGFloat = 0

    private var mine: Bool { message.role == .andrei }
    private var text: String { message.text ?? "" }

    var body: some View {
        let voice: Bool = message.isVoice
        HStack(spacing: 0) {
            if mine {
                Spacer(minLength: voice ? 44 : 64)
            }
            content(voice: voice)
                .offset(x: dragX)
            if !mine {
                Spacer(minLength: voice ? 44 : 64)
            }
        }
        .overlay(alignment: dragX < 0 ? .trailing : .leading) {
            SwipeHint(progress: min(1, abs(dragX) / ChatTextBubble.swipeThreshold), armed: abs(dragX) >= ChatTextBubble.swipeThreshold)
                .padding(.horizontal, 4)
                .allowsHitTesting(false)
        }
        .contentShape(Rectangle())
        .simultaneousGesture(swipe)
    }

    private func content(voice: Bool) -> some View {
        VStack(alignment: .leading, spacing: voice ? 6 : 0) {
            if let reply = message.replyTo {
                QuoteBlock(reply: reply, agentName: agentName) {
                    onJump(reply.id)
                }
                .padding(.bottom, voice ? 0 : 6)
            }
            if voice {
                VoiceHead(seed: String(message.id), mine: mine)
                Text("«\(text)»")
                    .font(.footnote)
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 46)
            } else if mine {
                Text(text)
                    .font(.body)
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                MarkdownView(text: text)
                    .font(.body)
                    .foregroundStyle(Palette.text)
            }
        }
        .padding(.leading, voice ? 10 : 13)
        .padding(.trailing, voice ? 14 : 13)
        .padding(.top, voice ? 10 : 8)
        .padding(.bottom, voice ? 10 : 9)
        .bubble(mine: mine)
        .contentShape(.contextMenuPreview, BubbleShape.of(mine: mine))
        .contextMenu {
            Section(TimeText.clock(message.createdDate)) {
                Button {
                    UIPasteboard.general.string = text
                } label: {
                    Label("Copy", systemImage: "doc.on.doc")
                }
                if message.canBeReplyTarget {
                    Button {
                        model.setReply(message)
                    } label: {
                        Label("Reply", systemImage: "arrowshape.turn.up.left")
                    }
                }
            }
        }
    }

    private var swipe: some Gesture {
        DragGesture(minimumDistance: 18)
            .onChanged { value in
                let dx: CGFloat = value.translation.width
                let dy: CGFloat = value.translation.height
                guard message.canBeReplyTarget, abs(dx) > abs(dy) * 1.5 else { return }
                dragX = max(-ChatTextBubble.swipeLimit, min(ChatTextBubble.swipeLimit, dx))
            }
            .onEnded { value in
                let dx: CGFloat = value.translation.width
                let dy: CGFloat = value.translation.height
                if message.canBeReplyTarget, abs(dx) > abs(dy) * 1.5, abs(dx) >= ChatTextBubble.swipeThreshold {
                    model.setReply(message)
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                }
                withAnimation(.spring(response: 0.25, dampingFraction: 0.8)) {
                    dragX = 0
                }
            }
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
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.accentText)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(reply.text)
                        .font(.footnote)
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 10)
            .padding(.trailing, 10)
            .padding(.top, 3)
            .padding(.bottom, 4)
            .background(Palette.accent.opacity(0.10), in: UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 4, bottomTrailingRadius: 8, topTrailingRadius: 8, style: .continuous))
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 4, bottomTrailingRadius: 0, topTrailingRadius: 0, style: .continuous)
                    .fill(Palette.accent)
                    .frame(width: 3)
            }
            .padding(.top, 1)
        }
        .buttonStyle(DimOnPress())
        .accessibilityHint("Shows the original message")
    }
}

struct VoiceHead: View {
    let seed: String
    var mine: Bool = true

    var body: some View {
        let heights: [Int] = VoiceWave.heights(seed: seed, count: 28)
        HStack(spacing: 10) {
            Image(systemName: "mic")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Color.white)
                .frame(width: 36, height: 36)
                .background(Palette.accent, in: Circle())
            HStack(alignment: .center, spacing: 2) {
                ForEach(Array(heights.enumerated()), id: \.offset) { bar in
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(barColor(bar.offset))
                        .frame(width: 3, height: CGFloat(bar.element))
                }
            }
            .frame(height: 28)
            .frame(minWidth: 0, maxWidth: 138, alignment: .leading)
            .clipped()
            Text("Voice")
                .font(.caption)
                .foregroundStyle(Palette.text2)
                .fixedSize()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Voice message")
    }

    private func barColor(_ index: Int) -> Color {
        if !mine { return Palette.text3 }
        return index < 11 ? Palette.accent : Palette.wave
    }
}

struct PendingBubble: View {
    let item: OutboxItem
    let agentName: String
    let onJump: (Int) -> Void
    @Environment(CrewModel.self) private var model

    var body: some View {
        let voice: Bool = item.kind == .voice
        HStack(spacing: 0) {
            Spacer(minLength: voice ? 44 : 64)
            VStack(alignment: .leading, spacing: voice ? 6 : 0) {
                if let reply = item.replyTo {
                    QuoteBlock(reply: reply, agentName: agentName) {
                        onJump(reply.id)
                    }
                    .padding(.bottom, voice ? 0 : 6)
                }
                if voice {
                    VoiceHead(seed: item.clientId, mine: true)
                } else {
                    Text(item.text)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                status
                    .padding(.top, voice ? 0 : 2)
            }
            .padding(.leading, voice ? 10 : 13)
            .padding(.trailing, voice ? 14 : 13)
            .padding(.top, voice ? 10 : 8)
            .padding(.bottom, voice ? 10 : 9)
            .bubble(mine: true)
            .opacity(item.status == .notDelivered ? 1 : 0.92)
        }
    }

    @ViewBuilder
    private var status: some View {
        let online: Bool = model.state.connection == .open
        if item.status == .notDelivered {
            HStack(spacing: 0) {
                Text(item.chatStatus(online: online) + " · ")
                    .foregroundStyle(Palette.urgent)
                Button("Retry") {
                    model.retry(item.clientId)
                }
                .font(.caption.weight(.semibold))
                .underline()
                .foregroundStyle(Palette.accentText)
                Text(" · ")
                    .foregroundStyle(Palette.urgent)
                Button("Delete") {
                    model.discard(item.clientId)
                }
                .font(.caption)
                .foregroundStyle(Palette.text2)
            }
            .font(.caption)
            .buttonStyle(.plain)
            .accessibilityElement(children: .contain)
        } else {
            Text(item.chatStatus(online: online))
                .font(.caption)
                .foregroundStyle(Palette.text3)
        }
    }
}

struct ChatNotice: View {
    let message: Message
    @Environment(\.openURL) private var openURL

    private var request: T3Request? { message.t3Request }
    private var link: URL? { AgentPanelModel.safeURL(request?.link) }

    var body: some View {
        let isT3: Bool = request != nil
        PillLabel(background: isT3 ? Palette.waitSoft : Palette.muted, foreground: isT3 ? Palette.wait : Palette.text2, leading: 10, trailing: link == nil ? 10 : 6) {
            Image(systemName: isT3 ? "exclamationmark.triangle" : "sparkle")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(isT3 ? Palette.wait : Palette.text3)
            Text(RichText.linkified(message.text ?? ""))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if let link {
                Button {
                    openURL(link)
                } label: {
                    Text("Open in T3")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Palette.text)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(PressScale())
            }
        }
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity)
    }
}

struct ChatCallRow: View {
    let message: Message
    let agentName: String
    @Environment(CrewModel.self) private var model
    @State private var expanded: Bool = false

    var body: some View {
        if let row = model.state.callRow(for: message, agentName: agentName, now: Date(), calendar: Calendar.current) {
            if row.live {
                TimelineView(.periodic(from: Date(), by: 1)) { context in
                    CallRowContent(row: model.state.callRow(for: message, agentName: agentName, now: context.date, calendar: Calendar.current) ?? row, agentName: agentName, expanded: $expanded)
                }
            } else {
                CallRowContent(row: row, agentName: agentName, expanded: $expanded)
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
        case .live: return "phone"
        case .outgoing: return "phone.arrow.up.right"
        case .incoming: return "phone.arrow.down.left"
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            if row.mine {
                Spacer(minLength: 40)
            }
            card
            if !row.mine {
                Spacer(minLength: 40)
            }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if row.expandable {
                    withAnimation(.easeInOut(duration: 0.2)) {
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
                    .transition(.opacity.combined(with: .offset(y: 8)))
            }
        }
        .background(Palette.agent, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Palette.separator, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private var head: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(row.bad ? Palette.urgent : Palette.work)
                .frame(width: 36, height: 36)
                .background(row.bad ? Palette.urgentSoft : Palette.workSoft, in: Circle())
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.text)
                Text(row.subtitle)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(row.live ? Palette.work : Palette.text2)
                    .lineLimit(1)
                    .frame(maxWidth: 220, alignment: .leading)
            }
            if row.expandable {
                Image(systemName: "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.text3)
                    .rotationEffect(.degrees(expanded ? 180 : 0))
                    .padding(.leading, 4)
            }
        }
        .padding(.leading, 10)
        .padding(.trailing, 14)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }

    private var transcript: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let reason = row.call.reason, !reason.isEmpty {
                Text("\(Text("Reason:").font(.footnote.weight(.semibold))) \(reason)")
                    .font(.footnote)
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(row.call.transcript.enumerated()), id: \.offset) { line in
                VStack(alignment: .leading, spacing: 1) {
                    Text(row.speaker(line.element, agentName: agentName).uppercased())
                        .font(.caption2.weight(.semibold))
                        .tracking(0.44)
                        .foregroundStyle(Palette.text3)
                    Text(line.element.text)
                        .font(.footnote)
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 58)
        .padding(.trailing, 16)
        .padding(.top, 2)
        .padding(.bottom, 14)
        .textSelection(.enabled)
    }
}

struct TypingIndicator: View {
    let agentName: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 0) {
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
                let t: Double = context.date.timeIntervalSinceReferenceDate
                HStack(spacing: 4) {
                    ForEach(0..<3, id: \.self) { index in
                        let phase: Double = TypingIndicator.phase(t, index: index)
                        Circle()
                            .fill(Palette.text3)
                            .frame(width: 7, height: 7)
                            .opacity(0.5 + 0.5 * phase)
                            .offset(y: -4 * phase)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
                .bubble(mine: false)
            }
            Spacer(minLength: 48)
        }
        .transition(.scale(scale: 0.6, anchor: .bottomLeading).combined(with: .opacity))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agentName) is working on it")
    }

    static func phase(_ t: Double, index: Int) -> Double {
        let cycle: Double = 1.2
        let local: Double = (t - Double(index) * 0.15).truncatingRemainder(dividingBy: cycle) / cycle
        let x: Double = local < 0 ? local + 1 : local
        if x < 0.3 {
            return x / 0.3
        }
        if x < 0.6 {
            return 1 - (x - 0.3) / 0.3
        }
        return 0
    }

    static func step(_ date: Date) -> Int {
        Int(date.timeIntervalSinceReferenceDate / 0.35) % 3
    }
}
