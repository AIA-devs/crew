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
                .padding(4)
                .background(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .fill(Palette.accent.opacity(flashed ? 0.16 : 0))
                )
                .padding(-4)
                .animation(.easeOut(duration: 0.35), value: flashed)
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

struct DayPillView: View {
    let label: String

    var body: some View {
        Text(label)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Palette.text2)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(Palette.muted, in: Capsule())
            .frame(maxWidth: .infinity)
            .padding(.vertical, 4)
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
        HStack(spacing: 0) {
            if mine {
                Spacer(minLength: 48)
            }
            bubble
                .offset(x: dragX)
            if !mine {
                Spacer(minLength: 48)
            }
        }
        .overlay(alignment: dragX < 0 ? .trailing : .leading) {
            Image(systemName: "arrowshape.turn.up.left.fill")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Palette.accent)
                .frame(width: 30, height: 30)
                .background(Palette.elevated, in: Circle())
                .opacity(Double(min(1, abs(dragX) / ChatTextBubble.swipeThreshold)))
                .scaleEffect(abs(dragX) >= ChatTextBubble.swipeThreshold ? 1.1 : 0.9)
                .padding(.horizontal, 4)
                .allowsHitTesting(false)
        }
        .contentShape(Rectangle())
        .simultaneousGesture(swipe)
    }

    private var bubble: some View {
        VStack(alignment: .trailing, spacing: 4) {
            VStack(alignment: .leading, spacing: 6) {
                if let reply = message.replyTo {
                    QuoteBlock(reply: reply, agentName: agentName) {
                        onJump(reply.id)
                    }
                }
                if message.isVoice {
                    VoiceHead(seed: String(message.id))
                }
                if mine {
                    Text(message.isVoice ? "«\(text)»" : text)
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    MarkdownView(text: text)
                        .foregroundStyle(Palette.text)
                }
            }
            Text(TimeText.clock(message.createdDate))
                .font(.caption2)
                .foregroundStyle(Palette.text3)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mine ? Palette.andreiBubble : Palette.agentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18, style: .continuous))
        .contextMenu {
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
            VStack(alignment: .leading, spacing: 1) {
                Text(reply.author(agentName: agentName))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.accent)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic.fill")
                            .font(.caption2)
                    }
                    Text(reply.text)
                        .font(.caption)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                .foregroundStyle(Palette.text2)
            }
            .padding(.leading, 10)
            .padding(.trailing, 8)
            .padding(.vertical, 5)
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(Palette.accent)
                    .frame(width: 3)
            }
            .background(Palette.accent.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows the original message")
    }
}

struct VoiceHead: View {
    let seed: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "mic.fill")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Color.white)
                .frame(width: 30, height: 30)
                .background(Palette.accent, in: Circle())
            HStack(alignment: .center, spacing: 2) {
                ForEach(Array(VoiceWave.heights(seed: seed, count: 24).enumerated()), id: \.offset) { bar in
                    Capsule()
                        .fill(Palette.accent.opacity(0.55))
                        .frame(width: 2.5, height: CGFloat(bar.element) * 0.75)
                }
            }
            .frame(height: 22)
            Text("Voice")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Palette.text2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Voice message")
    }
}

struct PendingBubble: View {
    let item: OutboxItem
    let agentName: String
    let onJump: (Int) -> Void
    @Environment(CrewModel.self) private var model

