import SwiftUI
import CrewKit

enum MacWidth {
    static let card: CGFloat = 640
    static let column: CGFloat = 780
}

private struct MacBubbleCapKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private struct MacChatWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private struct MacDeckWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private struct MacPaneWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

extension EnvironmentValues {
    var macBubbleCap: CGFloat? {
        get { self[MacBubbleCapKey.self] }
        set { self[MacBubbleCapKey.self] = newValue }
    }

    var macChatWidth: CGFloat? {
        get { self[MacChatWidthKey.self] }
        set { self[MacChatWidthKey.self] = newValue }
    }

    var macDeckWidth: CGFloat? {
        get { self[MacDeckWidthKey.self] }
        set { self[MacDeckWidthKey.self] = newValue }
    }

    var macPaneWidth: CGFloat? {
        get { self[MacPaneWidthKey.self] }
        set { self[MacPaneWidthKey.self] = newValue }
    }
}

struct MacBubbleCapReader: ViewModifier {
    nonisolated(unsafe) static var lastWidth: CGFloat = 0

    @State private var width: CGFloat = MacBubbleCapReader.lastWidth
    @Environment(\.macChatWidth) private var target: CGFloat?

    func body(content: Content) -> some View {
        content
            .environment(\.macBubbleCap, BubbleWidth.cap(chatWidth: Double(target ?? width), gutter: Double(Spacing.gutter), sideInset: Double(Spacing.bubbleSideInset)).map { CGFloat($0) })
            .onGeometryChange(for: CGFloat.self) { (proxy: GeometryProxy) in
                proxy.size.width
            } action: { (value: CGFloat) in
                MacBubbleCapReader.lastWidth = value
                if width != value {
                    width = value
                }
            }
    }
}

struct MacBubbleCap: ViewModifier {
    let mine: Bool
    @Environment(\.macBubbleCap) private var cap

    func body(content: Content) -> some View {
        if let cap {
            content
                .frame(maxWidth: cap, alignment: mine ? .trailing : .leading)
        } else {
            content
        }
    }
}

extension View {
    @ViewBuilder
    func macReadableWidth(_ width: CGFloat, alignment: Alignment = .center) -> some View {
        #if targetEnvironment(macCatalyst)
        self
            .frame(maxWidth: width, alignment: alignment)
            .frame(maxWidth: .infinity, alignment: alignment)
        #else
        self
        #endif
    }

    @ViewBuilder
    func macBubbleWidth(mine: Bool) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacBubbleCap(mine: mine))
        #else
        self
        #endif
    }

    @ViewBuilder
    func macBubbleCapReader() -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacBubbleCapReader())
        #else
        self
        #endif
    }
}
