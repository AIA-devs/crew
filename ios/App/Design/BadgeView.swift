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
}

struct BadgeView: View {
    let count: Int
    var kind: BadgeKind = .unread
    var large: Bool = false
    var ring: Color? = nil
    @ScaledMetric(relativeTo: .footnote) private var regularHeight: CGFloat = 21
    @ScaledMetric(relativeTo: .subheadline) private var largeHeight: CGFloat = 24

    static func text(_ count: Int) -> String {
        count > 99 ? "99+" : "\(count)"
    }

    static func kind(for row: AgentRow) -> BadgeKind {
        row.counterIsAttention ? .attention : .unread
    }

    var body: some View {
        let height: CGFloat = large ? largeHeight : regularHeight
        let font: Font = large ? Font.subheadline.weight(.semibold) : Font.footnote.weight(.semibold)
        Text(BadgeView.text(count))
            .font(font)
            .monospacedDigit()
            .foregroundStyle(Palette.onAccent)
            .lineLimit(1)
            .padding(.horizontal, height * 0.29)
            .frame(minWidth: height, minHeight: height)
            .background(kind.color, in: Capsule())
            .padding(ring == nil ? 0 : 3)
            .background(ring ?? Color.clear, in: Capsule())
            .accessibilityLabel(BadgeView.accessibility(count, kind: kind))
    }

    static func accessibility(_ count: Int, kind: BadgeKind) -> String {
        switch kind {
        case .attention, .urgent: return count == 1 ? "1 needs you" : "\(count) need you"
        case .unread, .muted: return count == 1 ? "1 unread" : "\(count) unread"
        }
    }
}
