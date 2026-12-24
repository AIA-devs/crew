import SwiftUI
import UIKit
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

enum PaletteUI {
    static let muted: UIColor = UIColor.crew(light: 0xE9E9E3, dark: 0x2A2A30)
    static let separator: UIColor = UIColor.crew(light: 0x17171C, dark: 0xFFFFFF, lightAlpha: 0.12, darkAlpha: 0.10)
    static let text: UIColor = UIColor.crew(light: 0x17171C, dark: 0xEEEEEA)
    static let text2: UIColor = UIColor.crew(light: 0x66666C, dark: 0xA2A2A6)
    static let text3: UIColor = UIColor.crew(light: 0x96969B, dark: 0x707076)
    static let accentText: UIColor = UIColor.crew(light: 0x4D6500, dark: 0xC9F24E)
    static let accentSoft: UIColor = UIColor.crew(light: 0xEEF6D6, dark: 0x262C17)
    static let selection: UIColor = UIColor.crew(light: 0xC9F24E, dark: 0xC9F24E, lightAlpha: 0.5, darkAlpha: 0.3)
    static let found: UIColor = UIColor.crew(light: 0x9DC414, dark: 0xC9F24E, lightAlpha: 0.32, darkAlpha: 0.28)
    static let foundNow: UIColor = UIColor.crew(light: 0xB4E12E, dark: 0xC9F24E)
    static let onFound: UIColor = UIColor(crewHex: 0x17171C)
}

enum Palette {
    static let canvas: Color = Color.crew(light: 0xF3F3EE, dark: 0x0F0F12)
    static let surface: Color = Color.crew(light: 0xFFFFFF, dark: 0x1B1B20)
    static let cell: Color = Color.crew(light: 0xFFFFFF, dark: 0x1B1B20)
    static let muted: Color = Color(uiColor: PaletteUI.muted)
    static let separator: Color = Color(uiColor: PaletteUI.separator)
    static let pressed: Color = Color.crew(light: 0x17171C, dark: 0xFFFFFF, lightAlpha: 0.045, darkAlpha: 0.06)
    static let rowHover: Color = Color.crew(light: 0xE9E9E2, dark: 0x232328)
    static let selected: Color = Color.crew(light: 0xE8F0CC, dark: 0x272D18)

    static let text: Color = Color(uiColor: PaletteUI.text)
    static let text2: Color = Color(uiColor: PaletteUI.text2)
    static let text3: Color = Color(uiColor: PaletteUI.text3)

    static let lime: Color = Color.hex(0xC9F24E)
    static let coal: Color = Color.hex(0x17171C)
    static let tint: Color = text
    static let accent: Color = Color.crew(light: 0x17171C, dark: 0xC9F24E)
    static let accentSoft: Color = Color(uiColor: PaletteUI.accentSoft)
    static let accentText: Color = Color(uiColor: PaletteUI.accentText)
    static let onAccent: Color = Color.crew(light: 0xD3F56B, dark: 0x17171C)
    static let tag: Color = Color.crew(light: 0xC9F24E, dark: 0x38431A)
    static let onTag: Color = Color.crew(light: 0x17171C, dark: 0xD3F56B)
    static let switchOn: Color = Color.crew(light: 0x17171C, dark: 0x8DAE2C)
    static let swipe: Color = Color.crew(light: 0x17171C, dark: 0x5E7715)
    static let flash: Color = Color.crew(light: 0xC9F24E, dark: 0xC9F24E, lightAlpha: 0.38, darkAlpha: 0.16)

    static let me: Color = Color.crew(light: 0xE0F0AC, dark: 0x36411A)
    static let agent: Color = Color.crew(light: 0xFFFFFF, dark: 0x1F1F25)
    static let metaMe: Color = Color.crew(light: 0x586730, dark: 0xAEBD7C)
    static let tick: Color = Color.crew(light: 0x75854A, dark: 0x8B9862)
    static let read: Color = accentText
    static let wave: Color = Color.crew(light: 0x93A957, dark: 0x7C8E48)
    static let quote: Color = Color.crew(light: 0x4D6500, dark: 0xC9F24E, lightAlpha: 0.10, darkAlpha: 0.10)
    static let found: Color = Color(uiColor: PaletteUI.found)
    static let foundNow: Color = Color(uiColor: PaletteUI.foundNow)
    static let onFound: Color = Color(uiColor: PaletteUI.onFound)
    static let unreadDivider: Color = Color.crew(light: 0xC9F24E, dark: 0xC9F24E, lightAlpha: 0.3, darkAlpha: 0.12)

