import CrewKit
import SwiftUI

struct MeetingHand: View {
    let bird: MeetingBird

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "hand.raised.fill")
            if let position = bird.position {
                Text(String(position)).monospacedDigit()
            }
        }
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(MeetingStyle.ground)
        .padding(.horizontal, 8)
        .frame(height: 27)
        .background(MeetingStyle.gold, in: Capsule())
        .accessibilityLabel(bird.handLabel)
    }
}

struct MeetingBirdTile: View {
    let bird: MeetingBird
    let phase: CallStagePhase
    var large: Bool = false
    var dim: Bool = false
    @Environment(CrewModel.self) private var model

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: large ? 20 : 14, style: .continuous)
    }

    var body: some View {
        ZStack {
            MeetingStyle.tile
            if large {
                CallFigureView(agentId: bird.tile.agentId ?? "", name: bird.name, phase: phase,
                               look: bird.tile.look, levels: levels)
                    .padding(.vertical, 12)
            } else {
                RoomFace(tile: bird.tile)
                    .scaleEffect(1.2)
                    .padding(.bottom, 22)
                    .opacity(dim ? 0.52 : 1)
            }
        }
        .overlay(alignment: .bottomLeading) { name }
        .overlay(alignment: .topTrailing) { badge.padding(large ? 14 : 7) }
        .clipShape(shape)
        .overlay {
            if bird.active || bird.tile.pending {
                shape.strokeBorder(MeetingStyle.blue.opacity(bird.active ? 1 : 0.65), lineWidth: bird.active ? 3 : 1.5)
            }
        }
        .contentShape(shape)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(bird.identity + bird.roleSuffix)
        .accessibilityValue(accessibility)
    }

    private var name: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 5) {
                Text(bird.name)
                    .font(.system(size: large ? 16 : 13, weight: .semibold))
                    .lineLimit(1)
                if bird.host {
                    Text("Host")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(MeetingStyle.blue)
                        .fixedSize()
                }
            }
            if let server = bird.server {
                Text(server)
                    .font(.system(size: large ? 13 : 11))
                    .foregroundStyle(MeetingStyle.secondary)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Color.white)
        .padding(.horizontal, large ? 16 : 10)
        .padding(.bottom, large ? 14 : 7)
        .padding(.top, 8)
        .background(LinearGradient(colors: [.clear, MeetingStyle.tile.opacity(0.9)], startPoint: .top, endPoint: .bottom))
    }

    @ViewBuilder
    private var badge: some View {
        if bird.tile.pending {
            ProgressView().tint(MeetingStyle.blue)
        } else if bird.tile.hand {
            MeetingHand(bird: bird)
        } else if bird.active {
            HStack(spacing: 6) {
                if phase == .speaking || phase == .listening {
                    CallLevelBars(color: MeetingStyle.ground, bases: [8, 16, 11]) {
                        phase == .speaking ? model.calls.playbackLevel : model.calls.micLevel
                    }
                    .dynamicTypeSize(.medium)
                } else {
                    Image(systemName: symbol)
                }
                if large {
                    Text(phase.title).lineLimit(1)
                }
            }
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(MeetingStyle.ground)
            .padding(.horizontal, large ? 12 : 7)
            .frame(height: large ? 32 : 27)
            .background(MeetingStyle.blue, in: Capsule())
        }
    }

    private var symbol: String {
        switch phase {
        case .offline: return "wifi.slash"
        case .muted, .noMicrophone: return "mic.slash.fill"
        case .connecting, .joining, .thinking: return "ellipsis"
        case .listening, .speaking: return "waveform"
        }
    }

    private var accessibility: String {
        if bird.active { return phase.accessibility(agentName: bird.name, activity: nil) }
        return bird.tile.pending ? "Joining" : bird.handLabel
    }

    private func levels() -> (mic: Double, playback: Double) {
        switch phase.levelSource {
        case .playback: return (0, model.calls.playbackLevel)
        case .microphone: return (model.calls.micLevel, 0)
        case .silent: return (0, 0)
        }
    }
}

struct MeetingRail: View {
    let birds: [MeetingBird]
    let activeID: String
    let phase: CallStagePhase
    let geometry: MeetingGeometry
    let previous: RoomSeat?
    let press: (RoomTile) -> Void
    @AccessibilityFocusState private var spoken: String?
    @FocusState private var keyed: String?
    @State private var spokenChoice: String?
    @State private var keyedChoice: String?

    private var size: CGFloat { CGFloat(geometry.railSize) }

