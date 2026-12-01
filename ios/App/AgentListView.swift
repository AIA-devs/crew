import SwiftUI
import UIKit
import CrewKit

struct AgentListView: View {
    @Environment(CrewModel.self) private var model
    @State private var showSettings: Bool = false
    @State private var path: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if model.state.totalAttention > 0 {
                    AttentionRow(count: model.state.totalAttention) {
                        if let agent = model.state.agents.first(where: { $0.attention > 0 }) {
                            path.append(agent.id)
                        }
                    }
                    .listRowSeparator(.hidden)
                }
                ForEach(model.state.agentRows()) { row in
                    NavigationLink(value: row.id) {
                        AgentRowView(row: row)
                    }
                }
                if model.state.ready && model.state.agents.isEmpty {
                    Text("No agents yet")
                        .foregroundStyle(.secondary)
                }
            }
            .listStyle(.plain)
            .navigationTitle("Crew")
            .navigationDestination(for: String.self) { agentId in
                ChatView(agentId: agentId)
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "slider.horizontal.3")
                    }
                    .accessibilityLabel("Settings")
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                ConnectionBanner()
            }
            .overlay {
                if !model.state.ready {
                    ProgressView()
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView()
            }
        }
    }
}

struct AttentionRow: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Circle()
                    .fill(Palette.attention)
                    .frame(width: 8, height: 8)
                Text(count == 1 ? "1 open question" : "\(count) open questions")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
            }
            .foregroundStyle(Palette.attention)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Palette.attention.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}

struct AvatarView: View {
    let initials: String
    let dot: StatusDot?
    var size: CGFloat = 52

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Circle()
                .fill(Palette.avatar)
                .frame(width: size, height: size)
                .overlay {
                    Text(initials)
                        .font(.system(size: size * 0.34, weight: .semibold))
                        .foregroundStyle(Color.white)
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                        .padding(4)
                }
            if let dot {
                Circle()
                    .fill(Palette.dot(dot))
                    .frame(width: size * 0.28, height: size * 0.28)
                    .overlay {
                        Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2)
                    }
            }
        }
        .accessibilityHidden(true)
    }
}

struct AgentRowView: View {
    let row: AgentRow

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(initials: row.initials, dot: row.dot)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(row.name)
                        .font(.headline)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    Text(TimeText.short(row.time))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                HStack(alignment: .center) {
                    Text(row.preview)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    if row.counter > 0 {
                        Text("\(row.counter)")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 7)
                            .frame(minWidth: 22, minHeight: 22)
                            .background(row.counterIsAttention ? Palette.attention : Palette.quietBadge, in: Capsule())
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
