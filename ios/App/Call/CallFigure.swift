import CrewKit
import SwiftUI
import UIKit

enum CallStyle {
    static let base: Color = Color.hex(0x0B0B0E)
    static let listening: Color = Color.hex(0x3DD68C)
    static let thinking: Color = Color.hex(0xF5C451)
    static let speaking: Color = Color.hex(0xA9A9FF)
    static let alert: Color = Color.hex(0xFF6369)
    static let alertText: Color = Color.hex(0xFF8A8E)
    static let quietGlyph: Color = Color.hex(0xA1A1AA)
    static let neutral: Color = Color.white
    static let green: Color = Color.hex(0x30A46C)
    static let red: Color = Color.hex(0xE5484D)
    static let glass: Color = Color.white.opacity(0.14)

    static func tint(_ phase: CallStagePhase) -> Color {
        switch phase {
        case .listening: return listening
        case .thinking: return thinking
        case .speaking: return speaking
        case .noMicrophone: return alert
        default: return neutral
        }
    }

    static var background: some View {
        CallBackground()
    }

    static func artState(_ phase: CallStagePhase) -> String {
        switch phase {
        case .listening: return "listening"
        case .thinking: return "thinking"
        case .speaking: return "speaking"
        default: return "idle"
        }
    }
}

struct CallBackground: View {
    var body: some View {
        GeometryReader { geometry in
            let width: CGFloat = geometry.size.width
            let height: CGFloat = geometry.size.height
            ZStack {
                CallStyle.base
                EllipticalGradient(colors: [Color.hex(0x5B5BD6, 0.55), Color.hex(0x5B5BD6, 0)], center: .center)
                    .frame(width: width * 2.6, height: height * 1.2)
                    .position(x: width / 2, y: 0)
                EllipticalGradient(colors: [Color.hex(0x7B7BEF, 0.18), Color.hex(0x7B7BEF, 0)], center: .center)
                    .frame(width: width * 1.6, height: height * 0.8)
                    .position(x: width / 2, y: height)
            }
            .frame(width: width, height: height)
            .clipped()
        }
        .ignoresSafeArea()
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

struct CallAvatar: View {
    let agentId: String
    let name: String
    let size: CGFloat
    var state: String = "idle"

    var body: some View {
        if let image = AgentArt.figure(agentId, state: state) {
            Image(uiImage: image)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            let text: String = Initials.of(name)
            ZStack {
                Circle()
                    .fill(LinearGradient(colors: [Palette.placeholderTop, Palette.placeholderBottom], startPoint: .top, endPoint: .bottom))
                Text(text)
                    .font(.system(size: (size * (text.count > 2 ? 0.31 : 0.36)).rounded(), weight: .semibold))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .padding(size * 0.1)
            }
            .frame(width: size * 0.72, height: size * 0.72)
            .frame(width: size, height: size)
        }
    }
}

struct CallFigure: View {
    let agentId: String
    let name: String
    let phase: CallStagePhase
    var size: CGFloat = 216
    var ringing: Bool = false
    var level: () -> Double = { 0 }

    @State private var smoother = CallLevelSmoother()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
            let ring: RingLook = look(at: context.date)
            ZStack {
                Circle()
                    .fill(ring.outerColor)
                    .frame(width: size, height: size)
                    .scaleEffect(ring.outerScale)
                    .opacity(ring.outerOpacity)
                Circle()
                    .fill(ring.innerColor)
                    .frame(width: size - ring.inset * 2, height: size - ring.inset * 2)
                    .scaleEffect(ring.innerScale)
                    .opacity(ring.dim)
                if phase == .thinking && !ringing {
                    ThinkingArc(angle: ring.arcAngle)
                        .frame(width: 140, height: 140)
                }
                CallAvatar(agentId: agentId, name: name, size: 156, state: ringing ? "idle" : CallStyle.artState(phase))
                    .scaleEffect(ring.figureScale)
                    .rotationEffect(.degrees(ring.figureTilt))
            }
            .frame(width: size, height: size)
        }
        .animation(.easeInOut(duration: 0.3), value: phase)
        .accessibilityHidden(true)
    }

