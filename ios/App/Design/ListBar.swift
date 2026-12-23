import SwiftUI

enum ListBar {
    static func button(_ width: CGFloat) -> CGFloat {
        width < 390 ? 37 : 40
    }

    static func leading(_ width: CGFloat, buttons: Int) -> CGFloat {
        max(0, width - CGFloat(buttons) * button(width) - 76)
    }
}

struct WidthLimit: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: proposal.height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: width, height: proposal.height))
    }
}

struct ListBarButton: ButtonStyle {
    let width: CGFloat
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 17))
            .imageScale(.large)
            .foregroundStyle(Palette.text)
            .frame(width: width, height: 36)
            .contentShape(Rectangle())
            .opacity(!isEnabled ? 0.35 : configuration.isPressed ? 0.5 : 1)
    }
}
