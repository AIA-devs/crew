import CrewKit
import SwiftUI
import UIKit

enum RoomStyle {
    static let ink: Color = Color.white.opacity(0.92)
    static let ink2: Color = Color.white.opacity(0.6)
    static let ink3: Color = Color.white.opacity(0.42)
    static let line: Color = Color.white.opacity(0.09)
    static let tile: Color = Color.white.opacity(0.055)
    static let accent: Color = Color.hex(0xA9A9FF)
    static let accentSoft: Color = Color.hex(0xA9A9FF, 0.13)
    static let live: Color = Color.hex(0x3DD68C)
    static let hand: Color = Color.hex(0xF0A020)
    static let handText: Color = Color.hex(0xF5C451)
    static let ground: Color = Color.hex(0x121318)
    static let face: CGFloat = 36
    static let wide: CGFloat = 204
    static let column: CGFloat = 248
    static let narrow: CGFloat = 104
    static let motion: Double = 0.4

    static func move(_ reduceMotion: Bool) -> AnyTransition {
        reduceMotion ? .opacity : .scale(scale: 0.86).combined(with: .opacity)
    }
}

struct RoomGroupHeading: View {
    let group: RoomGroup

    var body: some View {
        HStack(spacing: 7) {
            marker
            Text(group.heading.uppercased())
                .font(.system(size: 10.5, weight: .semibold))
                .tracking(0.9)
                .lineLimit(1)
        }
        .foregroundStyle(group.id == .here ? RoomStyle.accent.opacity(0.9) : RoomStyle.ink3)
        .padding(.horizontal, 2)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private var marker: some View {
        switch group.id {
        case .left:
            Circle().strokeBorder(lineWidth: 1.5).frame(width: 7, height: 7)
        case .here:
            Circle().frame(width: 7, height: 7).background(Circle().fill(RoomStyle.accent.opacity(0.18)).padding(-3))
        case .servers:
            RoundedRectangle(cornerRadius: 2).strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [2, 1.5])).frame(width: 7, height: 7)
        }
    }
}

struct RoomFace: View {
    let tile: RoomTile
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var ping: Bool = false

    var body: some View {
        face
            .frame(width: RoomStyle.face, height: RoomStyle.face)
            .opacity(tile.dim && !tile.pending ? 0.5 : 1)
            .overlay(alignment: .bottomTrailing) {
                if tile.kind == .seat {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(RoomStyle.accent)
                        .frame(width: 17, height: 17)
                        .background(Color.hex(0x262645), in: Circle())
                        .background(RoomStyle.ground, in: Circle().inset(by: -2))
                        .offset(x: 4, y: 3)
                }
            }
            .overlay {
                if tile.pending && !reduceMotion {
                    Circle()
                        .strokeBorder(RoomStyle.accent.opacity(0.75), lineWidth: 1.5)
                        .padding(-5)
                        .scaleEffect(ping ? 1.18 : 0.92)
                        .opacity(ping ? 0 : 1)
                        .onAppear {
                            withAnimation(.easeOut(duration: 1.4).repeatForever(autoreverses: false)) { ping = true }
                        }
                        .onDisappear { ping = false }
                }
            }
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var face: some View {
        switch tile.kind {
        case .seat, .agent:
            person
        case .task:
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(tile.hand ? RoomStyle.hand.opacity(0.18) : RoomStyle.accentSoft)
                .overlay {
                    Image(systemName: tile.hand ? "hand.raised.fill" : "checklist")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(tile.hand ? RoomStyle.handText : RoomStyle.accent)
                }
        case .server:
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Color.white.opacity(0.07))
                .overlay {
                    Image(systemName: "server.rack")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Color.white.opacity(0.78))
                }
        }
    }

    private var person: some View {
        CallAvatar(agentId: tile.local ? tile.agentId : nil, name: tile.name, look: tile.look,
                   size: RoomStyle.face, dot: tile.dot)
    }
}

struct CallAvatar: View {
    let agentId: String?
    let name: String
    let look: Look?
    let size: CGFloat
    var dot: StatusDot? = nil
    @Environment(CrewModel.self) private var model

    private var art: UIImage? {
        let line = model.calls.line
        if let look, let catalog = line.state.newAgent?.looks,
           let url = ArtEndpoint.avatar(socket: line.socket, catalog: catalog, look: look),
           let image = LookArt.shared.image(url) { return image }
        return AgentArt.avatar(agentId)
    }

    var body: some View {
        Group {
            if let art {
                Image(uiImage: art)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
            } else {
                InitialsFace(text: Initials.of(name), size: size)
            }
        }
        .frame(width: size, height: size)
        .overlay {
            if let dot {
                let center = AgentAvatar.dotCenter(for: size)
                StatusDotView(dot: dot, size: AgentAvatar.dotSize(for: size), ring: AgentAvatar.ringWidth(for: size), ringColor: RoomStyle.ground)
                    .position(x: center, y: center)
            }
        }
        .accessibilityHidden(true)
    }
}

struct RoomTileView: View {
    let tile: RoomTile
    let arrangement: RoomArrangement
    let press: (RoomTile) -> Void

    var body: some View {
        Button {
            press(tile)
        } label: {
            label
                .background(background, in: shape)
                .overlay(shape.strokeBorder(border, style: StrokeStyle(lineWidth: 1, dash: tile.kind == .server && !tile.pending ? [4, 3] : [])))
                .opacity(tile.busy ? 0.42 : 1)
                .contentShape(shape)
        }
        .buttonStyle(PressScale(scale: 0.97))
        .disabled(!tile.press)
        .hoverEffect(.highlight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tile.busy ? tile.name : tile.label)
        .accessibilityValue(caption)
        .accessibilityAddTraits(tile.press ? .isButton : [])
    }

