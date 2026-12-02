import SwiftUI
import UIKit
import CrewKit

enum AgentArt {
    static func avatar(_ agentId: String?) -> UIImage? {
        guard let agentId, !agentId.isEmpty else { return nil }
        return UIImage(named: "\(agentId.lowercased())-avatar")
    }

    static func figure(_ agentId: String, state: String?) -> UIImage? {
        let id: String = agentId.lowercased()
        if let state, !state.isEmpty, state != "idle", let image = UIImage(named: "\(id)-\(state)") {
            return image
        }
        return UIImage(named: id) ?? UIImage(named: "\(id)-avatar")
    }
}

struct StatusDotView: View {
    let dot: StatusDot
    var size: CGFloat = 8
    var ring: CGFloat = 0
    var ringColor: Color = Palette.canvas

    var body: some View {
        Circle()
            .fill(Palette.dot(dot))
            .frame(width: size, height: size)
            .padding(ring)
            .background(ringColor, in: Circle())
            .animation(.easeInOut(duration: 0.3), value: dot)
            .accessibilityHidden(true)
    }
}

struct AgentAvatar: View {
    let agentId: String
    var name: String = ""
    var size: CGFloat = AvatarSize.row
    var dot: StatusDot? = nil
    var ring: Color = Palette.canvas

    static func dotSize(for size: CGFloat) -> CGFloat {
        max(10, (size * 0.24).rounded())
    }

    static func ringWidth(for size: CGFloat) -> CGFloat {
        max(2, (size * 0.045).rounded())
    }

    static func dotCenter(for size: CGFloat) -> CGFloat {
        size * 0.8536
    }

    var body: some View {
        face
            .frame(width: size, height: size)
            .overlay {
                if let dot {
                    let center: CGFloat = AgentAvatar.dotCenter(for: size)
                    StatusDotView(dot: dot, size: AgentAvatar.dotSize(for: size), ring: AgentAvatar.ringWidth(for: size), ringColor: ring)
                        .position(x: center, y: center)
                }
            }
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var face: some View {
        if let art = AgentArt.avatar(agentId) {
            Image(uiImage: art)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
        } else {
            InitialsFace(text: Initials.of(name.isEmpty ? agentId : name), size: size)
        }
    }
}

struct InitialsFace: View {
    let text: String
    let size: CGFloat

    var body: some View {
        let scale: CGFloat = text.count > 2 ? 0.31 : 0.36
        Circle()
            .fill(LinearGradient(colors: [Palette.placeholderTop, Palette.placeholderBottom], startPoint: .top, endPoint: .bottom))
            .overlay {
                Text(text)
                    .font(.system(size: (size * scale).rounded(), weight: .semibold))
                    .foregroundStyle(Color.white)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .padding(size * 0.06)
            }
    }
}
