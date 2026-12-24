import SwiftUI
import UIKit
import CrewKit

struct ChatQuestionCard: View {
    let message: Message
    let card: QuestionCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @State private var choice: String? = nil
    @State private var slow: Bool = false
    @State private var showSheet: Bool = false
    @State private var voice: VoiceDraft = VoiceDraft()

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        let pending: OutboxItem? = QuestionCardModel.pending(in: model.outbox, agentId: message.agentId, questionId: card.questionId)
        let state: QuestionCardModel = QuestionCardModel(card: card, pending: pending, online: model.state.connection == .open)
        let urgent: Bool = card.urgent && !state.answered
        VStack(alignment: .leading, spacing: 0) {
            QuestionCardHeader(state: state, task: card.task, time: TimeText.clock(message.createdDate), answered: state.answered)
            if state.answered {
                answeredContent(state)
                    .transition(.opacity)
            } else {
                openContent(state)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay {
            if urgent {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .strokeBorder(Palette.urgent, lineWidth: 1.5)
            }
        }
        .cardShadow()
        .animation(.spring(response: 0.35, dampingFraction: 0.86), value: state.answered)
        .animation(.easeOut(duration: 0.2), value: voice.active)
        .voiceAlerts(voice)
        .sheet(isPresented: $showSheet) {
            AnswerSheet(message: message, card: card, agentName: agentName) { (value: String) in
                answer(value)
            }
            .environment(model)
        }
        .task(id: SlowKey(clientId: pending?.clientId, acked: pending?.ackedAt != nil, failed: pending?.failed ?? false)) {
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
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
        }
        .onChange(of: state.answered) { _, answered in
            if answered {
                voice.cancel()
                showSheet = false
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        }
        .onChange(of: inCall) { _, calling in
            if calling { voice.cancel() }
        }
        .onDisappear {
            voice.cancel()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Question from \(agentName): \(state.questionPlain)"))
    }

    private struct SlowKey: Equatable {
        var clientId: String?
        var acked: Bool
        var failed: Bool
    }

    @ViewBuilder
    private func openContent(_ state: QuestionCardModel) -> some View {
        let picked: String? = state.picked(choice: choice)
        VStack(alignment: .leading, spacing: 0) {
            MarkdownView(text: card.question)
                .font(.crew(.cardTitle))
                .foregroundStyle(Palette.text)
                .padding(.top, 9)
            if !card.context.isEmpty {
                MarkdownView(text: card.context)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .padding(.top, 5)
            }
            if state.showsRecommendation {
                recommendation(state, done: picked == Answers.yes)
                    .padding(.top, 12)
            }
            alternatives(state)
                .padding(.top, 10)
            QuestionStatusLines(state: state, slow: slow) {
                if let pending = state.pending {
                    model.retry(pending.clientId)
                }
            }
            if !card.ifNoAnswer.isEmpty {
                IfNoAnswerLine(text: card.ifNoAnswer)
                    .padding(.top, 11)
            }
        }
    }

    private func recommendation(_ state: QuestionCardModel, done: Bool) -> some View {
        let disabled: Bool = state.locked || voice.active
        return VStack(alignment: .leading, spacing: 2) {
            Text("Recommended")
                .textRole(.tag)
                .foregroundStyle(Palette.accentText)
            MarkdownView(text: card.recommendation)
                .font(.crew(.callout))
                .foregroundStyle(Palette.text)
            Button {
                answer(Answers.yes)
            } label: {
                ZStack {
                    Text("Yes")
                        .font(.crew(.headline))
                        .opacity(done ? 0 : 1)
                        .scaleEffect(done ? 0.8 : 1)
                    Image(systemName: "checkmark")
                        .font(.system(size: 19, weight: .bold))
                        .opacity(done ? 1 : 0)
                        .scaleEffect(done ? 1 : 0.6)
                }
                .foregroundStyle(done ? Palette.onWork : Palette.onAccent)
                .frame(maxWidth: .infinity)
                .frame(height: Metrics.yesButtonHeight)
                .background(done ? Palette.work : Palette.accent, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
                .animation(.snappy, value: done)
            }
            .buttonStyle(PressScale())
            .disabled(disabled)
            .opacity(disabled && !done ? 0.5 : 1)
            .padding(.top, 8)
            .accessibilityLabel(Text("Yes: \(PlainText.from(markdown: card.recommendation))"))
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.recommendation, style: .continuous))
    }

    @ViewBuilder
    private func alternatives(_ state: QuestionCardModel) -> some View {
        if voice.active {
            VoiceRecordingRow(draft: voice, onCancel: {
                voice.cancel()
            }, onSend: {
                sendVoice()
            })
            .padding(.horizontal, 6)
            .frame(height: 44)
            .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            .transition(.opacity)
        } else {
            HStack(spacing: 8) {
                Button {
                    showSheet = true
                } label: {
                    Text(state.showsRecommendation ? "Other answer…" : "Answer…")
                        .font(.crew(.subheadline).weight(.medium))
                        .foregroundStyle(Palette.text)
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
                }
                .buttonStyle(PressScale())
                .disabled(state.locked)
                Button {
                    voice.begin(blocked: { [model] in model.calls.session != nil })
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "mic")
                            .font(.system(size: 15, weight: .semibold))
                        Text("Voice")
                            .font(.crew(.subheadline).weight(.medium))
                    }
                    .foregroundStyle(Palette.text)
                    .padding(.horizontal, 16)
                    .frame(height: 40)
                    .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
                }
                .buttonStyle(PressScale())
                .disabled(state.locked || inCall || voice.starting)
                .accessibilityLabel("Answer by voice")
            }
            .opacity(state.locked ? 0.5 : 1)
        }
    }

    private func answeredContent(_ state: QuestionCardModel) -> some View {
        let tick: TickState? = model.state.tick(for: message)
        let answeredAt: String = card.answeredAt.map { TimeText.clock(CrewDate.parse($0)) } ?? ""
        return VStack(alignment: .leading, spacing: 0) {
            FoundText(text: AttributedString(state.questionPlain))
                .font(.crew(.bodyEmphasized))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 7)
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 0.5)
                .padding(.top, 9)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Palette.workText)
                ChatQuestionCard.answeredText(state)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !answeredAt.isEmpty || tick != nil {
                    BubbleMeta(time: answeredAt, tick: tick, color: Palette.text3)
                }
            }
            .padding(.top, 9)
        }
    }

    static func answeredText(_ state: QuestionCardModel) -> FoundText {
        let lead: String = "You answered "
        let answer: String = state.note.isEmpty ? state.answerLabel : "\(state.answerLabel): \(state.note)"
        let label: AttributedString = RichText.piece(state.answerLabel, font: Font.crew(.subheadline).weight(.semibold), color: Palette.text)
        let note: AttributedString = state.note.isEmpty ? AttributedString() : AttributedString(": " + state.note)
        return FoundText(text: AttributedString(lead) + label + note, within: NSRange(location: (lead as NSString).length, length: (answer as NSString).length))
    }

    private func answer(_ value: String) {
        let trimmed: String = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, card.isOpen else { return }
        let pending: OutboxItem? = QuestionCardModel.pending(in: model.outbox, agentId: message.agentId, questionId: card.questionId)
        let state = QuestionCardModel(card: card, pending: pending, online: model.state.connection == .open)
        guard !state.locked else { return }
        choice = trimmed
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        model.answer(agentId: message.agentId, questionId: card.questionId, value: trimmed)
    }

    private func sendVoice() {
        guard let data = voice.finish() else { return }
        choice = nil
        model.sendVoice(agentId: message.agentId, data: data, mime: VoiceRecorder.mime, questionId: card.questionId)
    }
}