    private var caption: String {
        tile.caption(in: arrangement)
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
    }

    private var background: Color {
        if tile.pending { return RoomStyle.accent.opacity(0.12) }
        if tile.hand { return RoomStyle.hand.opacity(0.12) }
        if tile.dim || tile.kind == .server { return Color.clear }
        return RoomStyle.tile
    }

    private var border: Color {
        if tile.pending { return RoomStyle.accent.opacity(0.7) }
        if tile.hand { return RoomStyle.hand.opacity(0.45) }
        if tile.kind == .server { return Color.white.opacity(0.2) }
        return RoomStyle.line
    }

    private var captionColor: Color {
        if tile.pending { return RoomStyle.accent }
        if tile.hand { return RoomStyle.handText }
        return RoomStyle.ink2
    }

    @ViewBuilder
    private var label: some View {
        if arrangement == .strip {
            VStack(spacing: 5) {
                RoomFace(tile: tile)
                VStack(spacing: 1) {
                    name
                    captionText
                }
            }
            .padding(.horizontal, 7)
            .padding(.top, 9)
            .padding(.bottom, 8)
            .frame(width: RoomStyle.narrow)
        } else {
            HStack(spacing: 10) {
                RoomFace(tile: tile)
                VStack(alignment: .leading, spacing: 1) {
                    name
                    captionText
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, 9)
            .padding(.trailing, 10)
            .frame(width: arrangement == .rows ? RoomStyle.wide : nil, height: 56)
            .frame(maxWidth: arrangement == .columns ? .infinity : nil)
        }
    }

    private var name: some View {
        Text(tile.name)
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(tile.dim && !tile.pending ? Color.white.opacity(0.74) : Color.white)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    @ViewBuilder
    private var captionText: some View {
        if let owner = tile.owner, !tile.pending, arrangement != .strip {
            HStack(spacing: 0) {
                Text(owner).lineLimit(1).truncationMode(.tail)
                Text(" · \(caption)").lineLimit(1).fixedSize(horizontal: true, vertical: false).layoutPriority(1)
            }
            .font(.system(size: 11.5))
            .foregroundStyle(captionColor)
        } else {
            Text(caption.isEmpty ? " " : caption)
                .font(.system(size: 11.5))
                .foregroundStyle(captionColor)
                .lineLimit(1)
                .truncationMode(.tail)
        }
    }
}

struct RoomGroupsView: View {
    let layout: RoomLayout
    let arrangement: RoomArrangement
    let width: CGFloat
    let press: (RoomTile) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AccessibilityFocusState private var spoken: String?
    @FocusState private var keyed: String?
    @State private var lastFocus: String?

    var body: some View {
        content
            .animation(reduceMotion ? .easeInOut(duration: 0.2) : .easeInOut(duration: RoomStyle.motion), value: layout.tiles.map(\.key))
            .onChange(of: spoken) { (_, now: String?) in
                remember(now)
            }
            .onChange(of: keyed) { (_, now: String?) in
                remember(now)
            }
            .onChange(of: layout) { (old: RoomLayout, new: RoomLayout) in
                refocus(old, new)
            }
    }

    @ViewBuilder
    private var content: some View {
        switch arrangement {
        case .strip: strip
        case .rows: rows
        case .columns: columns
        }
    }

    private var strip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 0) {
                ForEach(Array(layout.groups.enumerated()), id: \.element.id) { (index: Int, group: RoomGroup) in
                    HStack(alignment: .top, spacing: 0) {
                        if index > 0 {
                            Rectangle().fill(RoomStyle.line).frame(width: 1).padding(.horizontal, 10)
                        }
                        VStack(alignment: .leading, spacing: 7) {
                            RoomGroupHeading(group: group)
                            HStack(alignment: .top, spacing: 6) {
                                tiles(group)
                            }
                        }
                    }
                    .transition(.opacity)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 4)
        }
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(layout.groups) { (group: RoomGroup) in
                VStack(alignment: .leading, spacing: 6) {
                    RoomGroupHeading(group: group)
                        .padding(.horizontal, 22)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            tiles(group)
                        }
                        .padding(.horizontal, 20)
                    }
                }
                .transition(.opacity)
            }
        }
    }

    private var columns: some View {
        HStack(alignment: .top, spacing: 22) {
            ForEach(layout.groups) { (group: RoomGroup) in
                let double: Bool = group.id == .here && (layout.groups.count < 3 || width >= 1000)
                VStack(alignment: .leading, spacing: 7) {
                    RoomGroupHeading(group: group)
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6, alignment: .top), count: double ? 2 : 1), spacing: 6) {
                            tiles(group)
                        }
                    }
                }
                .frame(maxWidth: double ? RoomStyle.column * 2 : RoomStyle.column, alignment: .topLeading)
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity)
    }

    private func tiles(_ group: RoomGroup) -> some View {
        ForEach(group.tiles) { (tile: RoomTile) in
            RoomTileView(tile: tile, arrangement: arrangement, press: press)
                .accessibilityFocused($spoken, equals: tile.key)
                .focused($keyed, equals: tile.key)
                .transition(RoomStyle.move(reduceMotion))
        }
    }

    private func remember(_ now: String?) {
        if let now {
            lastFocus = now
        } else if let last = lastFocus, layout.tile(last) != nil {
            lastFocus = nil
        }
    }

    private func refocus(_ old: RoomLayout, _ new: RoomLayout) {
        guard let last = lastFocus, new.tile(last) == nil else { return }
        let next: String? = RoomLayout.focus(after: last, before: old, now: new)
        lastFocus = next
        guard let next else { return }
        Task { @MainActor in
            spoken = next
            keyed = next
        }
    }
}
