import SwiftUI
import UIKit
import CrewKit

struct ChatView: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @State private var draft: String = ""

    var body: some View {
        let items: [ChatItem] = model.state.chatItems(agentId: agentId, outbox: model.outbox)
        let lastId: String? = items.last?.id
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(items) { item in
                        ChatItemView(item: item)
                            .id(item.id)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Palette.chatBackground)
            .onAppear {
                if let lastId {
                    proxy.scrollTo(lastId, anchor: .bottom)
                }
            }
            .onChange(of: lastId) { _, newId in
                if let newId {
                    withAnimation(.easeOut(duration: 0.2)) {
                        proxy.scrollTo(newId, anchor: .bottom)
                    }
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ComposerView(draft: $draft) {
                model.send(text: draft, to: agentId)
                draft = ""
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            ConnectionBanner()
        }
        .navigationTitle(model.agentName(agentId))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                ChatTitle(agentId: agentId)
            }
        }
        .onAppear {
            model.openChat(agentId)
        }
        .onDisappear {
            model.closeChat(agentId)
        }
    }
}

struct ChatTitle: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 1) {
            Text(model.agentName(agentId))
                .font(.headline)
            if let agent = model.state.agent(agentId) {
                Text(subtitle(agent))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func subtitle(_ agent: AgentView) -> String {
        var parts: [String] = []
        if agent.openQuestions > 0 {
            parts.append(agent.openQuestions == 1 ? "1 question" : "\(agent.openQuestions) questions")
        }
        let active: Int = agent.subagents.filter { $0.state == .active || $0.state == .queued }.count
        if active > 0 {
            parts.append(active == 1 ? "1 sub-agent" : "\(active) sub-agents")
        }
        if parts.isEmpty {
            switch agent.status {
            case .working: return "working"
            case .refreshing: return "refreshing memory"
            case .error: return "error"
            case .waitingForYou: return "waiting for you"
            default: return "idle"
            }
        }
        return parts.joined(separator: " · ")
    }
}

struct ComposerView: View {
    @Binding var draft: String
    let onSend: () -> Void

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Message", text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            Button(action: onSend) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 32))
            }
            .disabled(!canSend)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }
}
