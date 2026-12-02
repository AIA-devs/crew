import SwiftUI
import UIKit
import CrewKit

struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = proposal.width ?? .infinity
        let rows: [[CGSize]] = arrange(width: width, subviews: subviews)
        var height: CGFloat = 0
        var widest: CGFloat = 0
        for (index, row) in rows.enumerated() {
            let rowHeight: CGFloat = row.map(\.height).max() ?? 0
            let rowWidth: CGFloat = row.map(\.width).reduce(0, +) + spacing * CGFloat(max(0, row.count - 1))
            height += rowHeight
            if index > 0 {
                height += lineSpacing
            }
            widest = max(widest, rowWidth)
        }
        let resultWidth: CGFloat = proposal.width ?? widest
        return CGSize(width: resultWidth, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x: CGFloat = bounds.minX
        var y: CGFloat = bounds.minY
        var rowHeight: CGFloat = 0
        for subview in subviews {
            let size: CGSize = measure(subview, width: bounds.width)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + lineSpacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: size.width, height: size.height))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [[CGSize]] {
        var rows: [[CGSize]] = [[]]
        var x: CGFloat = 0
        for subview in subviews {
            let size: CGSize = measure(subview, width: width)
            if x > 0 && x + size.width > width {
                rows.append([])
                x = 0
            }
            rows[rows.count - 1].append(size)
            x += size.width + spacing
        }
        return rows
    }

    private func measure(_ subview: LayoutSubview, width: CGFloat) -> CGSize {
        let ideal: CGSize = subview.sizeThatFits(.unspecified)
        guard width.isFinite, ideal.width > width else { return ideal }
        let fitted: CGSize = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
        return CGSize(width: width, height: fitted.height)
    }
}