    var body: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 4) {
                VStack(alignment: .leading, spacing: 6) {
                    if let reply = item.replyTo {
                        QuoteBlock(reply: reply, agentName: agentName) {
                            onJump(reply.id)
                        }
                    }
                    if item.kind == .voice {
                        VoiceHead(seed: item.clientId)
                    } else {
                        Text(item.text)
                            .foregroundStyle(Palette.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                status
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Palette.andreiBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .opacity(item.status == .notDelivered ? 1 : 0.8)
        }
    }

    @ViewBuilder
    private var status: some View {
        let online: Bool = model.state.connection == .open
        if item.status == .notDelivered {
            HStack(spacing: 8) {
                Text(item.chatStatus(online: online))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Palette.urgent)
                Button("Retry") {
                    model.retry(item.clientId)
                }
                .font(.caption2.weight(.semibold))
                Button("Delete", role: .destructive) {
                    model.discard(item.clientId)
                }
                .font(.caption2)
            }
            .buttonStyle(.borderless)
        } else {
            Text(item.chatStatus(online: online))
                .font(.caption2)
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
        HStack(spacing: 6) {
            Image(systemName: isT3 ? "exclamationmark.triangle.fill" : "sparkles")
                .font(.caption2)
            Text(RichText.linkified(message.text ?? ""))
                .font(.footnote)
                .multilineTextAlignment(.center)
            if let link {
                Button {
                    openURL(link)
                } label: {
                    Text("Open in T3")
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Palette.attention.opacity(0.18), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .foregroundStyle(isT3 ? Palette.attention : Palette.text2)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(isT3 ? Palette.attention.opacity(0.12) : Palette.muted, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 24)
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

    private var tint: Color {
        if row.bad { return Palette.urgent }
        if row.live { return Palette.work }
        return Palette.green
    }

    private var icon: String {
        switch row.icon {
        case .live: return "phone.fill"
        case .outgoing: return "phone.arrow.up.right"
        case .incoming: return "phone.arrow.down.left"
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            if row.mine {
                Spacer(minLength: 48)
            }
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    if row.expandable {
                        withAnimation(.easeInOut(duration: 0.22)) {
                            expanded.toggle()
                        }
                    }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: icon)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(tint)
                            .frame(width: 34, height: 34)
                            .background(tint.opacity(0.14), in: Circle())
                        VStack(alignment: .leading, spacing: 1) {
                            Text(row.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Palette.text)
                            Text(row.subtitle)
                                .font(.caption)
                                .monospacedDigit()
                                .foregroundStyle(Palette.text2)
                                .lineLimit(2)
                        }
                        if row.expandable {
                            Image(systemName: "chevron.down")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Palette.text3)
                                .rotationEffect(.degrees(expanded ? 180 : 0))
                                .padding(.leading, 4)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .allowsHitTesting(row.expandable)
                if expanded {
                    VStack(alignment: .leading, spacing: 6) {
                        if let reason = row.call.reason, !reason.isEmpty {
                            (Text("Reason: ").fontWeight(.semibold) + Text(reason))
                                .font(.footnote)
                                .foregroundStyle(Palette.text2)
                        }
                        ForEach(Array(row.call.transcript.enumerated()), id: \.offset) { line in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(row.speaker(line.element, agentName: agentName))
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(line.element.who == "andrei" ? Palette.accent : Palette.text2)
                                Text(line.element.text)
                                    .font(.footnote)
                                    .foregroundStyle(Palette.text)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .textSelection(.enabled)
                    .transition(.opacity)
                }
            }
            .padding(10)
            .background(Palette.agentBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Palette.border, lineWidth: 0.5))
            if !row.mine {
                Spacer(minLength: 48)
            }
        }
    }
}

struct TypingIndicator: View {
    let agentName: String

    var body: some View {
        HStack(spacing: 0) {
            TimelineView(.periodic(from: Date(), by: 0.35)) { context in
                HStack(spacing: 4) {
                    ForEach(0..<3, id: \.self) { index in
                        Circle()
                            .fill(Palette.text3)
                            .frame(width: 7, height: 7)
                            .opacity(index == TypingIndicator.step(context.date) ? 1 : 0.35)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(Palette.agentBubble, in: Capsule())
            }
            Spacer(minLength: 48)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agentName) is working on it")
    }

    static func step(_ date: Date) -> Int {
        Int(date.timeIntervalSinceReferenceDate / 0.35) % 3
    }
}
