import SwiftUI
import UIKit
import CrewKit

struct ChatQuestionCard: View {
    let message: Message
    let card: QuestionCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @State private var choice: String? = nil
    @State private var answerText: String = ""
    @State private var slow: Bool = false
    @State private var recording: Bool = false
    @FocusState private var fieldFocused: Bool

    var body: some View {
        let pending: OutboxItem? = QuestionCardModel.pending(in: model.outbox, agentId: message.agentId, questionId: card.questionId)
        let state: QuestionCardModel = QuestionCardModel(card: card, pending: pending, online: model.state.connection == .open)
        VStack(alignment: .leading, spacing: 12) {
            header(state)
            if state.answered {
                answeredContent(state)
                    .transition(.opacity)
            } else {
                openContent(state)
                    .transition(.opacity)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .stroke(card.urgent && !state.answered ? Palette.urgent.opacity(0.55) : Palette.border, lineWidth: 1)
        )
        .animation(.easeInOut(duration: 0.3), value: state.answered)
        .task(id: TaskKey(clientId: pending?.clientId, acked: pending?.ackedAt != nil, failed: pending?.failed ?? false)) {
            slow = false
            guard let pending, !pending.failed, pending.ackedAt == nil else { return }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if !Task.isCancelled {
                slow = true
            }
        }
        .onChange(of: state.failed) { _, failed in
            if failed {
                choice = nil
            }
        }
    }

    private struct TaskKey: Equatable {
        var clientId: String?
        var acked: Bool
        var failed: Bool
    }

    private func header(_ state: QuestionCardModel) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(state.tag.uppercased())
                .font(.caption2.weight(.bold))
                .foregroundStyle(card.urgent ? Palette.urgent : Palette.accent)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background((card.urgent ? Palette.urgent : Palette.accent).opacity(0.12), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            Text(card.task)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(TimeText.clock(message.createdDate))
                .font(.caption2)
                .foregroundStyle(Palette.text3)
        }
    }

    @ViewBuilder
    private func openContent(_ state: QuestionCardModel) -> some View {
        let picked: String? = state.picked(choice: choice)
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                MarkdownView(text: card.question)
                    .font(.headline)
                    .foregroundStyle(Palette.text)
                if !card.context.isEmpty {
                    MarkdownView(text: card.context)
                        .font(.subheadline)
                        .foregroundStyle(Palette.text2)
                }
            }
            recommendationBox(state, picked: picked)
            optionList(state, picked: picked)
            freeAnswerRow(state)
            statusLines(state)
        }
    }

    @ViewBuilder
    private func recommendationBox(_ state: QuestionCardModel, picked: String?) -> some View {
        if state.showsRecommendation {
            VStack(alignment: .leading, spacing: 8) {
                Text("RECOMMENDED")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(Palette.accent)
                MarkdownView(text: card.recommendation)
                    .font(.subheadline)
                    .foregroundStyle(Palette.text)
                Button {
                    answer(Answers.yes, state: state)
                } label: {
                    HStack(spacing: 6) {
                        if picked == Answers.yes {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.bold))
                        }
                        Text("Yes")
                            .font(.body.weight(.semibold))
                    }
                    .foregroundStyle(Color.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(Palette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(state.locked)
                .opacity(state.locked && picked != Answers.yes ? 0.5 : 1)
                .accessibilityLabel("Yes — \(state.questionPlain)")
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    @ViewBuilder
    private func optionList(_ state: QuestionCardModel, picked: String?) -> some View {
        if !state.options.isEmpty {
            VStack(spacing: 8) {
                ForEach(state.options, id: \.self) { option in
                    Button {
                        answer(option, state: state)
                    } label: {
                        HStack(spacing: 6) {
                            if picked == option {
                                Image(systemName: "checkmark")
                                    .font(.subheadline.weight(.bold))
                            }
                            Text(option)
                                .font(.subheadline.weight(.medium))
                                .multilineTextAlignment(.center)
                        }
                        .foregroundStyle(picked == option ? Palette.accent : Palette.text)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .padding(.horizontal, 12)
                        .background(picked == option ? Palette.selected : Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(state.locked)
                }
            }
        }
    }

    private func freeAnswerRow(_ state: QuestionCardModel) -> some View {
        HStack(alignment: .bottom, spacing: 8) {
            if !recording {
                TextField("Reply in your own words", text: $answerText, axis: .vertical)
                    .lineLimit(1...4)
                    .focused($fieldFocused)
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Palette.canvas, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Palette.border, lineWidth: 1))
                    .disabled(state.locked)
            }
            if recording || answerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VoiceMessageButton(agentId: message.agentId, replyTo: nil, questionId: card.questionId, isRecording: $recording)
                    .disabled(state.locked)
            } else {
                Button {
                    let value: String = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
                    answer(value, state: state)
                    answerText = ""
                    fieldFocused = false
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 30))
                        .foregroundStyle(Palette.accent)
                }
                .buttonStyle(.plain)
                .disabled(state.locked)
                .accessibilityLabel("Send reply")
            }
        }
    }

    @ViewBuilder
    private func statusLines(_ state: QuestionCardModel) -> some View {
        if let sending = state.sendingText(slow: slow) {
            Text(sending)
                .font(.caption)
                .foregroundStyle(Palette.text2)
        }
        if let failedText = state.failedText, let pending = state.pending {
            HStack(spacing: 8) {
                Text(failedText)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.urgent)
                Button("Retry") {
                    model.retry(pending.clientId)
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.borderless)
            }
        }
        if !card.ifNoAnswer.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Image(systemName: "clock")
                    .font(.caption2)
                (Text("If no answer: ").fontWeight(.semibold) + Text(card.ifNoAnswer))
                    .font(.caption)
            }
            .foregroundStyle(Palette.text3)
        }
    }

    private func answeredContent(_ state: QuestionCardModel) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(state.questionPlain)
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .lineLimit(2)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Palette.green)
                (Text("You answered ") + Text(state.answerLabel).fontWeight(.semibold))
                    .font(.subheadline)
                    .foregroundStyle(Palette.text)
                Spacer(minLength: 4)
                if let at = card.answeredAt {
                    Text(TimeText.clock(CrewDate.parse(at)))
                        .font(.caption2)
                        .foregroundStyle(Palette.text3)
                }
            }
            if !state.note.isEmpty {
                Text(state.note)
                    .font(.footnote)
                    .foregroundStyle(Palette.text2)
            }
        }
    }

    private func answer(_ value: String, state: QuestionCardModel) {
        guard !state.locked else { return }
        choice = value
        model.answer(agentId: message.agentId, questionId: card.questionId, value: value)
    }
}
