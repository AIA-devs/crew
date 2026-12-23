import ActivityKit
import SwiftUI
import WidgetKit
import CrewKit

struct QuestionCardActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CrewCardAttributes.self) { (context: ActivityViewContext<CrewCardAttributes>) in
            CardLockScreen(deck: context.state)
                .activityBackgroundTint(Palette.surface)
                .activitySystemActionForegroundColor(Palette.text2)
                .widgetURL(context.state.current?.link.url)
        } dynamicIsland: { (context: ActivityViewContext<CrewCardAttributes>) in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    CardIslandAvatar(question: context.state.current, size: AvatarSize.header)
                        .padding(.leading, Spacing.xs)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    CardIslandCounter(deck: context.state)
                        .padding(.trailing, Spacing.xs)
                }
                DynamicIslandExpandedRegion(.center) {
                    CardIslandTitle(deck: context.state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    CardIslandBody(deck: context.state)
                }
            } compactLeading: {
                CardIslandAvatar(question: context.state.current, size: AvatarSize.island)
            } compactTrailing: {
                CardIslandCount(total: context.state.total)
            } minimal: {
                CardIslandMinimal(total: context.state.total)
            }
            .widgetURL(context.state.current?.link.url)
            .keylineTint(Palette.wait)
        }
    }
}

@MainActor
enum CardText {
    static func tagLine(_ question: CardQuestion) -> Text {
        let tag: Text = Text(verbatim: question.tag)
            .fontWeight(question.urgent ? Font.Weight.semibold : Font.Weight.regular)
            .foregroundStyle(question.urgent ? Palette.waitText : Palette.text2)
        if question.task.isEmpty {
            return tag
        }
        return Text("\(tag) · \(Text(verbatim: question.task))")
    }

    static func header(_ question: CardQuestion) -> Text {
        let name: Text = Text(verbatim: question.agentName)
            .fontWeight(.semibold)
            .foregroundStyle(Palette.text)
        return Text("\(name) · \(tagLine(question))")
    }
}

struct CardLockScreen: View {
    let deck: CardDeck