    var body: some View {
        ScrollViewReader { reader in
            let vertical = geometry.sideRail
            let stack = vertical ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            ScrollView(vertical ? .vertical : .horizontal) {
                stack { tiles }
            }
            .frame(width: vertical ? size : nil, height: vertical ? nil : size)
            .onChange(of: birds.first(where: { $0.tile.hand })?.id) { _, next in
                if let next, let first = birds.first { reader.scrollTo(geometry.compact ? next : first.id, anchor: .topLeading) }
            }
            .onChange(of: activeID) { old, next in
                let focusVoice = spokenChoice == next || spoken == next
                let focusKeyboard = keyedChoice == next || keyed == next
                spokenChoice = nil
                keyedChoice = nil
                if let first = birds.first { reader.scrollTo(first.id, anchor: .topLeading) }
                if (focusVoice || focusKeyboard) && birds.contains(where: { $0.id == old }) {
                    Task { @MainActor in
                        if focusVoice { spoken = old }
                        if focusKeyboard { keyed = old }
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Participants")
    }

    private var tiles: some View {
        ForEach(birds) { bird in
            let dim = previous?.agentId == bird.tile.agentId && previous?.environment?.name.lowercased() == bird.tile.place?.lowercased()
            Group {
                if bird.active {
                    MeetingBirdTile(bird: bird, phase: phase)
                } else {
                    Button {
                        spokenChoice = spoken == bird.id ? bird.id : nil
                        keyedChoice = keyed == bird.id ? bird.id : nil
                        press(bird.tile)
                    } label: {
                        MeetingBirdTile(bird: bird, phase: phase, dim: dim)
                    }
                    .buttonStyle(PressScale(scale: 0.97))
                    .disabled(!bird.tile.press)
                    .accessibilityLabel(bird.tile.label + bird.roleSuffix)
                    .accessibilityValue(bird.tile.pending ? "Joining" : bird.handLabel)
                    .accessibilityFocused($spoken, equals: bird.id)
                    .focused($keyed, equals: bird.id)
                }
            }
            .frame(width: geometry.sideRail ? size : min(196, size * 1.36),
                   height: geometry.sideRail ? max(98, size * 0.65) : size)
            .id(bird.id)
        }
    }
}

struct MeetingPeople: View {
    let layout: MeetingLayout
    let groups: [RoomGroup]
    let close: () -> Void
    let press: (RoomTile) -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("People (\(layout.birds.count))")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                MeetingButton(icon: "xmark", label: "Close people", fill: .clear, action: close)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(layout.birds) { bird in
                        Button {
                            press(bird.tile)
                        } label: {
                            HStack(spacing: 12) {
                                RoomFace(tile: bird.tile)
                                VStack(alignment: .leading) {
                                    Text(bird.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                                    Text([bird.server, bird.roles.isEmpty ? nil : bird.roles].compactMap { $0 }.joined(separator: " · "))
                                        .font(.caption).foregroundStyle(MeetingStyle.secondary)
                                        .lineLimit(2)
                                }
                                Spacer()
                                if bird.active {
                                    Image(systemName: "waveform").foregroundStyle(MeetingStyle.blue)
                                } else if bird.tile.hand {
                                    MeetingHand(bird: bird)
                                } else if bird.tile.pending {
                                    ProgressView()
                                }
                            }
                            .frame(minHeight: 48)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(DimOnPress())
                        .disabled(!bird.tile.press)
                        .accessibilityLabel((bird.active ? bird.identity : bird.tile.label) + bird.roleSuffix)
                        .accessibilityValue(bird.active ? "Active speaker" : bird.handLabel)
                    }
                    if let scopes = layout.orchestrators, !scopes.isEmpty {
                        Text("Orchestrators")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(MeetingStyle.secondary)
                            .padding(.top, 12)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(scopes) { row in
                            MeetingOrchestratorRow(row: row, press: press)
                        }
                    }
                    ForEach(groups) { group in
                        Text(group.heading)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(MeetingStyle.secondary)
                            .padding(.top, 12)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(group.tiles) { tile in
                            RoomTileView(tile: tile, arrangement: .columns, press: press)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .background(MeetingStyle.tile, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

private struct MeetingOrchestratorRow: View {
    let row: MeetingOrchestrator
    let press: (RoomTile) -> Void

    var body: some View {
        let detail = row.error ?? row.tile?.name ?? ""
        Button {
            if let tile = row.tile, tile.press { press(tile) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: row.project ? "folder" : "server.rack")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(row.active ? MeetingStyle.blue : MeetingStyle.secondary)
                    .frame(width: 26)
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.name)
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(row.error == nil ? MeetingStyle.secondary : MeetingStyle.gold)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if row.active {
                    Image(systemName: "checkmark").foregroundStyle(MeetingStyle.blue)
                } else if row.tile?.pending == true {
                    ProgressView()
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(minHeight: 48)
            .background(RoomStyle.tile, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .disabled(row.tile?.press != true)
        .accessibilityLabel("\(row.kind) \(row.name), \(detail)")
        .accessibilityValue(row.active ? "Active speaker" : "")
    }
}