    private struct RingLook {
        var outerColor: Color
        var innerColor: Color
        var outerScale: CGFloat
        var innerScale: CGFloat
        var outerOpacity: Double
        var dim: Double
        var inset: CGFloat
        var figureScale: CGFloat
        var figureTilt: Double
        var arcAngle: Double
    }

    private func look(at date: Date) -> RingLook {
        let t: Double = date.timeIntervalSinceReferenceDate
        let live: Bool = phase == .listening || phase == .speaking
        let target: Double = live && !ringing ? level() : 0
        let amp: Double = reduceMotion ? 0 : smoother.next(target, at: date)
        let inset: CGFloat = ringing ? 30 : 28
        var result = RingLook(
            outerColor: Color.white.opacity(0.04),
            innerColor: Color.white.opacity(0.07),
            outerScale: 1,
            innerScale: 1,
            outerOpacity: 1,
            dim: 1,
            inset: inset,
            figureScale: 1,
            figureTilt: 0,
            arcAngle: reduceMotion ? 0 : (t.truncatingRemainder(dividingBy: 1)) * 360
        )
        if ringing {
            result.outerColor = Color.white.opacity(0.06)
            result.innerColor = Color.white.opacity(0.10)
            applyPing(&result, t: t)
            return result
        }
        switch phase {
        case .listening:
            result.outerColor = CallStyle.listening.opacity(0.08)
            result.innerColor = CallStyle.listening.opacity(0.16)
            result.outerScale = CGFloat(0.92 + amp * 0.17)
            result.innerScale = CGFloat(0.95 + amp * 0.12)
        case .speaking:
            result.outerColor = CallStyle.speaking.opacity(0.10)
            result.innerColor = CallStyle.speaking.opacity(0.18)
            if amp > 0.02 || reduceMotion {
                result.outerScale = CGFloat(0.94 + amp * 0.14)
                result.innerScale = CGFloat(0.96 + amp * 0.10)
            } else {
                let wave: Double = (sin(t * Double.pi / 0.9) + 1) / 2
                let lagged: Double = (sin((t - 0.15) * Double.pi / 0.9) + 1) / 2
                result.outerScale = CGFloat(0.93 + 0.13 * wave)
                result.innerScale = CGFloat(0.93 + 0.13 * lagged)
            }
            result.figureScale = CGFloat(1 + amp * 0.05)
        case .thinking:
            result.outerColor = CallStyle.thinking.opacity(0.05)
            result.innerColor = CallStyle.thinking.opacity(0.08)
            result.figureTilt = reduceMotion ? 0 : -2 * cos(t * 2 * Double.pi / 2.6)
        case .muted:
            result.outerColor = Color.white.opacity(0.06)
            result.innerColor = Color.white.opacity(0.06)
            result.outerOpacity = 0.35
            result.dim = 0.35
        case .noMicrophone:
            result.outerColor = CallStyle.alert.opacity(0.05)
            result.innerColor = CallStyle.alert.opacity(0.08)
        case .connecting, .offline:
            applyPing(&result, t: t)
        }
        return result
    }

    private func applyPing(_ result: inout RingLook, t: Double) {
        guard !reduceMotion else { return }
        let x: Double = t.truncatingRemainder(dividingBy: 1.4) / 1.4
        let eased: Double = 1 - pow(1 - x, 3)
        result.outerScale = CGFloat(0.72 + 0.36 * eased)
        result.outerOpacity = 1 - eased
    }
}

struct ThinkingArc: View {
    let angle: Double

    var body: some View {
        ZStack {
            Circle()
                .stroke(CallStyle.thinking.opacity(0.18), lineWidth: 3)
            Circle()
                .trim(from: 0, to: 0.25)
                .stroke(CallStyle.thinking, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(angle - 90))
        }
        .padding(1.5)
    }
}

struct CallPhasePill: View {
    let phase: CallStagePhase

