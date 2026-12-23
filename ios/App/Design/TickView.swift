import SwiftUI
import CrewKit

struct TickShape: Shape {
    var double: Bool

    func path(in rect: CGRect) -> Path {
        let sx: CGFloat = rect.width / 18
        let sy: CGFloat = rect.height / 12
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }
        var path = Path()
        if double {
            path.move(to: point(1.2, 6.4))
            path.addLine(to: point(4.3, 9.5))
            path.addLine(to: point(10.9, 2.3))
            path.move(to: point(7.3, 8.9))
            path.addLine(to: point(7.9, 9.5))
            path.addLine(to: point(14.5, 2.3))
        } else {
            path.move(to: point(3.2, 6.4))
            path.addLine(to: point(6.3, 9.5))
            path.addLine(to: point(12.9, 2.3))
        }
        return path
    }
}

struct TickView: View {
    let state: TickState
    var tint: Color = Palette.tick
    var readTint: Color = Palette.read
    @ScaledMetric(relativeTo: .caption2) private var height: CGFloat = 12

    var body: some View {
        glyph
            .frame(width: height * 1.5, height: height)
            .animation(.easeOut(duration: 0.2), value: state)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(TickView.label(state))
    }

    @ViewBuilder
    private var glyph: some View {
        switch state {
        case .pending:
            Image(systemName: "clock")
                .font(.system(size: height * 0.92, weight: .semibold))
                .foregroundStyle(tint)
        case .notDelivered:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: height * 1.05, weight: .semibold))
                .foregroundStyle(Palette.urgentText)
        case .sent:
            check(double: false, color: tint)
        case .delivered:
            check(double: true, color: tint)
        case .read:
            check(double: true, color: readTint)
        }
    }

    private func check(double: Bool, color: Color) -> some View {
        let width: CGFloat = 1.7 * height / 12
        return TickShape(double: double)
            .stroke(color, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    static func label(_ state: TickState) -> String {
        switch state {
        case .pending: return "Sending"
        case .notDelivered: return "Not delivered"
        case .sent: return "Sent"
        case .delivered: return "Delivered"
        case .read: return "Read"
        }
    }
}