struct QuestionCardHeader: View {
    let state: QuestionCardModel
    let task: String
    let time: String
    let answered: Bool

    var body: some View {
        let urgent: Bool = state.card.urgent && !answered
        HStack(alignment: .center, spacing: 8) {
            Text(state.tag)
                .textRole(.tag)
                .foregroundStyle(urgent ? Palette.urgentText : Palette.onTag)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(urgent ? Palette.urgentSoft : Palette.tag, in: RoundedRectangle(cornerRadius: Radius.tag, style: .continuous))
            Text(task)
                .font(.crew(.footnote).weight(.medium))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(time)
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
    }
}

struct QuestionStatusLines: View {
    let state: QuestionCardModel
    let slow: Bool
    let onRetry: () -> Void

    var body: some View {
        if let sending = state.sendingText(slow: slow) {
            HStack(spacing: 6) {
                if let pending = state.pending {
                    TickView(state: pending.tick)
                }
                Text(sending)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
            }
            .padding(.top, 10)
        }
        if let failedText = state.failedText {
            HStack(spacing: 0) {
                Text(verbatim: failedText + " · ")
                    .foregroundStyle(Palette.urgentText)
                Button("Retry", action: onRetry)
                    .font(.crew(.caption).weight(.semibold))
                    .foregroundStyle(Palette.accentText)
                    .buttonStyle(.plain)
            }
            .font(.crew(.caption))
            .padding(.top, 10)
        }
    }
}

struct IfNoAnswerLine: View {
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "clock")
                .font(.system(size: 12, weight: .medium))
            FoundText(text: RichText.piece("If no answer: ", font: Font.crew(.footnote).weight(.semibold), color: Palette.text2) + AttributedString(text), within: NSRange(location: 14, length: (text as NSString).length))
                .font(.crew(.footnote))
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Palette.text3)
    }
}

