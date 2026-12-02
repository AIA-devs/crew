import SwiftUI
import UIKit
import CoreText
import CrewKit

extension UIColor {
    convenience init(crewHex hex: UInt32, alpha: CGFloat = 1) {
        let red: CGFloat = CGFloat((hex >> 16) & 0xFF) / 255
        let green: CGFloat = CGFloat((hex >> 8) & 0xFF) / 255
        let blue: CGFloat = CGFloat(hex & 0xFF) / 255
        self.init(red: red, green: green, blue: blue, alpha: alpha)
    }

    static func crew(light: UInt32, dark: UInt32, lightAlpha: CGFloat = 1, darkAlpha: CGFloat = 1) -> UIColor {
        UIColor { (traits: UITraitCollection) -> UIColor in
            if traits.userInterfaceStyle == .dark {
                return UIColor(crewHex: dark, alpha: darkAlpha)
            }
            return UIColor(crewHex: light, alpha: lightAlpha)
        }
    }
}

extension Color {
    static func crew(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor.crew(light: light, dark: dark))
    }

    static func crew(light: UInt32, dark: UInt32, lightAlpha: CGFloat, darkAlpha: CGFloat) -> Color {
        Color(uiColor: UIColor.crew(light: light, dark: dark, lightAlpha: lightAlpha, darkAlpha: darkAlpha))
    }

    static func hex(_ value: UInt32, _ alpha: Double = 1) -> Color {
        Color(uiColor: UIColor(crewHex: value, alpha: CGFloat(alpha)))
    }
}

enum Palette {
    static let canvas: Color = Color.crew(light: 0xF2F2EF, dark: 0x0E0E10)
    static let sidebar: Color = Color.crew(light: 0xFAFAF8, dark: 0x161618)
    static let surface: Color = Color.crew(light: 0xFFFFFF, dark: 0x1E1E22)
    static let elevated: Color = Color.crew(light: 0xFFFFFF, dark: 0x27272C)
    static let muted: Color = Color.crew(light: 0xEDEDEA, dark: 0x2A2A2F)
    static let hover: Color = Color.crew(light: 0x18181B, dark: 0xFFFFFF, lightAlpha: 0.045, darkAlpha: 0.045)
    static let selected: Color = Color.crew(light: 0xE9E9FB, dark: 0x25254A)
    static let border: Color = Color.crew(light: 0xE5E5E1, dark: 0x2B2B30)
    static let borderStrong: Color = Color.crew(light: 0xD4D4CF, dark: 0x3A3A40)
    static let text: Color = Color.crew(light: 0x18181B, dark: 0xEDEDEF)
    static let text2: Color = Color.crew(light: 0x6C6C74, dark: 0xA1A1AA)
    static let text3: Color = Color.crew(light: 0x9E9EA6, dark: 0x6E6E77)
    static let accent: Color = Color.crew(light: 0x5B5BD6, dark: 0x7B7BEF)
    static let accentSoft: Color = Color.crew(light: 0xECECFC, dark: 0x26264D)
    static let accentText: Color = Color.crew(light: 0x4747C2, dark: 0xA9A9FF)
    static let me: Color = Color.crew(light: 0xE4E4FA, dark: 0x30305E)
    static let agent: Color = Color.crew(light: 0xFFFFFF, dark: 0x1F1F24)
    static let wait: Color = Color.crew(light: 0xD98200, dark: 0xF5A524)
    static let waitSoft: Color = Color.crew(light: 0xFDF2DF, dark: 0x3A2A0E)
    static let work: Color = Color.crew(light: 0x1E9E57, dark: 0x3DD68C)
    static let workSoft: Color = Color.crew(light: 0xE2F4E9, dark: 0x113021)
    static let quiet: Color = Color.crew(light: 0xA3A3AB, dark: 0x63636B)
    static let urgent: Color = Color.crew(light: 0xE5484D, dark: 0xFF6369)
    static let urgentSoft: Color = Color.crew(light: 0xFDECEC, dark: 0x3C1719)
    static let green: Color = Color.hex(0x30A46C)
    static let red: Color = Color.hex(0xE5484D)
    static let refresh: Color = Color.crew(light: 0x8B8BF0, dark: 0xA9A9FF)
    static let bar: Color = Color.crew(light: 0xFAFAF8, dark: 0x161618, lightAlpha: 0.8, darkAlpha: 0.8)
    static let meWave: Color = Color.crew(light: 0xBDBDEE, dark: 0x5A5AA0)
    static let code: Color = Color.crew(light: 0xEDEDEA, dark: 0x2A2A2F)
    static let shadowNear: Color = Color.crew(light: 0x000000, dark: 0x000000, lightAlpha: 0.04, darkAlpha: 0)
    static let shadowFar: Color = Color.crew(light: 0x000000, dark: 0x000000, lightAlpha: 0.05, darkAlpha: 0)
    static let popShadow: Color = Color.crew(light: 0x000000, dark: 0x000000, lightAlpha: 0.14, darkAlpha: 0.5)
    static let placeholderTop: Color = Color.hex(0xA9AEB9)
    static let placeholderBottom: Color = Color.hex(0x858A95)

    static let attention: Color = wait
    static let agentBubble: Color = agent
    static let andreiBubble: Color = me
    static let chatBackground: Color = canvas

    static func dot(_ dot: StatusDot) -> Color {
        switch dot {
        case .wait: return wait
        case .work, .call: return work
        case .quiet: return quiet
        case .refresh: return refresh
        case .error: return urgent
        }
    }

