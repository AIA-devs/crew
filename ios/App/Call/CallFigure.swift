import CrewKit
import SwiftUI
import UIKit

enum CallStyle {
    static let onFill: Color = Palette.text
    static let onIcon: Color = Color.crew(light: 0xFFFFFF, dark: 0x111114)
    static let end: Color = Palette.callEnd
    static let answer: Color = Palette.callAnswer
    static let card: Color = Color.crew(light: 0xFFFFFF, dark: 0x1C1C22, lightAlpha: 0.92, darkAlpha: 0.92)

    static func tint(_ agentId: String) -> Color {
        Color.hex(CallArt.tint(agentId: agentId))
    }

    static func color(_ tone: CallStageTone) -> Color {
        switch tone {
        case .live: return Palette.work
        case .agent: return Palette.accent
        case .quiet: return Palette.text3
        case .warn: return Palette.wait
        case .alert: return Palette.urgent
        }
    }

    static func image(agentId: String, phase: CallStagePhase?) -> UIImage? {
        for name in CallArt.figureNames(agentId: agentId, phase: phase) {
            if let image = UIImage(named: name) {
                return image
            }
        }
        return nil
    }
}

struct CallBackground: View {
    let tint: Color
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark: Bool = scheme == .dark
        GeometryReader { geometry in
            let width: CGFloat = geometry.size.width
            let height: CGFloat = geometry.size.height
            ZStack {
                Palette.canvas
                LinearGradient(colors: [tint.opacity(dark ? 0.2 : 0.13), tint.opacity(0)], startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.75))
                EllipticalGradient(colors: [tint.opacity(dark ? 0.38 : 0.28), tint.opacity(0)], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.7)
                    .frame(width: width * 1.7, height: height)
                    .position(x: width / 2, y: height * 0.4)
            }
            .frame(width: width, height: height)
            .clipped()
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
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
    let image: UIImage?
    let agentId: String
    let name: String
    let size: CGFloat

    var body: some View {
        if let image {
            Image(uiImage: image)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            InitialsFace(text: Initials.of(name.isEmpty ? agentId : name), size: size * 0.72)
                .frame(width: size * 0.72, height: size * 0.72)
                .frame(width: size, height: size)
        }
    }
}

private enum CallRingStyle {
    case listening
    case speaking
    case thinking
    case muted
    case alert
    case ping
}

private struct CallRingLook {
    var ringScale: CGFloat = 1
    var outerScale: CGFloat = 1
    var pingScale: CGFloat = 1
    var pingOpacity: Double = 0
    var lateScale: CGFloat = 1
    var lateOpacity: Double = 0
    var figureScale: CGFloat = 1
    var figureTilt: Double = 0
    var arcAngle: Double = 0
}

struct CallFigure: View {
    let agentId: String
    let name: String
    let phase: CallStagePhase
    let tint: Color
    var ringing: Bool = false
    var level: () -> Double = { 0 }

    @State private var smoother = CallLevelSmoother()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    static let spread: CGFloat = 1.3

    static func diameter(for size: CGSize) -> CGFloat {
        let fit: CGFloat = min(size.width / 1.32, size.height / spread)
        return max(0, min(280, fit))
    }