struct AnswerSheet: View {
    let message: Message
    let card: QuestionCard
    let agentName: String
    let onAnswer: (String) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var words: String = ""
    @State private var voice: VoiceDraft = VoiceDraft()
    @FocusState private var wordsFocused: Bool

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        let pending: OutboxItem? = QuestionCardModel.pending(in: model.outbox, agentId: message.agentId, questionId: card.questionId)
        let state: QuestionCardModel = QuestionCardModel(card: card, pending: pending, online: model.state.connection == .open)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                head
                MarkdownView(text: card.question)
                    .font(.crew(.sheetTitle))
                    .foregroundStyle(Palette.text)
                    .padding(.top, 14)
                if !card.context.isEmpty {
                    MarkdownView(text: card.context)
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                        .padding(.top, 6)
                }
                if state.showsRecommendation {
                    recommended(locked: state.locked)
                }
                if !state.options.isEmpty {
                    options(state)
                        .padding(.top, 12)
                }
                wordsRow(locked: state.locked)
                    .padding(.top, 12)
                if !card.ifNoAnswer.isEmpty {
                    IfNoAnswerLine(text: card.ifNoAnswer)
                        .padding(.horizontal, 4)
                        .padding(.top, 12)
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(Radius.sheet)
        .modifier(SheetSurface())
        .sheetSize(.form)
        .serverFileLinks(modal: true)
        .voiceAlerts(voice)
        .animation(.easeOut(duration: 0.2), value: voice.active)
        .onChange(of: inCall) { _, calling in
            if calling { voice.cancel() }
        }
        .onDisappear {
            voice.cancel()
        }
    }

