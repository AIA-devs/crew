import SwiftUI

struct CardShadow: ViewModifier {
    func body(content: Content) -> some View {
        content
            .shadow(color: Palette.cardShadow, radius: 1, x: 0, y: 1)
    }
}

extension View {
    func cardShadow() -> some View {
        modifier(CardShadow())
    }

    func hairline(_ edge: VerticalEdge, color: Color = Palette.separator) -> some View {
        overlay(alignment: edge == .top ? .top : .bottom) {
            Rectangle()
                .fill(color)
                .frame(height: 0.5)
        }
    }

    func barBackground() -> some View {
        background {
            ZStack {
                Rectangle().fill(.ultraThinMaterial)
                Palette.canvas.opacity(0.78)
            }
            .ignoresSafeArea(edges: [.top, .bottom])
        }
    }
}

struct ConfirmButton: View {
    let title: String
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            if #available(iOS 26, *) {
                Text(title)
                    .foregroundStyle(isEnabled ? Palette.onAccent : Palette.text3)
            } else {
                Text(title)
            }
        }
    }
}

struct PressScale: ButtonStyle {
    var scale: CGFloat = 0.96

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? scale : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct DimOnPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}