    var body: some View {
        HStack(spacing: 8) {
            CallPhaseGlyph(phase: phase)
            Text(phase.label)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(phase == .noMicrophone ? CallStyle.alertText : Color.white.opacity(0.92))
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .padding(.vertical, 7)
        .background(Color.white.opacity(0.1), in: Capsule())
        .id(phase)
        .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: 6)), removal: .opacity.combined(with: .offset(y: -6))))
        .animation(.smooth(duration: 0.24), value: phase)
        .accessibilityElement(children: .combine)
    }
}

struct CallPhaseGlyph: View {
    let phase: CallStagePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            switch phase {
            case .thinking, .connecting, .offline:
                TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
                    let t: Double = context.date.timeIntervalSinceReferenceDate
                    HStack(spacing: 4) {
                        ForEach(0..<3, id: \.self) { index in
                            let lift: Double = reduceMotion ? 0 : TypingIndicator.phase(t, index: index)
                            Circle()
                                .fill(phase == .thinking ? CallStyle.thinking : CallStyle.quietGlyph)
                                .frame(width: 5, height: 5)
                                .opacity(0.5 + 0.5 * lift)
                                .offset(y: -3 * lift)
                        }
                    }
                }
            case .listening, .speaking:
                TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
                    let t: Double = context.date.timeIntervalSinceReferenceDate
                    HStack(alignment: .center, spacing: 2) {
                        ForEach(0..<5, id: \.self) { index in
                            Capsule()
                                .fill(phase == .listening ? CallStyle.listening : CallStyle.speaking)
                                .frame(width: 2.5, height: barHeight(t, index))
                        }
                    }
                }
            default:
                Capsule()
                    .fill(phase == .noMicrophone ? CallStyle.alert : CallStyle.quietGlyph)
                    .frame(width: 12, height: 2.5)
            }
        }
        .frame(width: 22, height: 16)
    }

    private func barHeight(_ t: Double, _ index: Int) -> CGFloat {
        let bases: [Double] = [6, 12, 16, 10, 6]
        let delays: [Double] = [-0.2, -0.5, 0, -0.35, -0.65]
        let base: Double = bases[index]
        if reduceMotion { return CGFloat(base) }
        let x: Double = ((t - delays[index]).truncatingRemainder(dividingBy: 1.8)) / 1.8
        let tri: Double = x < 0.5 ? x * 2 : (1 - x) * 2
        let eased: Double = (1 - cos(tri * Double.pi)) / 2
        return CGFloat(base * (1 - 0.55 * eased))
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

struct CallRoundButton: View {
    let systemImage: String
    let label: String
    var on: Bool = false
    var disabled: Bool = false
    var size: CGFloat = 72
    var iconSize: CGFloat = 26
    var labelFont: Font = .footnote
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: iconSize, weight: .regular))
                    .foregroundStyle(on ? Color.hex(0x18181B) : Color.white)
                    .frame(width: size, height: size)
                    .background(on ? Color.white : CallStyle.glass, in: Circle())
                    .animation(.easeOut(duration: 0.16), value: on)
                Text(label)
                    .font(labelFont)
                    .foregroundStyle(Color.white.opacity(0.75))
            }
            .frame(minWidth: 76)
            .opacity(disabled ? 0.4 : 1)
        }
        .buttonStyle(PressScale(scale: 0.94))
        .disabled(disabled)
        .accessibilityLabel(label)
    }
}

struct CallEndButton: View {
    var size: CGFloat = 72
    var label: String? = nil
    var labelFont: Font = .footnote
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: size * 0.38, weight: .regular))
                    .foregroundStyle(.white)
                    .frame(width: size, height: size)
                    .background(CallStyle.red, in: Circle())
                if let label {
                    Text(label)
                        .font(labelFont)
                        .foregroundStyle(Color.white.opacity(0.75))
                }
            }
        }
        .buttonStyle(PressScale(scale: 0.94))
        .accessibilityLabel(label ?? "End call")
    }
}