    private var head: some View {
        HStack(spacing: 10) {
            AgentAvatar(agentId: message.agentId, name: agentName, size: AvatarSize.sheet)
            VStack(alignment: .leading, spacing: 0) {
                Text(agentName)
                    .font(.crew(.navTitle))
                    .foregroundStyle(Palette.text)
                Text(AnswerSheet.subtitle(task: card.task, time: TimeText.clock(message.createdDate)))
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Palette.text2)
                    .frame(width: 36, height: 36)
                    .background(Palette.muted, in: Circle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .accessibilityLabel("Close")
        }
    }

    static func subtitle(task: String, time: String) -> String {
        task.isEmpty ? time : task + " · " + time
    }

    static func yesTitle(_ recommendation: String) -> String {
        let plain: String = PlainText.from(markdown: recommendation)
        guard let first = plain.first else { return "Yes" }
        let head: String = first.lowercased()
        let rest: String = String(plain.dropFirst())
        return "Yes · " + head + rest
    }

    private func recommended(locked: Bool) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text("Recommended")
                .textRole(.tag)
                .foregroundStyle(Palette.accentText)
                .padding(.leading, 4)
            Button {
                send(Answers.yes)
            } label: {
                Text(AnswerSheet.yesTitle(card.recommendation))
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.onAccent)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .padding(.horizontal, 18)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: Metrics.sheetButtonHeight)
                    .background(Palette.accent, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            }
            .buttonStyle(PressScale())
            .disabled(locked || voice.active)
            .opacity(locked ? 0.5 : 1)
        }
        .padding(.top, 16)
    }

    private func options(_ state: QuestionCardModel) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(state.options.enumerated()), id: \.offset) { pair in
                if pair.offset > 0 {
                    Rectangle()
                        .fill(Palette.separator)
                        .frame(height: 0.5)
                        .padding(.leading, 16)
                }
                Button {
                    send(pair.element)
                } label: {
                    HStack(spacing: 12) {
                        Text(pair.element)
                            .font(.crew(.body))
                            .foregroundStyle(Palette.text)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "arrow.up")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Palette.text3)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: Metrics.sheetRowHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(SheetRowPress())
                .disabled(state.locked || voice.active)
            }
        }
        .background(Palette.sheetCell, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .opacity(state.locked ? 0.5 : 1)
    }

    @ViewBuilder
    private func wordsRow(locked: Bool) -> some View {
        let hasText: Bool = !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if voice.active {
            VoiceRecordingRow(draft: voice, onCancel: {
                voice.cancel()
            }, onSend: {
                sendVoice()
            })
            .padding(.horizontal, 9)
            .frame(height: Metrics.sheetRowHeight)
            .background(Palette.sheetCell, in: RoundedRectangle(cornerRadius: Metrics.sheetRowHeight / 2, style: .continuous))
            .transition(.opacity)
        } else {
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Answer in your words", text: $words, prompt: Text("Answer in your words").foregroundStyle(Palette.text3), axis: .vertical)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1...5)
                    .focused($wordsFocused)
                    .submitLabel(.send)
                    .onSubmit {
                        sendWords()
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .frame(minHeight: Metrics.sheetRowHeight)
                    .background(Palette.sheetCell, in: RoundedRectangle(cornerRadius: Metrics.sheetRowHeight / 2, style: .continuous))
                    .disabled(locked)
                if hasText {
                    Button {
                        sendWords()
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 19, weight: .bold))
                            .foregroundStyle(Palette.onAccent)
                            .frame(width: Metrics.sheetRowHeight, height: Metrics.sheetRowHeight)
                            .background(Palette.accent, in: Circle())
                    }
                    .buttonStyle(PressScale(scale: 0.92))
                    .disabled(locked)
                    .accessibilityLabel("Send answer")
                } else {
                    Button {
                        wordsFocused = false
                        voice.begin(blocked: { [model] in model.calls.session != nil })
                    } label: {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(Palette.accentText)
                            .frame(width: Metrics.sheetRowHeight, height: Metrics.sheetRowHeight)
                            .background(Palette.accentSoft, in: Circle())
                    }
                    .buttonStyle(PressScale(scale: 0.92))
                    .disabled(locked || inCall || voice.starting)
                    .accessibilityLabel("Answer by voice")
                }
            }
            .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hasText)
        }
    }

    private func send(_ value: String) {
        onAnswer(value)
        dismiss()
    }

    private func sendWords() {
        let value: String = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        words = ""
        send(value)
    }

    private func sendVoice() {
        guard let data = voice.finish() else { return }
        model.sendVoice(agentId: message.agentId, data: data, mime: VoiceRecorder.mime, questionId: card.questionId)
        dismiss()
    }
}

struct SheetSurface: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
        } else {
            content
                .presentationBackground(.thickMaterial)
        }
    }
}

struct SheetRowPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.pressed : Color.clear)
    }
}
