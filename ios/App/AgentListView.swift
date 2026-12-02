import SwiftUI
import UIKit
import CrewKit

enum CrewRoute: Hashable {
    case chat(String)
    case info(String)

    var agentId: String {
        switch self {
        case .chat(let id): return id
        case .info(let id): return id
        }
    }
}

struct AgentListView: View {
    @Environment(CrewModel.self) private var model
    @State private var showSettings: Bool = false
    @State private var path: [CrewRoute] = []

    var body: some View {
        NavigationStack(path: $path) {
            list
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: CrewRoute.self) { route in
                    switch route {
                    case .chat(let agentId):
                        ChatView(agentId: agentId)
                    case .info(let agentId):
                        AgentPanelView(agentId: agentId)
                    }
                }
        }
        .onChange(of: path) { old, new in
            syncOpenChat(old: old.last?.agentId, new: new.last?.agentId)
        }
        .onChange(of: model.calls.chatRequest, initial: true) { _, request in
            if let request {
                path = [.chat(request.agentId)]
                model.calls.chatRequest = nil
            }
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
                .background(Palette.canvas.ignoresSafeArea())
            }
        }
        .onAppear {
            if model.serverURL == nil {
                showSettings = true
            }
        }
        .sheet(isPresented: $showSettings) {
            SettingsView()
                .environment(model)
        }
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                topRow
                CrewLogoView(height: 34)
                    .padding(.horizontal, 16)
                    .padding(.top, 2)
                    .frame(height: 43, alignment: .center)
                    .accessibilityAddTraits(.isHeader)
                if model.state.totalAttention > 0 {
                    WaitingRow(count: model.state.totalAttention) {
                        if let agent = model.state.agents.first(where: { $0.attention > 0 }) {
                            path.append(.chat(agent.id))
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 8)
                }
                rows
            }
            .padding(.bottom, 24)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .background {
            SwipeBackEnabler()
                .frame(width: 0, height: 0)
                .accessibilityHidden(true)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                CallBar()
                ConnectionBanner()
            }
        }
    }

    private var topRow: some View {
        HStack(spacing: 8) {
            if model.state.connection != .open {
                ConnIndicator(status: model.state.connection, hint: true)
                    .transition(.opacity)
            }
            Spacer(minLength: 8)
            Button {
                showSettings = true
            } label: {
                Image(systemName: "slider.vertical.3")
                    .font(.system(size: 19, weight: .regular))
                    .foregroundStyle(Palette.accent)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressScale(scale: 0.94))
            .accessibilityLabel("Settings")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .frame(height: 44)
        .animation(.easeOut(duration: 0.2), value: model.state.connection)
    }

    @ViewBuilder
    private var rows: some View {
        let items: [AgentRow] = model.state.agentRows()
        LazyVStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { pair in
                NavigationLink(value: CrewRoute.chat(pair.element.id)) {
                    AgentRowView(row: pair.element, last: pair.offset == items.count - 1)
                }
                .buttonStyle(RowPressStyle())
            }
        }
        if !model.state.ready {
            Text("Loading…")
                .font(.footnote)
                .foregroundStyle(Palette.text3)
                .padding(.horizontal, 26)
                .padding(.vertical, 12)
        } else if model.state.agents.isEmpty {
            Text("No agents yet")
                .font(.footnote)
                .foregroundStyle(Palette.text3)
                .padding(.horizontal, 26)
                .padding(.vertical, 12)
        }
    }

    private func syncOpenChat(old: String?, new: String?) {
        if old == new { return }
        if let old {
            model.closeChat(old)
        }
        if let new {
            model.openChat(new)
        }
    }
}

struct RowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.pressed : Color.clear)
    }
}

struct CrewLogoView: View {
    var height: CGFloat = 34

    var body: some View {
        if let image = UIImage(named: "crew-logo") {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .frame(height: height)
                .accessibilityLabel("Crew")
        } else {
            Text("Crew")
                .font(.title2.weight(.semibold))
        }
    }
}

struct WaitingRow: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Circle()
                    .fill(Palette.wait)
                    .frame(width: 8, height: 8)
                Text(count == 1 ? "1 open question" : "\(count) open questions")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 15, weight: .semibold))
            }
            .foregroundStyle(Palette.wait)
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(Palette.waitSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(PressScale(scale: 0.98))
    }
}

struct AttentionRow: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        WaitingRow(count: count, action: action)
    }
}

struct AgentRowView: View {
    let row: AgentRow
    var last: Bool = false

    var body: some View {
        HStack(spacing: 12) {
            AgentAvatar(agentId: row.id, name: row.name, size: 52, dot: row.dot)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(row.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    Text(TimeText.short(row.time))
                        .font(.subheadline)
                        .foregroundStyle(Palette.text3)
                }
                HStack(alignment: .center, spacing: 8) {
                    previewLine
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if row.counter > 0 {
                        Text("\(row.counter)")
                            .font(.footnote.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 7)
                            .frame(minWidth: 22, minHeight: 22)
                            .background(row.counterIsAttention ? Palette.wait : Palette.quiet, in: Capsule())
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                .animation(.snappy, value: row.counter)
            }
            .padding(.trailing, 16)
            .frame(maxHeight: .infinity)
            .overlay(alignment: .bottom) {
                if !last {
                    Rectangle()
                        .fill(Palette.separator)
                        .frame(height: 0.5)
                }
            }
        }
        .padding(.leading, 16)
        .frame(height: 76)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var previewLine: some View {
        if let since = row.callStartedAt {
            TimelineView(.periodic(from: Date(), by: 1)) { context in
                HStack(spacing: 5) {
                    Image(systemName: "phone")
                        .font(.system(size: 13, weight: .semibold))
                    Text(ChatDay.duration(context.date.timeIntervalSince(since)))
                        .font(.subheadline)
                        .monospacedDigit()
                }
                .foregroundStyle(Palette.work)
            }
        } else if row.ringing {
            HStack(spacing: 5) {
                Image(systemName: "phone")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.work)
                Text(row.preview)
                    .font(.subheadline)
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
        } else if row.previewIsVoice {
            HStack(spacing: 5) {
                Image(systemName: "mic")
                    .font(.system(size: 13, weight: .medium))
                Text(row.preview)
                    .font(.subheadline)
                    .lineLimit(1)
            }
            .foregroundStyle(Palette.text2)
        } else {
            Text(row.preview.isEmpty ? "No messages yet" : row.preview)
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
        }
    }
}
