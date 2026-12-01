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
        NavigationStack {
            Group {
                if let panel = model.state.panel(agentId: agentId, now: Date(), calendar: Calendar.current) {
                    content(panel)
                } else {
                    ContentUnavailableView("No such agent", systemImage: "person.crop.circle.badge.questionmark")
                }
            }
            .navigationTitle(model.agentName(agentId))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
    }

    private func content(_ panel: AgentPanelModel) -> some View {
        List {
            Section {
                VStack(spacing: 8) {
                    AvatarView(initials: Initials.of(panel.agent.name), dot: nil, size: 88, agentId: panel.agent.id)
                    Text(panel.agent.name)
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Palette.text)
                    HStack(spacing: 6) {
                        Circle()
                            .fill(Palette.dot(model.state.dot(for: panel.agent)))
                            .frame(width: 8, height: 8)
                        Text(panel.status.joined(separator: " · "))
                            .font(.subheadline)
                            .foregroundStyle(Palette.text2)
                    }
                    if let link = panel.link {
                        Button {
                            openURL(link)
                        } label: {
                            Label("Open in T3", systemImage: "arrow.up.right.square")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Palette.surface, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Palette.accent)
                        .padding(.top, 4)
                    }
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
            }
            Section {
                if panel.active.isEmpty {
                    Text("No sub-agents at work")
                        .font(.subheadline)
                        .foregroundStyle(Palette.text2)
                }
                ForEach(panel.active) { row in
                    SubAgentRow(row: row) {
                        if let link = row.link {
                            openURL(link)
                        }
                    }
                }
                if !panel.finished.isEmpty {
                    DisclosureGroup(isExpanded: $showDone) {
                        ForEach(panel.finished) { row in
                            SubAgentRow(row: row) {
                                if let link = row.link {
                                    openURL(link)
                                }
                            }
                        }
                    } label: {
                        Text("Completed · \(panel.finished.count)")
                            .font(.subheadline)
                            .foregroundStyle(Palette.text)
                    }
                }
            } header: {
                Text("Sub-agents · \(panel.active.count) active")
            }
            Section {
                if let voice = panel.voice {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(voice.name)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Palette.text)
                        Text(voice.gender.capitalized)
                            .font(.caption)
                            .foregroundStyle(Palette.text2)
                        if !voice.description.isEmpty {
                            Text(voice.description)
                                .font(.footnote)
                                .foregroundStyle(Palette.text2)
                        }
                    }
                } else {
                    Text("No voice chosen")
                        .font(.subheadline)
                        .foregroundStyle(Palette.text2)
                }
            } header: {
                Text("Voice")
            } footer: {
                Text("Change the voice in Crew on the Mac for now.")
            }
            Section {
                VStack(alignment: .leading, spacing: 2) {
                    Text(panel.modelLabel.isEmpty ? "Unknown" : panel.modelLabel)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Palette.text)
                    Text(panel.contextLabel)
                        .font(.footnote)
                        .foregroundStyle(Palette.text2)
                }
            } header: {
                Text("Model")
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas)
    }
}

struct SubAgentRow: View {
    let row: SubRowModel
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                indicator
                    .frame(width: 28, height: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.text)
                        .lineLimit(2)
                    Text(row.activity)
                        .font(.footnote)
                        .foregroundStyle(Palette.text2)
                        .lineLimit(2)
                    Text(row.meta)
                        .font(.caption)
                        .foregroundStyle(row.tone == .wait ? Palette.attention : Palette.text3)
                }
                Spacer(minLength: 4)
                if row.link != nil {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Palette.text3)
                        .padding(.top, 6)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(row.link == nil)
        .accessibilityLabel("\(row.title), \(row.tone.label)")
    }

    @ViewBuilder
    private var indicator: some View {
        let tint: Color = Palette.tone(row.tone)
        if row.tone == .done {
            Image(systemName: "checkmark")
                .font(.caption.weight(.bold))
                .foregroundStyle(tint)
                .frame(width: 28, height: 28)
                .background(tint.opacity(0.15), in: Circle())
        } else {
            Circle()
                .fill(tint)
                .frame(width: 9, height: 9)
                .frame(width: 28, height: 28)
                .background(tint.opacity(0.15), in: Circle())
        }
    }
}
