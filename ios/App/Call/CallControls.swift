import CrewKit
import SwiftUI
import UIKit

enum CallStyle {
    static let onFill: Color = Palette.text
    static let onIcon: Color = Color.crew(light: 0xFFFFFF, dark: 0x111114)
    static let end: Color = Palette.callEnd
    static let answer: Color = Palette.callAnswer
    static let onAnswer: Color = Palette.onCallAnswer
    static let stage: Color = Color.hex(0x0D0E12)
    static let card: Color = Color.crew(light: 0xFFFFFF, dark: 0x1C1C22, lightAlpha: 0.92, darkAlpha: 0.92)

    static func color(_ tone: CallStageTone) -> Color {
        switch tone {
        case .live: return Palette.work
        case .agent: return Palette.accent
        case .quiet: return Palette.text3
        case .warn: return Palette.wait
        case .alert: return Palette.urgent
        }
    }
}

final class CallLevelSmoother {
    private var value: Double = 0
    private var last: Date?

    func next(_ target: Double, at now: Date) -> Double {
        let dt = min(0.064, max(0, now.timeIntervalSince(last ?? now)))
        last = now
        let tau = target > value ? 0.032 : 0.105
        value += (target - value) * (1 - exp(-dt / tau))
        return value
    }
}

@MainActor
enum CallHaptics {
    static func accept() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    static func connect() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    static func end() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }

    static func toggle() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
}

struct CallTimer: View {
    let since: Date?

    var body: some View {
        if let since {
            TimelineView(.periodic(from: since, by: 1)) { context in
                Text(CallTimer.format(context.date.timeIntervalSince(since)))
            }
        } else {
            Text("0:00")
        }
    }

    static func format(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        if total >= 3600 {
            return String(format: "%d:%02d:%02d", total / 3600, (total / 60) % 60, total % 60)
        }
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

struct CallPhasePill: View {
    let phase: CallStagePhase
    let agentName: String
    var activity: AgentActivity? = nil
    var level: () -> Double = { 0 }

    var body: some View {
        HStack(spacing: 9) {
            leading
            Text(phase.pillText(activity: activity))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(phase == .noMicrophone ? Palette.urgentText : Palette.text)
                .lineLimit(1)
                .truncationMode(.tail)
            if phase.glyph == .microphone {
                CallLevelBars(color: Palette.work, bases: CallLevelBars.listening, level: level)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 18)
        .frame(minHeight: 40)
        .glassSurface(RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
        .id(phase)
        .transition(.opacity.combined(with: .scale(scale: 0.96)))
        .animation(.smooth(duration: 0.24), value: phase)
        .animation(.smooth(duration: 0.24), value: shownActivity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phase.accessibility(agentName: agentName, activity: activity))
        .accessibilityAddTraits(.updatesFrequently)
    }

    private var shownActivity: ActivityKind? {
        phase.pillActivity(activity)
    }

    @ViewBuilder
    private var leading: some View {
        if let kind = shownActivity {
            CallGlyphIcon(systemImage: ActivityGlyph.symbol(kind), color: Palette.activity(kind.tone))
                .id(kind.rawValue)
                .transition(.opacity)
        } else {
            phaseGlyph
        }
    }

    @ViewBuilder
    private var phaseGlyph: some View {
        switch phase.glyph {
        case .microphone:
            CallGlyphIcon(systemImage: "mic.fill", color: Palette.work)
        case .dots:
            CallDots(color: Palette.accent)
        case .speaker:
            CallLevelBars(color: Palette.accent, bases: CallLevelBars.speaking, level: level)
        case .muted:
            CallGlyphIcon(systemImage: "mic.slash.fill", color: Palette.text2)
        case .noMicrophone:
            CallGlyphIcon(systemImage: "mic.slash.fill", color: Palette.urgent)
        case .offline:
            CallGlyphIcon(systemImage: "wifi.slash", color: Palette.wait)
        case .connecting:
            CallDots(color: Palette.text3)
        }
    }
}

struct CallGlyphIcon: View {
    let systemImage: String
    let color: Color

    var body: some View {
        Image(systemName: systemImage)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(color)
            .accessibilityHidden(true)
    }
}

struct CallDots: View {
    let color: Color
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 7
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
            let t: Double = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: size * 0.55) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .fill(color)
                        .frame(width: size, height: size)
                        .opacity(CallDots.opacity(t, index: index, still: reduceMotion))
                }
            }
        }
        .accessibilityHidden(true)
    }

    static func opacity(_ t: Double, index: Int, still: Bool) -> Double {
        if still {
            let steps: [Double] = [1, 0.7, 0.45]
            return steps[min(2, max(0, index))]
        }
        let cycle: Double = 1.2
        let local: Double = (t - Double(index) * 0.18).truncatingRemainder(dividingBy: cycle) / cycle
        let x: Double = local < 0 ? local + 1 : local
        let wave: Double = x < 0.5 ? x * 2 : (1 - x) * 2
        return 0.35 + 0.65 * wave
    }
}

