import SwiftUI
import CrewKit

enum MacWidth {
    static let card: CGFloat = CGFloat(BubbleWidth.card)
    static let column: CGFloat = 780
    static let page: CGFloat = 340
}

private struct MacBubbleCapKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private struct MacCardCapKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private struct MacBesideKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

extension EnvironmentValues {
    var macBubbleCap: CGFloat? {
        get { self[MacBubbleCapKey.self] }
        set { self[MacBubbleCapKey.self] = newValue }
    }

    var macCardCap: CGFloat? {
        get { self[MacCardCapKey.self] }
        set { self[MacCardCapKey.self] = newValue }
    }

    var macBeside: CGFloat? {
        get { self[MacBesideKey.self] }
        set { self[MacBesideKey.self] = newValue }
    }
}

struct MacBubbleCapReader: ViewModifier {
    nonisolated(unsafe) static var lastWidth: CGFloat = 0

    @State private var width: CGFloat = MacBubbleCapReader.lastWidth
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    private var beside: CGFloat {
        #if targetEnvironment(macCatalyst)
        return router?.filesShown == true ? 0 : MacWidth.page
        #else
        return MacWidth.page
        #endif
    }

    func body(content: Content) -> some View {
        let chat: Double = Double(width)
        let page: Double = Double(beside)
        content
            .environment(\.macBubbleCap, BubbleWidth.cap(chatWidth: chat, gutter: Double(Spacing.gutter), sideInset: Double(Spacing.bubbleSideInset), beside: page).map { CGFloat($0) })
            .environment(\.macCardCap, BubbleWidth.card(chatWidth: chat, sideInset: Double(Metrics.cardSideInset), beside: page).map { CGFloat($0) })
            .environment(\.macBeside, width > 0 ? max(width - CGFloat(page), 0) : nil)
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

#if targetEnvironment(macCatalyst)
struct MacBubbleCap: ViewModifier {
    let mine: Bool
    @Environment(\.macBubbleCap) private var cap

    func body(content: Content) -> some View {
        if mine {
            capped(content)
                .modifier(MacTrailShift(share: 1))
        } else {
            capped(content)
        }
    }

    @ViewBuilder
    private func capped(_ content: Content) -> some View {
        if let cap {
            content
                .frame(maxWidth: cap, alignment: mine ? .trailing : .leading)
        } else {
            content
        }
    }
}

struct MacCardCap: ViewModifier {
    @Environment(\.macCardCap) private var cap

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: cap ?? MacWidth.card, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct MacCentered: ViewModifier {
    @Environment(\.macBeside) private var beside

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: beside ?? .infinity)
            .frame(maxWidth: .infinity)
            .modifier(MacTrailShift(share: 0.5))
    }
}

struct MacTrailShift: ViewModifier {
    let share: CGFloat
    @Environment(MacRouter.self) private var router: MacRouter?

    func body(content: Content) -> some View {
        content
            .offset(x: -(router?.trail ?? 0) * share)
    }
}

struct MacTrailPadding: ViewModifier {
    let follows: Bool
    @Environment(MacRouter.self) private var router: MacRouter?

    func body(content: Content) -> some View {
        content
            .padding(.trailing, follows ? router?.trail ?? 0 : 0)
    }
}

struct MacTrailIndicators: ViewModifier {
    let follows: Bool
    @Environment(MacRouter.self) private var router: MacRouter?

    func body(content: Content) -> some View {
        content
            .contentMargins(.trailing, follows && router?.pageSettled == true && router?.filesShown != true ? MacWidth.page : 0, for: .scrollIndicators)
    }
}
#endif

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
    func macCardWidth() -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacCardCap())
        #else
        self
        #endif
    }

    @ViewBuilder
    func macCentered() -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacCentered())
        #else
        frame(maxWidth: .infinity)
        #endif
    }

    @ViewBuilder
    func macTrailShift(_ share: CGFloat) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacTrailShift(share: share))
        #else
        self
        #endif
    }

    @ViewBuilder
    func macTrailPadding(_ follows: Bool = true) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacTrailPadding(follows: follows))
        #else
        self
        #endif
    }

    @ViewBuilder
    func macTrailIndicators(_ follows: Bool) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacTrailIndicators(follows: follows))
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
