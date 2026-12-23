import SwiftUI
import CrewKit

enum StatusLabelStyle: Hashable {
    case tinted
    case dot
    case typing
}

struct StatusLabel: View {
    let line: AgentStatusLine
    var style: StatusLabelStyle = .tinted
    var role: TextRole = .caption

    var body: some View {
        HStack(spacing: 5) {
            switch style {
            case .dot:
                Circle()
                    .fill(Palette.status(line.tone))
                    .frame(width: 7, height: 7)
                Text(line.text)
                    .foregroundStyle(Palette.text2)
            case .typing where line.isActivity:
                TypingDots(color: activityColor, size: 5)
                Text(line.text)
                    .foregroundStyle(activityColor)
            case .tinted where line.isActivity:
                ActivityGlyph.text(line.activity ?? .thinking, label: line.text)
            default:
                Text(line.text)
                    .foregroundStyle(Palette.statusText(line.tone))
            }
        }
        .font(role.font)
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.text)
    }

    private var activityColor: Color {
        Palette.activity(line.activityTone ?? .accent)
    }
}

enum ActivityGlyph {
    static func symbol(_ kind: ActivityKind) -> String {
        switch kind {
        case .agents: return "person.2"
        case .web: return "globe"
        case .memory: return "book.closed"
        case .tools: return "terminal"
        default: return "lightbulb"
        }
    }

    static func text(_ kind: ActivityKind, label: String) -> Text {
        let color: Color = Palette.activity(kind.tone)
        let icon: Text = Text(Image(systemName: symbol(kind))).foregroundStyle(color)
        let words: Text = Text(verbatim: label).foregroundStyle(color)
        return Text("\(icon) \(words)")
    }
}

struct ActivityTag: View {
    let kind: ActivityKind

    var body: some View {
        ActivityGlyph.text(kind, label: kind.label)
            .font(.crew(.footnote).weight(.medium))
            .lineLimit(1)
            .padding(.leading, 9)
            .padding(.trailing, 11)
            .padding(.vertical, 4)
            .background(Palette.activitySoft(kind.tone), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
    }
}

struct TypingDots: View {
    var color: Color = Palette.text3
    var size: CGFloat = 6
    var spacing: CGFloat? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
            let t: Double = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: spacing ?? size * 0.6) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .fill(color)
                        .frame(width: size, height: size)
                        .opacity(TypingDots.opacity(t, index: index, still: reduceMotion))
                }
            }
        }
        .accessibilityHidden(true)
    }

    static func opacity(_ t: Double, index: Int, still: Bool) -> Double {
        if still {
            let steps: [Double] = [1, 0.7, 0.45]
            return steps[min(2, max(0, index))]
        }
        let cycle: Double = 1.2
        let local: Double = (t - Double(index) * 0.18).truncatingRemainder(dividingBy: cycle) / cycle
        let x: Double = local < 0 ? local + 1 : local
        let wave: Double = x < 0.5 ? x * 2 : (1 - x) * 2
        return 0.35 + 0.65 * wave
    }
}
