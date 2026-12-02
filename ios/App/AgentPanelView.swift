import SwiftUI
import UIKit
import CrewKit

struct AgentPanelView: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var showDone: Bool = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                BackButton(title: "Chat") {
                    dismiss()
                }
                Spacer()
            }
            .padding(.leading, 4)
            .padding(.trailing, 8)
            .frame(height: 44)
            ScrollView {
                if let panel = model.state.panel(agentId: agentId, now: Date(), calendar: Calendar.current) {
                    content(panel)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 24)
                } else {
                    Text("No such agent")
                        .font(.subheadline)
                        .foregroundStyle(Palette.text2)
                        .padding(.top, 80)
                        .frame(maxWidth: .infinity)
                }
            }
        }
        .background(Palette.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    private func content(_ panel: AgentPanelModel) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            hero(panel)
            actions(panel)
                .padding(.top, 18)
            SectionTitle(text: "Sub-agents · \(panel.active.count) active")
            subAgents(panel)
            SectionTitle(text: "Voice")
            voiceCard(panel)
            Text("Change the voice in Crew on the Mac for now.")
                .font(.caption)
                .foregroundStyle(Palette.text3)
                .padding(.horizontal, 14)
                .padding(.top, 7)
            SectionTitle(text: "Model")
            VStack(alignment: .leading, spacing: 2) {
                Text(panel.modelLabel.isEmpty ? "Unknown" : panel.modelLabel)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.text)
                Text(panel.contextLabel)
                    .font(.footnote)
                    .foregroundStyle(Palette.text3)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    private func hero(_ panel: AgentPanelModel) -> some View {
        VStack(spacing: 4) {
            AgentAvatar(agentId: panel.agent.id, name: panel.agent.name, size: AvatarSize.profile)
            Text(panel.agent.name)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Palette.text)
                .padding(.top, 8)
            HStack(spacing: 6) {
                Circle()
                    .fill(Palette.dot(model.state.dot(for: panel.agent)))
                    .frame(width: 7, height: 7)
                Text(panel.status.joined(separator: " · "))
                    .font(.subheadline)
                    .foregroundStyle(Palette.text2)
            }
        }
        .padding(.top, 4)
        .frame(maxWidth: .infinity)
    }

    private func actions(_ panel: AgentPanelModel) -> some View {
        let inCall: Bool = model.calls.session?.agentId == panel.agent.id
        return HStack(spacing: 8) {
            Button {
                CallAction.perform(model: model, agentId: panel.agent.id)
            } label: {
                InfoTile(systemImage: "phone", title: inCall ? "In a call" : "Call")
            }
            .buttonStyle(PressScale(scale: 0.97))
            .disabled(model.calls.session != nil && !inCall)
            .opacity(model.calls.session != nil && !inCall ? 0.45 : 1)
            if let link = panel.link {
                Button {
                    openURL(link)
                } label: {
                    InfoTile(systemImage: "arrow.up.right.square", title: "Open in T3")
                }
                .buttonStyle(PressScale(scale: 0.97))
            }
        }
    }

    private func subAgents(_ panel: AgentPanelModel) -> some View {
        VStack(spacing: 0) {
            if panel.active.isEmpty {
                Text("No sub-agents at work")
                    .font(.footnote)
                    .foregroundStyle(Palette.text3)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(Array(panel.active.enumerated()), id: \.element.id) { pair in
                SubAgentRow(row: pair.element, separator: pair.offset > 0) {
                    if let link = pair.element.link {
                        openURL(link)
                    }
                }
            }
            if !panel.finished.isEmpty {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showDone.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text("Completed · \(panel.finished.count)")
                            .font(.subheadline)
                            .foregroundStyle(Palette.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Palette.text3)
                            .rotationEffect(.degrees(showDone ? 180 : 0))
                    }
                    .padding(.leading, 56)
                    .padding(.trailing, 14)
                    .padding(.vertical, 12)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowPressStyle())
                .hairline(.top)
                .accessibilityAddTraits(showDone ? .isSelected : [])
                if showDone {
                    ForEach(panel.finished) { row in
                        SubAgentRow(row: row, separator: true) {
                            if let link = row.link {
                                openURL(link)
                            }
                        }
                    }
                    .transition(.opacity)
                }
            }
        }
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    @ViewBuilder
    private func voiceCard(_ panel: AgentPanelModel) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let voice = panel.voice {
                HStack(spacing: 6) {
                    Text(voice.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.text)
                    Text(voice.gender.capitalized)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Palette.text2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
                if !voice.description.isEmpty {
                    Text(voice.description)
                        .font(.footnote)
                        .foregroundStyle(Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text("No voice chosen")
                    .font(.subheadline)
                    .foregroundStyle(Palette.text2)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(text.uppercased())
            .font(.footnote)
            .tracking(0.26)
            .foregroundStyle(Palette.text2)
            .padding(.horizontal, 14)
            .padding(.top, 22)
            .padding(.bottom, 7)
            .accessibilityAddTraits(.isHeader)
    }
}

struct InfoTile: View {
    let systemImage: String
    let title: String

    var body: some View {
        VStack(spacing: 5) {
            Image(systemName: systemImage)
                .font(.system(size: 20, weight: .regular))
            Text(title)
                .font(.caption.weight(.medium))
        }
        .foregroundStyle(Palette.accent)
        .frame(maxWidth: .infinity)
        .frame(height: 62)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct SubAgentRow: View {
    let row: SubRowModel
    var separator: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                indicator
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(row.tone == .done || row.tone == .stopped ? Palette.text2 : Palette.text)
                        .lineLimit(1)
                    Text(row.activity)
                        .font(.footnote)
                        .foregroundStyle(Palette.text2)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(row.meta)
                        .font(.caption)
                        .foregroundStyle(metaColor)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if row.link != nil {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Palette.text3)
                        .padding(.top, 3)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .disabled(row.link == nil)
        .overlay(alignment: .top) {
            if separator {
                Rectangle()
                    .fill(Palette.separator)
                    .frame(height: 0.5)
            }
        }
        .accessibilityLabel("\(row.title), \(row.tone.label)")
    }

    private var metaColor: Color {
        switch row.tone {
        case .wait: return Palette.wait
        case .fail, .warn: return Palette.urgent
        default: return Palette.text3
        }
    }

    @ViewBuilder
    private var indicator: some View {
        if row.tone == .done {
            Image(systemName: "checkmark")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Palette.text3)
                .frame(width: 30, height: 30)
                .background(Palette.muted, in: Circle())
        } else {
            Circle()
                .fill(Palette.tone(row.tone))
                .frame(width: 8, height: 8)
                .frame(width: 30, height: 30)
                .background(Palette.toneSoft(row.tone), in: Circle())
        }
    }
}