    var body: some View {
        let art: UIImage? = CallStyle.image(agentId: agentId, phase: ringing ? nil : phase)
        GeometryReader { geometry in
            let side: CGFloat = CallFigure.diameter(for: geometry.size)
            if side >= 48 {
                TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
                    stage(look(at: context.date), side: side, art: art)
                }
                .frame(width: geometry.size.width, height: geometry.size.height)
            }
        }
        .animation(.easeInOut(duration: 0.3), value: phase)
        .accessibilityHidden(true)
    }

    private var style: CallRingStyle {
        if ringing { return .ping }
        switch phase {
        case .listening: return .listening
        case .speaking: return .speaking
        case .thinking: return .thinking
        case .muted: return .muted
        case .noMicrophone: return .alert
        case .connecting, .offline: return .ping
        }
    }

    private var dark: Bool { scheme == .dark }

    private func stage(_ look: CallRingLook, side: CGFloat, art: UIImage?) -> some View {
        ZStack {
            rings(look, side: side)
            Circle()
                .fill(tint.opacity(dark ? 0.16 : 0.14))
                .frame(width: side, height: side)
                .opacity(phase == .muted && !ringing ? 0.55 : 1)
            CallAvatar(image: art, agentId: agentId, name: name, size: side * 0.943)
                .scaleEffect(look.figureScale)
                .rotationEffect(.degrees(look.figureTilt))
                .id(ringing ? "idle" : (phase.artState ?? "idle"))
                .transition(.opacity)
        }
        .frame(width: side * CallFigure.spread, height: side * CallFigure.spread)
    }

    @ViewBuilder
    private func rings(_ look: CallRingLook, side: CGFloat) -> some View {
        switch style {
        case .listening:
            ring(side * 1.114, width: 3, color: Palette.work.opacity(0.55), scale: look.ringScale)
        case .speaking:
            ring(side * 1.271, width: 1.5, color: tint.opacity(dark ? 0.15 : 0.12), scale: look.outerScale)
            ring(side * 1.143, width: 1.5, color: tint.opacity(dark ? 0.3 : 0.22), scale: look.ringScale)
        case .thinking:
            CallThinkingRing(angle: look.arcAngle, lineWidth: 3)
                .frame(width: side * 1.114, height: side * 1.114)
        case .muted:
            ring(side * 1.114, width: 2, color: Palette.quiet.opacity(0.45))
        case .alert:
            ring(side * 1.114, width: 2, color: Palette.urgent.opacity(0.45))
        case .ping:
            ring(side * 1.05, width: 2, color: tint.opacity(dark ? 0.5 : 0.4), scale: look.pingScale, opacity: look.pingOpacity)
            ring(side * 1.05, width: 2, color: tint.opacity(dark ? 0.5 : 0.4), scale: look.lateScale, opacity: look.lateOpacity)
        }
    }

    private func ring(_ diameter: CGFloat, width: CGFloat, color: Color, scale: CGFloat = 1, opacity: Double = 1) -> some View {
        Circle()
            .stroke(color, lineWidth: width)
            .frame(width: diameter, height: diameter)
            .scaleEffect(scale)
            .opacity(opacity)
    }

    private func look(at date: Date) -> CallRingLook {
        let t: Double = date.timeIntervalSinceReferenceDate
        let live: Bool = !ringing && phase.levelSource != .silent
        let target: Double = live ? min(1, max(0, level())) : 0
        let amp: Double = reduceMotion ? 0 : smoother.next(target, at: date)
        var result = CallRingLook()
        switch style {
        case .listening:
            result.ringScale = CGFloat(0.97 + amp * 0.12)
        case .speaking:
            speaking(&result, t: t, amp: amp)
        case .thinking:
            result.arcAngle = reduceMotion ? 0 : t.truncatingRemainder(dividingBy: 1.6) / 1.6 * 360
            result.figureTilt = reduceMotion ? 0 : -2 * cos(t * 2 * Double.pi / 2.6)
        case .ping:
            ping(&result, t: t)
        case .muted, .alert:
            break
        }
        return result
    }

    private func speaking(_ result: inout CallRingLook, t: Double, amp: Double) {
        if amp > 0.02 || reduceMotion {
            result.ringScale = CGFloat(0.96 + amp * 0.12)
            result.outerScale = CGFloat(0.95 + amp * 0.08)
        } else {
            let wave: Double = (sin(t * Double.pi / 0.9) + 1) / 2
            let lagged: Double = (sin((t - 0.2) * Double.pi / 0.9) + 1) / 2
            result.ringScale = CGFloat(0.97 + 0.05 * wave)
            result.outerScale = CGFloat(0.97 + 0.06 * lagged)
        }
        result.figureScale = CGFloat(1 + amp * 0.04)
    }

    private func ping(_ result: inout CallRingLook, t: Double) {
        if reduceMotion {
            result.pingOpacity = 0.6
            return
        }
        let period: Double = ringing ? 1.6 : 2
        let first: Double = t.truncatingRemainder(dividingBy: period) / period
        let second: Double = (t + period / 2).truncatingRemainder(dividingBy: period) / period
        let easedFirst: Double = 1 - pow(1 - first, 3)
        let easedSecond: Double = 1 - pow(1 - second, 3)
        result.pingScale = CGFloat(0.92 + 0.3 * easedFirst)
        result.pingOpacity = 1 - easedFirst
        if ringing {
            result.lateScale = CGFloat(0.92 + 0.3 * easedSecond)
            result.lateOpacity = 1 - easedSecond
        }
    }
}

struct CallThinkingRing: View {
    let angle: Double
    var lineWidth: CGFloat = 3

    var body: some View {
        ZStack {
            Circle()
                .stroke(Palette.accent.opacity(0.18), lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: 0.2)
                .stroke(Palette.accent, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(angle - 90))
        }
    }
}
