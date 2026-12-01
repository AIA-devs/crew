import CrewKit
import SwiftUI
import UIKit

enum CallStyle {
    static let listening: Color = Color(red: 0.30, green: 0.82, blue: 0.60)
    static let speaking: Color = Color(red: 0.62, green: 0.56, blue: 1.0)
    static let alert: Color = Color(red: 1.0, green: 0.42, blue: 0.45)
    static let neutral: Color = Color.white
    static let green: Color = Color(red: 0.19, green: 0.66, blue: 0.43)
    static let red: Color = Color(red: 0.91, green: 0.29, blue: 0.33)
    static let glass: Color = Color.white.opacity(0.14)

    static func tint(_ phase: CallStagePhase) -> Color {
        switch phase {
        case .listening: return listening
        case .speaking: return speaking
        case .noMicrophone: return alert
        default: return neutral
        }
    }

    static var background: some View {
        LinearGradient(
            colors: [Color(red: 0.19, green: 0.18, blue: 0.40), Color(red: 0.07, green: 0.07, blue: 0.10), Color(red: 0.05, green: 0.05, blue: 0.07)],
            startPoint: .top,
            endPoint: .bottom
        )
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

    var body: some View {
        if let image = UIImage(named: "\(agentId)-avatar") {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(Circle())
        } else {
            ZStack {
                Circle()
                    .fill(LinearGradient(colors: [Color(white: 0.78), Color(white: 0.56)], startPoint: .top, endPoint: .bottom))
                Text(Initials.of(name))
                    .font(.system(size: size * 0.3, weight: .bold))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .padding(size * 0.12)
            }
            .frame(width: size, height: size)
        }
    }
}

struct CallFigure: View {
    let agentId: String
    let name: String
    let phase: CallStagePhase
    let size: CGFloat
    var level: () -> Double = { 0 }

    @State private var smoother = CallLevelSmoother()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
            let ring = rings(at: context.date)
            ZStack {
                Circle()
                    .fill(ring.tint.opacity(ring.outerOpacity))
                    .frame(width: ring.outer, height: ring.outer)
                Circle()
                    .fill(ring.tint.opacity(ring.innerOpacity))
                    .frame(width: ring.inner, height: ring.inner)
                CallAvatar(agentId: agentId, name: name, size: size)
                    .scaleEffect(ring.scale)
            }
            .frame(width: size * 2.2, height: size * 2.2)
        }
        .accessibilityHidden(true)
    }

    private struct Rings {
        let tint: Color
        let outer: CGFloat
        let inner: CGFloat
        let outerOpacity: Double
        let innerOpacity: Double
        let scale: CGFloat
    }

    private func rings(at date: Date) -> Rings {
        let target: Double = live ? level() : 0
        let amp: Double = reduceMotion ? 0 : smoother.next(target, at: date)
        let wave: Double = sin(date.timeIntervalSinceReferenceDate * 2.4)
        let pulse: Double = breathing && !reduceMotion ? (wave + 1) / 2 : 0
        let outerScale: Double = 1.95 + 0.22 * amp + 0.05 * pulse
        let innerScale: Double = 1.45 + 0.14 * amp + 0.04 * pulse
        return Rings(
            tint: CallStyle.tint(phase),
            outer: size * CGFloat(outerScale),
            inner: size * CGFloat(innerScale),
            outerOpacity: 0.10 + 0.08 * amp,
            innerOpacity: 0.16 + 0.12 * amp,
            scale: CGFloat(1 + 0.04 * amp)
        )
    }

    private var live: Bool { phase == .listening || phase == .speaking }

    private var breathing: Bool { phase == .thinking || phase == .connecting }
}

struct CallPhasePill: View {
    let phase: CallStagePhase

    var body: some View {
        HStack(spacing: 8) {
            CallPhaseGlyph(phase: phase)
            Text(phase.label)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(phase == .noMicrophone ? CallStyle.alert : Color.white)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(CallStyle.glass, in: Capsule())
        .animation(.easeInOut(duration: 0.18), value: phase)
        .accessibilityElement(children: .combine)
    }
}

struct CallPhaseGlyph: View {
    let phase: CallStagePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        switch phase {
        case .thinking, .connecting, .offline:
            TimelineView(.animation(minimumInterval: 1.0 / 20, paused: reduceMotion)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                HStack(spacing: 3) {
                    ForEach(0..<3, id: \.self) { index in
                        Circle()
                            .fill(Color.white)
                            .frame(width: 4, height: 4)
                            .opacity(dotOpacity(t, index))
                    }
                }
            }
        case .listening, .speaking:
            TimelineView(.animation(minimumInterval: 1.0 / 20, paused: reduceMotion)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                HStack(alignment: .center, spacing: 2) {
                    ForEach(0..<5, id: \.self) { index in
                        Capsule()
                            .fill(CallStyle.tint(phase))
                            .frame(width: 2.5, height: barHeight(t, index))
                    }
                }
                .frame(height: 14)
            }
        default:
            Capsule()
                .fill(phase == .noMicrophone ? CallStyle.alert : Color.white.opacity(0.7))
                .frame(width: 12, height: 2.5)
        }
    }

    private func dotOpacity(_ t: Double, _ index: Int) -> Double {
        if reduceMotion { return 0.8 }
        let wave: Double = sin(t * 5 - Double(index) * 0.9)
        return 0.35 + 0.65 * (wave + 1) / 2
    }

    private func barHeight(_ t: Double, _ index: Int) -> CGFloat {
        if reduceMotion { return 8 }
        let wave: Double = sin(t * 7 + Double(index) * 1.3)
        return CGFloat(5 + 9 * (wave + 1) / 2)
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
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: 24, weight: .regular))
                    .foregroundStyle(on ? Color.black : Color.white)
                    .frame(width: 72, height: 72)
                    .background(on ? Color.white : CallStyle.glass, in: Circle())
                Text(label)
                    .font(.footnote)
                    .foregroundStyle(Color.white.opacity(0.85))
            }
            .opacity(disabled ? 0.45 : 1)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityLabel(label)
    }
}

struct CallEndButton: View {
    var size: CGFloat = 72
    var label: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: size * 0.36, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: size, height: size)
                    .background(CallStyle.red, in: Circle())
                if let label {
                    Text(label)
                        .font(.footnote)
                        .foregroundStyle(Color.white.opacity(0.85))
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label ?? "End call")
    }
}