    static let wait: Color = Color.crew(light: 0xD98200, dark: 0xF5A524)
    static let waitText: Color = Color.crew(light: 0x955300, dark: 0xF5A524)
    static let onWait: Color = coal
    static let waitSoft: Color = Color.crew(light: 0xFDF2DF, dark: 0x3A2A0E)
    static let work: Color = Color.crew(light: 0x12866B, dark: 0x38CFA4)
    static let workText: Color = Color.crew(light: 0x0F7A61, dark: 0x38CFA4)
    static let onWork: Color = Color.crew(light: 0xFFFFFF, dark: 0x17171C)
    static let workSoft: Color = Color.crew(light: 0xDCF1EA, dark: 0x10302A)
    static let quiet: Color = Color.crew(light: 0xA3A3AB, dark: 0x63636B)
    static let refresh: Color = Color.crew(light: 0x5C8DB8, dark: 0x86B4DA)
    static let refreshText: Color = Color.crew(light: 0x386A94, dark: 0x86B4DA)
    static let urgent: Color = Color.crew(light: 0xE5484D, dark: 0xFF6369)
    static let urgentText: Color = Color.crew(light: 0xC4262C, dark: 0xFF6369)
    static let onUrgent: Color = Color.crew(light: 0xFFFFFF, dark: 0x17171C)
    static let urgentSoft: Color = Color.crew(light: 0xFDECEC, dark: 0x3C1719)

    static let actWeb: Color = Color.crew(light: 0x0A78BD, dark: 0x63BDF6)
    static let actWebSoft: Color = Color.crew(light: 0xE1F0FA, dark: 0x10293B)
    static let actMemory: Color = Color.crew(light: 0xB13D78, dark: 0xF28DBE)
    static let actMemorySoft: Color = Color.crew(light: 0xFBE8F1, dark: 0x3A1A2B)
    static let actTools: Color = Color.crew(light: 0x55555D, dark: 0xC2C2CA)
    static let actToolsSoft: Color = Color.crew(light: 0xECECEA, dark: 0x2C2C31)

    static let glass: Color = Color.crew(light: 0xFFFFFF, dark: 0x2E2E34, lightAlpha: 0.6, darkAlpha: 0.55)
    static let glassSolid: Color = Color.crew(light: 0xFAFAF8, dark: 0x2A2A2F)
    static let glassHighlight: Color = Color.crew(light: 0xFFFFFF, dark: 0xFFFFFF, lightAlpha: 0.95, darkAlpha: 0.14)
    static let glassEdge: Color = Color.crew(light: 0x000000, dark: 0xFFFFFF, lightAlpha: 0.07, darkAlpha: 0.08)
    static let glassShadow: Color = Color.crew(light: 0x000000, dark: 0x000000, lightAlpha: 0.08, darkAlpha: 0.45)
    static let sheet: Color = Color.crew(light: 0xFAFAF8, dark: 0x1B1B20, lightAlpha: 0.9, darkAlpha: 0.9)
    static let sheetCell: Color = Color.crew(light: 0xFFFFFF, dark: 0x2C2C32)
    static let menu: Color = Color.crew(light: 0xFCFCFA, dark: 0x2C2C32, lightAlpha: 0.78, darkAlpha: 0.74)
    static let scrim: Color = Color.crew(light: 0x14141E, dark: 0x000000, lightAlpha: 0.14, darkAlpha: 0.4)
    static let cardShadow: Color = Color.crew(light: 0x000000, dark: 0x000000, lightAlpha: 0.04, darkAlpha: 0)
    static let switchOff: Color = Color.crew(light: 0xE2E2DE, dark: 0x3A3A40)

    static let callAnswer: Color = lime
    static let onCallAnswer: Color = coal
    static let callEnd: Color = Color.hex(0xFF3B30)
    static let placeholderTop: Color = Color.hex(0xA9AEB9)
    static let placeholderBottom: Color = Color.hex(0x858A95)

    static func dot(_ dot: StatusDot) -> Color {
        switch dot {
        case .wait: return wait
        case .work, .call: return work
        case .quiet: return quiet
        case .refresh: return refresh
        case .error: return urgent
        }
    }

    static func status(_ tone: AgentStatusLine.Tone) -> Color {
        switch tone {
        case .wait: return wait
        case .work: return work
        case .quiet: return quiet
        case .refresh: return refresh
        case .error: return urgent
        }
    }

    static func statusText(_ tone: AgentStatusLine.Tone) -> Color {
        switch tone {
        case .wait: return waitText
        case .work: return workText
        case .quiet: return text2
        case .refresh: return refreshText
        case .error: return urgentText
        }
    }

    static func activity(_ tone: ActivityTone) -> Color {
        switch tone {
        case .accent, .green: return workText
        case .blue: return actWeb
        case .pink: return actMemory
        case .grey: return actTools
        }
    }

    static func activitySoft(_ tone: ActivityTone) -> Color {
        switch tone {
        case .accent, .green: return workSoft
        case .blue: return actWebSoft
        case .pink: return actMemorySoft
        case .grey: return actToolsSoft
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