struct CallLevelBars: View {
    static let listening: [Double] = [6, 12, 17, 10, 14, 7]
    static let speaking: [Double] = [8, 14, 18, 11, 16, 9, 13, 6]

    let color: Color
    let bases: [Double]
    var level: () -> Double = { 0 }

    @State private var smoother = CallLevelSmoother()
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: nil, paused: reduceMotion)) { context in
            let amp: Double = reduceMotion ? 0.6 : smoother.next(min(1, max(0, level())), at: context.date)
            let t: Double = context.date.timeIntervalSinceReferenceDate
            HStack(alignment: .center, spacing: 2.5 * scale) {
                ForEach(0..<bases.count, id: \.self) { index in
                    Capsule()
                        .fill(color)
                        .frame(width: 3 * scale, height: height(index, amp: amp, t: t))
                }
            }
            .frame(height: 18 * scale)
        }
        .accessibilityHidden(true)
    }

    private func height(_ index: Int, amp: Double, t: Double) -> CGFloat {
        let base: Double = bases[index]
        let wobble: Double = reduceMotion ? 0.5 : (sin(t * 7 + Double(index) * 1.7) + 1) / 2
        let lift: Double = 0.3 + 0.7 * min(1, amp * (0.75 + 0.5 * wobble))
        return CGFloat(max(3, base * lift)) * scale
    }
}

struct CallRoundButton: View {
    let systemImage: String
    let label: String
    var on: Bool = false
    var disabled: Bool = false
    var hint: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 7) {
                icon
                CallButtonCaption(text: label)
            }
            .opacity(disabled ? 0.4 : 1)
        }
        .buttonStyle(PressScale(scale: 0.94))
        .disabled(disabled)
        .accessibilityLabel(label)
        .accessibilityHint(hint ?? "")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    @ViewBuilder
    private var icon: some View {
        let glyph = Image(systemName: systemImage)
            .font(.system(size: 26, weight: .medium))
            .frame(width: Metrics.callButton, height: Metrics.callButton)
        if on {
            glyph
                .foregroundStyle(CallStyle.onIcon)
                .background(CallStyle.onFill, in: Circle())
        } else {
            glyph
                .foregroundStyle(Palette.text)
                .glassSurface(Circle(), interactive: true)
        }
    }
}

struct CallSolidButton: View {
    let systemImage: String
    let label: String
    let fill: Color
    var ink: Color = Color.white
    var spoken: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 7) {
                Image(systemName: systemImage)
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(ink)
                    .frame(width: Metrics.callButton, height: Metrics.callButton)
                    .background(fill, in: Circle())
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.22), lineWidth: 0.5))
                CallButtonCaption(text: label)
            }
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel(spoken ?? label)
    }
}

struct CallButtonCaption: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(Palette.text)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(width: Metrics.callButton + 8)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

struct CallGlassIconButton: View {
    let systemImage: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(Palette.text)
                .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                .glassSurface(Circle(), interactive: true)
                .contentShape(Circle())
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel(label)
    }
}

struct CallCardButtonStyle: ButtonStyle {
    let prominent: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(prominent ? Palette.onAccent : Palette.accentText)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .padding(.horizontal, 16)
            .frame(minHeight: 40)
            .frame(maxWidth: .infinity)
            .background(prominent ? Palette.accent : Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}
