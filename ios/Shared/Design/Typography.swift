import SwiftUI

enum TextRole: CaseIterable {
    case largeTitle
    case title
    case sheetTitle
    case cardTitle
    case headline
    case body
    case bodyEmphasized
    case callout
    case subheadline
    case navTitle
    case footnote
    case footnoteEmphasized
    case caption
    case meta
    case tag
    case sectionHeader
    case mono

    var font: Font {
        switch self {
        case .largeTitle: return .largeTitle.weight(.bold)
        case .title: return .title.weight(.bold)
        case .sheetTitle: return .title2.weight(.bold)
        case .cardTitle: return .title3.weight(.semibold)
        case .headline: return .headline
        case .body: return .body
        case .bodyEmphasized: return .body.weight(.semibold)
        case .callout: return .callout
        case .subheadline: return .subheadline
        case .navTitle: return .subheadline.weight(.semibold)
        case .footnote: return .footnote
        case .footnoteEmphasized: return .footnote.weight(.semibold)
        case .caption: return .caption
        case .meta: return .caption2
        case .tag: return .caption2.weight(.bold)
        case .sectionHeader: return .footnote
        case .mono: return .system(.footnote, design: .monospaced)
        }
    }

    var uppercased: Bool {
        self == .tag || self == .sectionHeader
    }

    var tracking: CGFloat {
        switch self {
        case .tag: return 0.5
        case .sectionHeader: return 0.3
        default: return 0
        }
    }
}

extension Font {
    static func crew(_ role: TextRole) -> Font {
        role.font
    }
}

struct TextRoleModifier: ViewModifier {
    let role: TextRole

    func body(content: Content) -> some View {
        content
            .font(role.font)
            .tracking(role.tracking)
            .textCase(role.uppercased ? .uppercase : nil)
    }
}

extension View {
    func textRole(_ role: TextRole) -> some View {
        modifier(TextRoleModifier(role: role))
    }
}
