import SwiftUI
import UIKit
import CrewKit

struct ChatItemView: View {
    let item: ChatItem

    var body: some View {
        switch item {
        case .message(let message):
            MessageView(message: message)
        case .pending(let pending):
            PendingBubble(item: pending)
        }
    }
}

struct MessageView: View {
    let message: Message

    var body: some View {
        if message.kind == .question, let card = message.question {
            QuestionCardView(card: card, time: message.createdDate)
        } else if message.kind == .call {
            CallRow(call: message.call, time: message.createdDate)
        } else if message.kind == .notice || message.role == .system {
            NoticePill(text: message.text ?? "", isT3: message.t3Request != nil)
        } else if message.kind == .text {
            Bubble(text: message.text ?? "", fromAndrei: message.role == .andrei, isVoice: message.isVoice, time: message.createdDate, footer: nil)
        } else {
            NoticePill(text: message.text ?? "Unsupported message", isT3: false)
        }
    }
}

struct Bubble: View {
    let text: String
    let fromAndrei: Bool
    let isVoice: Bool
    let time: Date?
    let footer: AnyView?

    var body: some View {
        HStack {
            if fromAndrei { Spacer(minLength: 48) }
            VStack(alignment: .leading, spacing: 4) {
                if isVoice {
                    Label("Voice message", systemImage: "mic.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Text(Markdown.attributed(text))
                    .font(.body)
                    .textSelection(.enabled)
                HStack(spacing: 6) {
                    if let footer {
                        footer
                    }
                    Spacer(minLength: 0)
                    Text(TimeText.clock(time))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(fromAndrei ? Palette.andreiBubble : Palette.agentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            if !fromAndrei { Spacer(minLength: 48) }
        }
    }
}

struct PendingBubble: View {
    let item: OutboxItem
    @Environment(CrewModel.self) private var model

    var body: some View {
        Bubble(text: item.kind == .voice ? "Voice message" : item.text, fromAndrei: true, isVoice: item.kind == .voice, time: item.createdAt, footer: AnyView(status))
            .opacity(item.status == .notDelivered ? 1 : 0.75)
    }

    @ViewBuilder
    private var status: some View {
        switch item.status {
        case .queued:
            Label("Waiting", systemImage: "clock")
                .font(.caption2)
                .foregroundStyle(.secondary)
        case .sent:
            Label("Sending", systemImage: "arrow.up.circle")
                .font(.caption2)
                .foregroundStyle(.secondary)
        case .delivered:
            Label("Delivered", systemImage: "checkmark")
                .font(.caption2)
                .foregroundStyle(.secondary)
        case .notDelivered:
            HStack(spacing: 8) {
                Text("Not delivered")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Color.red)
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
        }
    }
}

struct NoticePill: View {
    let text: String
    let isT3: Bool

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(isT3 ? Color.orange : Color.secondary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(isT3 ? Color.orange.opacity(0.14) : Palette.pill, in: Capsule())
            .frame(maxWidth: .infinity)
    }
}

struct CallRow: View {
    let call: CallView?
    let time: Date?

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.body.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 32, height: 32)
                .background(tint.opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(CrewState.callTitle(call))
                    .font(.subheadline.weight(.semibold))
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.agentBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .frame(maxWidth: .infinity, alignment: .center)
    }

    private var missed: Bool {
        call?.status == .missed || call?.status == .declined
    }

    private var icon: String {
        missed ? "phone.down.fill" : "phone.fill"
    }

    private var tint: Color {
        missed ? Color.red : Color.green
    }

    private var detail: String {
        var parts: [String] = []
        if let call, let length = TimeText.duration(from: call.startedAt, to: call.endedAt), call.status == .ended {
            parts.append(length)
        } else {
            parts.append(TimeText.clock(time))
        }
        if let reason = call?.reason, !reason.isEmpty {
            parts.append(reason)
        }
        return parts.joined(separator: " · ")
    }
}

struct QuestionCardView: View {
    let card: QuestionCard
    let time: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(card.urgent ? "URGENT" : "QUESTION")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(card.urgent ? Color.red : Color.accentColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background((card.urgent ? Color.red : Color.accentColor).opacity(0.12), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                Text(card.task)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(TimeText.clock(time))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Text(Markdown.attributed(card.question))
                .font(.headline)
            if !card.context.isEmpty {
                Text(Markdown.attributed(card.context))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if card.isOpen {
                if !card.recommendation.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("RECOMMENDED")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Color.accentColor)
                        Text(Markdown.attributed(card.recommendation))
                            .font(.subheadline)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                if !card.options.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(card.options, id: \.self) { option in
                            Label(option, systemImage: "circle")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                if !card.ifNoAnswer.isEmpty {
                    Text("If no answer: \(card.ifNoAnswer)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text("Answer from the web app for now.")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            } else {
                Label("You answered: \(answerText)", systemImage: "checkmark.circle.fill")
                    .font(.subheadline)
                    .foregroundStyle(Color.green)
            }
        }
        .padding(14)
        .background(Palette.agentBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private var answerText: String {
        guard let answer = card.answer, !answer.isEmpty else { return "—" }
        if answer.lowercased() == "yes" && !card.recommendation.isEmpty {
            return card.recommendation
        }
        return answer
    }
}