    static func tone(_ tone: SubTone) -> Color {
        switch tone {
        case .wait: return wait
        case .run: return work
        case .fail, .warn: return urgent
        case .done, .idle, .stopped, .queued: return quiet
        }
    }

    static func toneSoft(_ tone: SubTone) -> Color {
        switch tone {
        case .wait: return waitSoft
        case .run: return workSoft
        case .fail, .warn: return urgentSoft
        case .done, .idle, .stopped, .queued: return muted
        }
    }
}

enum CrewWeight {
    case regular
    case medium
    case semibold
    case bold

    var postScriptName: String {
        switch self {
        case .regular: return "Inter-Regular"
        case .medium: return "Inter-Medium"
        case .semibold: return "Inter-SemiBold"
        case .bold: return "Inter-Bold"
        }
    }

    var uiWeight: UIFont.Weight {
        switch self {
        case .regular: return .regular
        case .medium: return .medium
        case .semibold: return .semibold
        case .bold: return .bold
        }
    }
}

enum CrewFonts {
    static let files: [String] = ["Inter-Regular", "Inter-Medium", "Inter-SemiBold", "Inter-Bold", "Inter-Italic", "Inter-SemiBoldItalic"]
    @MainActor private static var registered: Bool = false

    @MainActor
    static func register() {
        if registered { return }
        registered = true
        for name in files {
            guard UIFont(name: name, size: 12) == nil else { continue }
            let url: URL? = Bundle.main.url(forResource: name, withExtension: "ttf") ?? Bundle.main.url(forResource: name, withExtension: "ttf", subdirectory: "Fonts")
            if let url {
                _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
        let title: UIFont = uiFont(17, .semibold)
        let appearance = UINavigationBar.appearance()
        appearance.titleTextAttributes = [.font: title]
    }

    static func uiFont(_ size: CGFloat, _ weight: CrewWeight) -> UIFont {
        UIFont(name: weight.postScriptName, size: size) ?? UIFont.systemFont(ofSize: size, weight: weight.uiWeight)
    }

    static func style(for size: CGFloat) -> Font.TextStyle {
        if size >= 30 { return .largeTitle }
        if size >= 26 { return .title }
        if size >= 21 { return .title2 }
        if size >= 19 { return .title3 }
        if size >= 17 { return .body }
        if size >= 16 { return .callout }
        if size >= 14 { return .subheadline }
        if size >= 13 { return .footnote }
        if size >= 12 { return .caption }
        return .caption2
    }
}

extension Font {
    static func crew(_ size: CGFloat, _ weight: CrewWeight = .regular) -> Font {
        Font.custom(weight.postScriptName, size: size, relativeTo: CrewFonts.style(for: size))
    }

    static func crewFixed(_ size: CGFloat, _ weight: CrewWeight = .regular) -> Font {
        Font.custom(weight.postScriptName, fixedSize: size)
    }

    static func crewMono(_ size: CGFloat) -> Font {
        Font.system(size: size, weight: .regular, design: .monospaced)
    }
}

struct CardShadow: ViewModifier {
    func body(content: Content) -> some View {
        content
            .shadow(color: Palette.shadowNear, radius: 1, x: 0, y: 1)
            .shadow(color: Palette.shadowFar, radius: 10, x: 0, y: 6)
    }
}

extension View {
    func cardShadow() -> some View {
        modifier(CardShadow())
    }

    func hairline(_ edge: VerticalEdge, color: Color = Palette.borderStrong) -> some View {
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
                Palette.bar
            }
            .ignoresSafeArea(edges: [.top, .bottom])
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

enum CrewTheme: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    static let key: String = "crew.theme"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .system: return "Auto"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    var icon: String {
        switch self {
        case .system: return "iphone"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }

    var scheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

enum TimeText {
    static func short(_ date: Date?) -> String {
        ChatDay.listTime(date, now: Date(), calendar: Calendar.current)
    }

    static func clock(_ date: Date?) -> String {
        ChatDay.clock(date, calendar: Calendar.current)
    }

    static func duration(from start: String, to end: String?) -> String? {
        guard let startDate = CrewDate.parse(start), let end, let endDate = CrewDate.parse(end) else { return nil }
        return ChatDay.duration(endDate.timeIntervalSince(startDate))
    }
}

enum RichText {
    static func attributed(_ spans: [InlineSpan]) -> AttributedString {
        var result: AttributedString = AttributedString()
        for span in spans {
            var part: AttributedString = AttributedString(span.text)
            var intent: InlinePresentationIntent = []
            if span.bold { intent.insert(.stronglyEmphasized) }
            if span.italic { intent.insert(.emphasized) }
            if span.code { intent.insert(.code) }
            if span.strike { intent.insert(.strikethrough) }
            if !intent.isEmpty {
                part.inlinePresentationIntent = intent
            }
            if span.code {
                part.backgroundColor = Palette.code
            }
            if let link = span.link {
                part.link = link
                part.foregroundColor = Palette.accentText
                part.underlineStyle = Text.LineStyle.single
            }
            result.append(part)
        }
        return result
    }

    static func inline(_ text: String) -> AttributedString {
        attributed(MarkdownParser.inline(text))
    }

    static func linkified(_ text: String) -> AttributedString {
        attributed(MarkdownParser.linkify(text))
    }
}

enum Markdown {
    static func attributed(_ text: String) -> AttributedString {
        RichText.inline(text)
    }
}