struct ChatQuestionCard: View {
    let message: Message
    let card: QuestionCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @State private var choice: String? = nil
    @State private var answerText: String = ""
    @State private var slow: Bool = false
    @State private var typing: Bool = false
    @State private var voice: VoiceDraft = VoiceDraft()
    @FocusState private var fieldFocused: Bool

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        let pending: OutboxItem? = QuestionCardModel.pending(in: model.outbox, agentId: message.agentId, questionId: card.questionId)
        let state: QuestionCardModel = QuestionCardModel(card: card, pending: pending, online: model.state.connection == .open)
        let urgent: Bool = card.urgent && !state.answered
        VStack(alignment: .leading, spacing: 0) {
            header(state)
            if state.answered {
                answeredContent(state)
                    .transition(.opacity)
            } else {
                openContent(state)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(urgent ? Palette.urgent : Palette.separator, lineWidth: urgent ? 1.5 : 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .cardShadow()
        .animation(.spring(response: 0.35, dampingFraction: 0.86), value: state.answered)
        .animation(.easeOut(duration: 0.2), value: typing)
        .animation(.easeOut(duration: 0.2), value: voice.active)
        .voiceAlerts(voice)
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
        .onChange(of: inCall) { _, calling in
            if calling { voice.cancel() }
        }
        .onChange(of: state.answered) { _, answered in
            if answered {
                voice.cancel()
                typing = false
            }
        }
        .onDisappear {
            voice.cancel()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Question from \(agentName): \(state.questionPlain)"))
    }

    private struct TaskKey: Equatable {
        var clientId: String?
        var acked: Bool
        var failed: Bool
    }

    private func header(_ state: QuestionCardModel) -> some View {
        let tagFore: Color = state.answered ? Palette.text3 : (card.urgent ? Palette.urgent : Palette.accentText)
        let tagBack: Color = state.answered ? Palette.muted : (card.urgent ? Palette.urgentSoft : Palette.accentSoft)
        return HStack(alignment: .center, spacing: 8) {
            Text(state.tag.uppercased())
                .font(.caption2.weight(.semibold))
                .tracking(0.44)
                .foregroundStyle(tagFore)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(tagBack, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            Text(card.task)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(TimeText.clock(message.createdDate))
                .font(.caption)
                .foregroundStyle(Palette.text3)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
    }

    @ViewBuilder
    private func openContent(_ state: QuestionCardModel) -> some View {
        let picked: String? = state.picked(choice: choice)
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                MarkdownView(text: card.question)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Palette.text)
                if !card.context.isEmpty {
                    MarkdownView(text: card.context)
                        .font(.subheadline)
                        .foregroundStyle(Palette.text2)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            recommendationBox(state, picked: picked)
            optionList(state, picked: picked)
            if voice.active {
                VoiceRecordingRow(draft: voice, onCancel: {
                    voice.cancel()
                }, onSend: {
                    sendVoice()
                })
                .padding(.horizontal, 6)
                .frame(height: 44)
                .background(Palette.surface, in: Capsule())
                .overlay(Capsule().strokeBorder(Palette.separator, lineWidth: 1))
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .transition(.opacity.combined(with: .offset(y: 6)))
            } else if typing {
                freeAnswerRow(state)
                    .padding(.horizontal, 12)
                    .padding(.top, 10)
                    .transition(.opacity.combined(with: .offset(y: 6)))
            }
            statusLines(state)
        }
    }

    @ViewBuilder
    private func recommendationBox(_ state: QuestionCardModel, picked: String?) -> some View {
        if state.showsRecommendation {
            let done: Bool = picked == Answers.yes
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("RECOMMENDED")
                        .font(.caption2.weight(.semibold))
                        .tracking(0.44)
                        .foregroundStyle(Palette.accentText)
                    MarkdownView(text: card.recommendation)
                        .font(.subheadline)
                        .foregroundStyle(Palette.text)
                }
                .padding(.horizontal, 4)
                Button {
                    answer(Answers.yes, state: state)
                } label: {
                    ZStack {
                        Text("Yes")
                            .font(.body.weight(.semibold))
                            .opacity(done ? 0 : 1)
                            .scaleEffect(done ? 0.8 : 1)
                        Image(systemName: "checkmark")
                            .font(.system(size: 19, weight: .bold))
                            .opacity(done ? 1 : 0)
                            .scaleEffect(done ? 1 : 0.6)
                    }
                    .foregroundStyle(Color.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(done ? Palette.work : Palette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .animation(.snappy, value: done)
                }
                .buttonStyle(PressScale())
                .disabled(state.locked || voice.active)
                .opacity((state.locked || voice.active) && !done ? 0.5 : 1)
                .accessibilityLabel("Yes — \(state.questionPlain)")
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .padding(.horizontal, 12)
            .padding(.top, 12)
        }
    }

    private func optionList(_ state: QuestionCardModel, picked: String?) -> some View {
        let locked: Bool = state.locked || voice.active
        return FlowLayout(spacing: 8, lineSpacing: 8) {
            ForEach(state.options, id: \.self) { option in
                let chosen: Bool = picked == option
                Button {
                    answer(option, state: state)
                } label: {
                    OptionLabel(title: option, chosen: chosen)
                }
                .buttonStyle(PressScale(scale: 0.97))
                .disabled(locked)
                .opacity(locked && !chosen ? 0.5 : 1)
            }
            Button {
                voice.begin(blocked: { [model] in model.calls.session != nil })
            } label: {
                ChipLabel(systemImage: "mic", title: "Voice", on: false)
            }
            .buttonStyle(PressScale(scale: 0.97))
            .disabled(locked || inCall || voice.starting)
            .opacity(locked || inCall ? 0.5 : 1)
            .accessibilityLabel("Answer by voice")
            Button {
                typing.toggle()
                if typing {
                    fieldFocused = true
                }
            } label: {
                ChipLabel(systemImage: nil, title: "Type a reply", on: typing)
            }
            .buttonStyle(PressScale(scale: 0.97))
            .disabled(locked)
            .opacity(locked ? 0.5 : 1)
            .accessibilityAddTraits(typing ? .isSelected : [])
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
    }

    private func freeAnswerRow(_ state: QuestionCardModel) -> some View {
        let hasText: Bool = !answerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HStack(spacing: 8) {
            TextField("Reply in your own words", text: $answerText, prompt: Text("Reply in your own words").foregroundStyle(Palette.text3))
                .font(.callout)
                .foregroundStyle(Palette.text)
                .focused($fieldFocused)
                .submitLabel(.send)
                .onSubmit {
                    submitText(state)
                }
                .disabled(state.locked)
            if hasText {
                RoundIconButton(systemImage: "arrow.up", size: 32, iconSize: 14, weight: .bold, foreground: Color.white, background: Palette.accent, label: "Send reply") {
                    submitText(state)
                }
                .disabled(state.locked)
            } else {
                RoundIconButton(systemImage: "mic", size: 32, iconSize: 16, weight: .medium, foreground: Palette.text2, background: Color.clear, label: "Answer by voice") {
                    voice.begin(blocked: { [model] in model.calls.session != nil })
                }
                .disabled(state.locked || inCall)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .frame(height: 40)
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hasText)
    }

    @ViewBuilder
    private func statusLines(_ state: QuestionCardModel) -> some View {
        if let sending = state.sendingText(slow: slow) {
            Text(sending)
                .font(.caption)
                .foregroundStyle(Palette.text2)
                .padding(.horizontal, 12)
                .padding(.top, 10)
        }
        if let failedText = state.failedText, let pending = state.pending {
            HStack(spacing: 0) {
                Text(failedText + " · ")
                    .foregroundStyle(Palette.urgent)
                Button("Retry") {
                    model.retry(pending.clientId)
                }
                .font(.caption.weight(.semibold))
                .underline()
                .foregroundStyle(Palette.accentText)
                .buttonStyle(.plain)
            }
            .font(.caption)
            .padding(.horizontal, 12)
            .padding(.top, 10)
        }
        if !card.ifNoAnswer.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "clock")
                    .font(.system(size: 11, weight: .medium))
                Text("\(Text("If no answer:").font(.caption.weight(.semibold))) \(card.ifNoAnswer)")
                    .font(.caption)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Palette.text3)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 14)
        } else {
            Color.clear
                .frame(height: 14)
        }
    }

    private func answeredContent(_ state: QuestionCardModel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(state.questionPlain)
                .font(.body.weight(.semibold))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .center, spacing: 8) {
                Image(systemName: "checkmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Palette.work)
                    .frame(width: 20, height: 20)
                    .background(Palette.workSoft, in: Circle())
                Text("You answered \(Text(state.answerLabel).font(.footnote.weight(.semibold)))")
                    .font(.footnote)
                    .foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let at = card.answeredAt {
                    Text(TimeText.clock(CrewDate.parse(at)))
                        .font(.caption)
                        .foregroundStyle(Palette.text3)
                }
            }
            if !state.note.isEmpty {
                Text(state.note)
                    .font(.footnote)
                    .foregroundStyle(Palette.text2)
                    .padding(.leading, 28)
                    .padding(.top, -6)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 14)
    }

    private func answer(_ value: String, state: QuestionCardModel) {
        guard !state.locked else { return }
        choice = value
        model.answer(agentId: message.agentId, questionId: card.questionId, value: value)
    }

    private func submitText(_ state: QuestionCardModel) {
        let value: String = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        answer(value, state: state)
        answerText = ""
        fieldFocused = false
    }

    private func sendVoice() {
        guard let data = voice.finish() else { return }
        choice = nil
        model.calls.sendVoiceMessage(agentId: message.agentId, mime: VoiceRecorder.mime, data: data, questionId: card.questionId, replyTo: nil)
    }
}

struct OptionLabel: View {
    let title: String
    let chosen: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        Text(title)
            .font(.footnote)
            .multilineTextAlignment(.leading)
            .foregroundStyle(chosen ? Palette.accentText : Palette.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(chosen ? Palette.accentSoft : Color.clear, in: shape)
            .overlay(shape.strokeBorder(chosen ? Palette.accent : Palette.separator, lineWidth: 1))
            .contentShape(shape)
    }
}

struct ChipLabel: View {
    let systemImage: String?
    let title: String
    let on: Bool

    var body: some View {
        HStack(spacing: 6) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.system(size: 13, weight: .medium))
            }
            Text(title)
                .font(.footnote)
        }
        .foregroundStyle(on ? Palette.accentText : Palette.text)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(on ? Palette.accentSoft : Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.clear, lineWidth: 1)
        )
        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
