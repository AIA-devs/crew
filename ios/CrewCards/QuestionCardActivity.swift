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
            .foregroundStyle(question.urgent ? Palette.wait : Palette.text2)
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
                    Text(verbatim: question.question)
                        .font(.crew(.subheadline).weight(.semibold))
                        .foregroundStyle(Palette.text)
                        .lineLimit(2)
                        .padding(.top, 6)
                    if let line = question.recommendationLine {
                        Text(verbatim: line)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                            .padding(.top, Spacing.xxs)
                    }
                    CardButtons(question: question, height: 32)
                        .padding(.top, Spacing.s)
                }
            } else {
                CardWaiting(deck: deck)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 13)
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
                .foregroundStyle(deck.total > 0 ? Palette.wait : Palette.work)
            Text(verbatim: deck.waitingText)
                .font(.crew(.subheadline).weight(.semibold))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CardButtons: View {
    let question: CardQuestion
    let height: CGFloat

    var body: some View {
        let options: [String] = question.visibleOptions
        ViewThatFits(in: .horizontal) {
            row(Array(options.prefix(2)), fitted: true)
            row(Array(options.prefix(1)), fitted: true)
            row(Array(options.prefix(1)), fitted: false)
        }
    }

    private func row(_ options: [String], fitted: Bool) -> some View {
        HStack(spacing: Spacing.s) {
            Button(intent: AnswerCardIntent(answer: question.answer(Answers.yes))) {
                CardButtonLabel(text: "Yes", primary: true, fills: fitted, height: height)
            }
            .buttonStyle(.plain)
            .fixedSize(horizontal: !fitted, vertical: false)
            .accessibilityLabel(Text(verbatim: question.recommendation.isEmpty ? "Yes" : "Yes: " + question.recommendation))
            ForEach(options, id: \.self) { (option: String) in
                Button(intent: AnswerCardIntent(answer: question.answer(option))) {
                    CardButtonLabel(text: option, primary: false, fills: !fitted, height: height)
                }
                .buttonStyle(.plain)
                .fixedSize(horizontal: fitted, vertical: false)
            }
        }
    }
}

struct CardButtonLabel: View {
    let text: String
    let primary: Bool
    let fills: Bool
    let height: CGFloat

    var body: some View {
        Text(verbatim: text)
            .font(.crew(.subheadline).weight(primary ? .semibold : .medium))
            .foregroundStyle(primary ? Palette.onAccent : Palette.text)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, primary ? 18 : 14)
            .frame(maxWidth: fills ? .infinity : nil)
            .frame(height: height)
            .background(primary ? Palette.accent : Palette.muted, in: Capsule())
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
                    .foregroundStyle(Palette.wait)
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
            .foregroundStyle(Palette.wait)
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
            .foregroundStyle(Palette.wait)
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
                VStack(alignment: .leading, spacing: Spacing.s) {
                    Text(verbatim: question.question)
                        .font(.crew(.subheadline).weight(.semibold))
                        .foregroundStyle(Palette.text)
                        .lineLimit(2)
                    CardButtons(question: question, height: 30)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .environment(\.colorScheme, .dark)
    }
}
