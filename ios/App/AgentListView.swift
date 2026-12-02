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
                    .listRowBackground(Palette.canvas)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                }
                ForEach(model.state.agentRows()) { row in
                    NavigationLink(value: row.id) {
                        AgentRowView(row: row)
                    }
                    .listRowBackground(Palette.canvas)
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 64 }
                }
                if model.state.ready && model.state.agents.isEmpty {
                    Text("No agents yet")
                        .foregroundStyle(Palette.text2)
                        .listRowBackground(Palette.canvas)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Palette.canvas)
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
                if model.serverURL == nil {
                    ContentUnavailableView {
                        Label("No server yet", systemImage: "server.rack")
                    } description: {
                        Text("Enter the address of your Crew server.")
                    } actions: {
                        Button("Open Settings") {
                            showSettings = true
                        }
                    }
                } else if !model.state.ready {
                    ProgressView()
                }
            }
            .onAppear {
                if model.serverURL == nil {
                    showSettings = true
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView()
            }
        }
        .onChange(of: model.calls.chatRequest, initial: true) { _, request in
            if let request {
                path = [request.agentId]
                model.calls.chatRequest = nil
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
    var agentId: String? = nil

    private var art: UIImage? {
        guard let agentId else { return nil }
        return UIImage(named: "\(agentId)-avatar")
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            face
                .frame(width: size, height: size)
                .clipShape(Circle())
            if let dot {
                Circle()
                    .fill(Palette.dot(dot))
                    .frame(width: size * 0.27, height: size * 0.27)
                    .overlay {
                        Circle().stroke(Palette.canvas, lineWidth: max(2, size * 0.045))
                    }
                    .offset(x: size * 0.02, y: size * 0.02)
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var face: some View {
        if let art {
            Image(uiImage: art)
                .resizable()
                .scaledToFill()
        } else {
            LinearGradient(colors: [Palette.avatarTop, Palette.avatar], startPoint: .top, endPoint: .bottom)
                .overlay {
                    Text(initials)
                        .font(.system(size: size * 0.34, weight: .semibold))
                        .foregroundStyle(Color.white)
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                        .padding(size * 0.08)
                }
        }
    }
}

struct AgentRowView: View {
    let row: AgentRow

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(initials: row.initials, dot: row.dot, size: 52, agentId: row.id)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(row.name)
                        .font(.headline)
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    Text(TimeText.short(row.time))
                        .font(.subheadline)
                        .foregroundStyle(row.counterIsAttention ? Palette.attention : Palette.text3)
                }
                HStack(alignment: .center, spacing: 6) {
                    previewLine
                    Spacer(minLength: 8)
                    if row.counter > 0 {
                        Text("\(row.counter)")
                            .font(.caption.weight(.bold))
                            .monospacedDigit()
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 6)
                            .frame(minWidth: 22, minHeight: 22)
                            .background(row.counterIsAttention ? Palette.attention : Palette.quietBadge, in: Capsule())
                    }
                }
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var previewLine: some View {
        if let since = row.callStartedAt {
            TimelineView(.periodic(from: Date(), by: 1)) { context in
                Label(ChatDay.duration(context.date.timeIntervalSince(since)), systemImage: "phone.fill")
                    .font(.subheadline.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(Palette.work)
            }
        } else if row.ringing {
            Label(row.preview, systemImage: "phone.fill")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Palette.work)
                .lineLimit(1)
        } else if row.previewIsVoice {
            Label(row.preview, systemImage: "mic.fill")
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
        } else {
            Text(row.preview.isEmpty ? "No messages yet" : row.preview)
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
        }
    }
}
