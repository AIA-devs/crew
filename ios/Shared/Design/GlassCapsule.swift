import SwiftUI

struct GlassSurface<S: InsettableShape>: ViewModifier {
    let shape: S
    var interactive: Bool = false
    var tint: Color? = nil
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            if interactive {
                content
                    .glassEffect(GlassSurface.glass(interactive: true, tint: tint), in: shape)
                    .contentShape(shape)
            } else {
                content
                    .glassEffect(GlassSurface.glass(interactive: false, tint: tint), in: shape)
            }
        } else {
            content
                .background { fallback }
                .contentShape(shape)
        }
    }

    @available(iOS 26, *)
    static func glass(interactive: Bool, tint: Color?) -> Glass {
        var glass: Glass = Glass.regular
        if let tint {
            glass = glass.tint(tint)
        }
        if interactive {
            glass = glass.interactive()
        }
        return glass
    }

    @ViewBuilder
    private var fallback: some View {
        if reduceTransparency {
            shape
                .fill(Palette.glassSolid)
                .overlay(shape.strokeBorder(Palette.glassEdge, lineWidth: 0.5))
        } else {
            ZStack {
                shape.fill(.ultraThinMaterial)
                shape.fill(tint.map { $0.opacity(0.35) } ?? Palette.glass)
                shape.strokeBorder(Palette.glassEdge, lineWidth: 0.5)
            }
            .shadow(color: Palette.glassShadow, radius: 12, x: 0, y: 8)
        }
    }
}

struct GlassCapsule<Content: View>: View {
    var interactive: Bool
    var tint: Color?
    let content: Content

    init(interactive: Bool = false, tint: Color? = nil, @ViewBuilder content: () -> Content) {
        self.interactive = interactive
        self.tint = tint
        self.content = content()
    }

    var body: some View {
        content
            .modifier(GlassSurface(shape: Capsule(), interactive: interactive, tint: tint))
    }
}

extension View {
    func glassCapsule(interactive: Bool = false, tint: Color? = nil) -> some View {
        modifier(GlassSurface(shape: Capsule(), interactive: interactive, tint: tint))
    }

    func glassSurface<S: InsettableShape>(_ shape: S, interactive: Bool = false, tint: Color? = nil) -> some View {
        modifier(GlassSurface(shape: shape, interactive: interactive, tint: tint))
    }
}
