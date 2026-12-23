import SwiftUI
import CrewKit

enum BadgeKind: Hashable {
    case attention
    case unread
    case urgent
    case muted

    var color: Color {
        switch self {
        case .attention: return Palette.wait
        case .unread: return Palette.accent
        case .urgent: return Palette.urgent
        case .muted: return Palette.quiet
        }
    }

    var ink: Color {
        switch self {
        case .attention: return Palette.onWait
        case .unread: return Palette.onAccent
        case .urgent: return Palette.onUrgent
        case .muted: return Color.white
        }
    }
}

struct BadgeView: View {
    let count: Int
    var kind: BadgeKind = .unread
    @ScaledMetric(relativeTo: .footnote) private var height: CGFloat = 21

    static func text(_ count: Int) -> String {
        count > 99 ? "99+" : "\(count)"
    }

    static func kind(for row: AgentRow) -> BadgeKind {
        row.counterIsAttention ? .attention : .unread
    }

    var body: some View {
        Text(BadgeView.text(count))
            .font(Font.footnote.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(kind.ink)
            .lineLimit(1)
            .padding(.horizontal, height * 0.29)
            .frame(minWidth: height, minHeight: height)
            .background(kind.color, in: RoundedRectangle(cornerRadius: height / 3, style: .continuous))
            .accessibilityLabel(BadgeView.accessibility(count, kind: kind))
    }

    static func accessibility(_ count: Int, kind: BadgeKind) -> String {
        switch kind {
        case .attention, .urgent: return count == 1 ? "1 needs you" : "\(count) need you"
        case .unread, .muted: return count == 1 ? "1 unread" : "\(count) unread"
        }
    }
}