    var body: some View {
        Group {
            if let question = deck.current {
                VStack(alignment: .leading, spacing: 0) {
                    CardHeader(question: question, counter: deck.counter)
                    CardBody(question: question, height: CardMetrics.lockBody, button: CardMetrics.lockButton)
                        .padding(.top, 6)
                }
            } else {
                CardWaiting(deck: deck)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, CardMetrics.lockPadding)
        .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

struct CardHeader: View {
    let question: CardQuestion
    let counter: String?

    var body: some View {
        HStack(spacing: Spacing.s) {
            AgentAvatar(agentId: question.agentId, name: question.agentName, size: AvatarSize.island)
            CardText.header(question)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let counter {
                Text(verbatim: counter)
                    .font(.crew(.caption).weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
            }
        }
    }
}

struct CardWaiting: View {
    let deck: CardDeck

    var body: some View {
        HStack(spacing: Spacing.s) {
            Image(systemName: deck.total > 0 ? "questionmark.bubble.fill" : "checkmark.circle.fill")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(deck.total > 0 ? Palette.waitText : Palette.workText)
            Text(verbatim: deck.waitingText)
                .font(.crew(.subheadline).weight(.semibold))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

enum CardMetrics {
    static let lockPadding: CGFloat = 12
    static let lockBody: CGFloat = 104
    static let lockButton: CGFloat = 30
    static let islandBody: CGFloat = 84
    static let islandButton: CGFloat = 28
    static let gap: CGFloat = 6
    static let unfit: CGFloat = 10_000
}

struct CardFit: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let content = subviews.first else { return .zero }
        return content.sizeThatFits(ProposedViewSize(width: proposal.width, height: height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}

struct CardBody: View {
    let question: CardQuestion
    let height: CGFloat
    let button: CGFloat

    var body: some View {
        let choices: [CardChoice] = question.choices
        CardFit(height: height) {
            ViewThatFits(in: .vertical) {
                ForEach(CardLayout.candidates(for: choices.count), id: \.self) { (layout: CardLayout) in
                    CardArrangement(question: question, layout: layout, rows: layout.rows(choices), button: button)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CardArrangement: View {
    let question: CardQuestion
    let layout: CardLayout
    let rows: [[CardCell]]
    let button: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text(verbatim: question.question)
                .font(.crew(.subheadline).weight(.semibold))
                .foregroundStyle(Palette.text)
                .lineLimit(layout.questionLines)
                .frame(maxWidth: .infinity, alignment: .leading)
            if layout.style == .row {
                ViewThatFits(in: .horizontal) {
                    CardRow(question: question, cells: rows.first ?? [], style: layout.style, button: button)
                    Color.clear
                        .frame(width: 0, height: CardMetrics.unfit)
                }
            } else {
                VStack(alignment: .leading, spacing: CardMetrics.gap) {
                    ForEach(rows.indices, id: \.self) { (index: Int) in
                        CardRow(question: question, cells: rows[index], style: layout.style, button: button)
                    }
                }
            }
        }
    }
}

struct CardRow: View {
    let question: CardQuestion
    let cells: [CardCell]
    let style: CardLayout.Style
    let button: CGFloat

    var body: some View {
        HStack(spacing: style.isGrid ? CardMetrics.gap : Spacing.s) {
            ForEach(cells.indices, id: \.self) { (index: Int) in
                CardCellView(question: question, cell: cells[index], style: style, button: button)
            }
            if style.isGrid && cells.count == 1 {
                Color.clear
                    .frame(maxWidth: .infinity, maxHeight: 1)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct CardCellView: View {
    let question: CardQuestion
    let cell: CardCell
    let style: CardLayout.Style
    let button: CGFloat

    var body: some View {
        switch cell {
        case .choice(let choice):
            Button(intent: AnswerCardIntent(answer: question.answer(choice.value))) {
                CardCellLabel(text: choice.label, look: choice.recommended ? .primary : .muted, lines: style.labelLines, small: style.isGrid, height: button)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityLabel(Text(verbatim: choice.recommended ? "Recommended: " + choice.label : choice.label))
        case .chip(let text):
            CardCellLabel(text: text, look: .chip, lines: 1, small: style.isGrid, height: button)
                .frame(maxWidth: style.isGrid ? .infinity : nil, maxHeight: .infinity)
                .fixedSize(horizontal: !style.isGrid, vertical: false)
        }
    }
}

struct CardCellLabel: View {
    enum Look {
        case primary
        case muted
        case chip
    }

    let text: String
    let look: Look
    let lines: Int
    let small: Bool
    let height: CGFloat

    var body: some View {
        let shape: RoundedRectangle = RoundedRectangle(cornerRadius: Radius.smallButton, style: .continuous)
        Text(verbatim: text)
            .font(.crew(small ? .footnote : .subheadline).weight(look == .primary ? .semibold : .medium))
            .foregroundStyle(ink)
            .multilineTextAlignment(.center)
            .lineLimit(lines)
            .truncationMode(.tail)
            .padding(.horizontal, 12)
            .padding(.vertical, Spacing.xs)
            .frame(maxWidth: .infinity, minHeight: height, maxHeight: .infinity)
            .background(fill, in: shape)
            .overlay {
                if look == .chip {
                    shape.strokeBorder(Palette.separator, lineWidth: 1)
                }
            }
    }

    private var ink: Color {
        switch look {
        case .primary: return Palette.onAccent
        case .muted: return Palette.text
        case .chip: return Palette.text2
        }
    }

    private var fill: Color {
        switch look {
        case .primary: return Palette.accent
        case .muted: return Palette.muted
        case .chip: return Color.clear
        }
    }
}

struct CardIslandAvatar: View {
    let question: CardQuestion?
    let size: CGFloat

    var body: some View {
        Group {
            if let question {
                AgentAvatar(agentId: question.agentId, name: question.agentName, size: size)
            } else {
                Image(systemName: "questionmark.bubble.fill")
                    .font(.system(size: size * 0.6, weight: .semibold))
                    .foregroundStyle(Palette.waitText)
                    .frame(width: size, height: size)
            }
        }
        .environment(\.colorScheme, .dark)
    }
}

struct CardIslandCount: View {
    let total: Int

    var body: some View {
        Text(verbatim: "\(total)")
            .font(.crew(.footnote).weight(.bold))
            .monospacedDigit()
            .foregroundStyle(Palette.waitText)
            .environment(\.colorScheme, .dark)
    }
}

struct CardIslandMinimal: View {
    let total: Int

    var body: some View {
        Group {
            if total > 1 {
                CardIslandCount(total: total)
            } else {
                Circle()
                    .fill(Palette.wait)
                    .frame(width: 10, height: 10)
            }
        }
        .environment(\.colorScheme, .dark)
    }
}

struct CardIslandCounter: View {
    let deck: CardDeck

    var body: some View {
        Text(verbatim: deck.counter ?? "")
            .font(.crew(.caption).weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Palette.waitText)
            .environment(\.colorScheme, .dark)
    }
}

struct CardIslandTitle: View {
    let deck: CardDeck

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            if let question = deck.current {
                Text(verbatim: question.agentName)
                    .font(.crew(.navTitle))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                CardText.tagLine(question)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            } else {
                Text(verbatim: deck.waitingText)
                    .font(.crew(.navTitle))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .environment(\.colorScheme, .dark)
    }
}

struct CardIslandBody: View {
    let deck: CardDeck

    var body: some View {
        Group {
            if let question = deck.current {
                CardBody(question: question, height: CardMetrics.islandBody, button: CardMetrics.islandButton)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .environment(\.colorScheme, .dark)
    }
}
