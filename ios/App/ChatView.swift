import SwiftUI
import UIKit
import CrewKit

struct ChatView: View {
    static let bottomId: String = "chat-bottom"

    let agentId: String
    @Environment(CrewModel.self) private var model
    @State private var atBottom: Bool = true
    @State private var unseen: Bool = false
    @State private var flashId: Int? = nil
    @State private var toast: String? = nil
    @State private var showPanel: Bool = false
    @State private var scrollRequest: Int = 0

    var body: some View {
        let agentName: String = model.agentName(agentId)
        let items: [TimelineItem] = model.state.timeline(agentId: agentId, outbox: model.outbox, now: Date(), calendar: Calendar.current)
        ScrollViewReader { (proxy: ScrollViewProxy) in
            messageList(items: items, agentName: agentName, proxy: proxy)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ChatComposer(agentId: agentId, agentName: agentName) {
                scrollRequest += 1
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            ConnectionBanner()
        }
        .navigationTitle(agentName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button {
                    showPanel = true
                } label: {
                    ChatTitle(agentId: agentId)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("\(agentName): details and sub-agents"))
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                CallButton(agentId: agentId)
                Button {
                    showPanel = true
                } label: {
                    AvatarView(initials: Initials.of(agentName), dot: nil, size: 34, agentId: agentId)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("About \(agentName)"))
            }
        }
        .sheet(isPresented: $showPanel) {
            AgentPanelView(agentId: agentId)
                .environment(model)
        }
        .onAppear {
            model.openChat(agentId)
        }
        .onDisappear {
            model.closeChat(agentId)
        }
    }

    private func messageList(items: [TimelineItem], agentName: String, proxy: ScrollViewProxy) -> some View {
        let lastKey: String = items.last?.id ?? ""
        return ScrollView {
            LazyVStack(spacing: 8) {
                if items.isEmpty {
                    ChatIntro(agentId: agentId, agentName: agentName)
                }
                ForEach(items) { (item: TimelineItem) in
                    TimelineRowView(item: item, agentName: agentName, flashed: isFlashed(item)) { (id: Int) in
                        jump(to: id, items: items, proxy: proxy)
                    }
                    .id(item.id)
                }
                Color.clear
                    .frame(height: 1)
                    .id(ChatView.bottomId)
                    .onAppear {
                        atBottom = true
                        unseen = false
                    }
                    .onDisappear {
                        atBottom = false
                    }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.canvas)
        .onAppear {
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
        }
        .onChange(of: lastKey) { _, _ in
            arrived(items.last, proxy: proxy)
        }
        .onChange(of: scrollRequest) { _, _ in
            withAnimation(.easeOut(duration: 0.2)) {
                proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if unseen {
                NewMessagesButton {
                    unseen = false
                    withAnimation(.easeOut(duration: 0.25)) {
                        proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
                    }
                }
                .transition(.opacity)
            }
        }
        .overlay(alignment: .top) {
            if let toast {
                ToastLabel(text: toast)
                    .transition(.opacity)
            }
        }
    }

    private func isFlashed(_ item: TimelineItem) -> Bool {
        guard let flashId else { return false }
        return item.id == ChatDay.messageId(flashId)
    }

    private func arrived(_ last: TimelineItem?, proxy: ScrollViewProxy) {
        guard let last else { return }
        let mine: Bool
        switch last {
        case .pending:
            mine = true
        case .message(let message):
            mine = message.role == .andrei
        case .day, .typing:
            mine = false
        }
        if mine || atBottom {
            withAnimation(.easeOut(duration: 0.2)) {
                proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            }
        } else if case .message = last {
            withAnimation(.easeOut(duration: 0.2)) {
                unseen = true
            }
        }
    }

    private func jump(to id: Int, items: [TimelineItem], proxy: ScrollViewProxy) {
        let key: String = ChatDay.messageId(id)
        guard items.contains(where: { $0.id == key }) else {
            show(toast: "The original message is no longer in this chat")
            return
        }
        withAnimation(.easeInOut(duration: 0.3)) {
            proxy.scrollTo(key, anchor: .center)
        }
        flashId = id
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if flashId == id {
                flashId = nil
            }
        }
    }

    private func show(toast text: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            toast = text
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_200_000_000)
            if toast == text {
                withAnimation(.easeOut(duration: 0.2)) {
                    toast = nil
                }
            }
        }
    }
}

struct NewMessagesButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("New messages", systemImage: "chevron.down")
                .font(.footnote.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Palette.elevated, in: Capsule())
                .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .foregroundStyle(Palette.accent)
        .padding(12)
    }
}

struct ToastLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Palette.elevated, in: Capsule())
            .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
            .padding(.top, 8)
    }
}

struct ChatIntro: View {
    let agentId: String
    let agentName: String

    var body: some View {
        VStack(spacing: 10) {
            AvatarView(initials: Initials.of(agentName), dot: nil, size: 72, agentId: agentId)
            Text(agentName)
                .font(.headline)
            Text("Nothing here yet. Write, record a voice message or call.")
                .font(.subheadline)
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 80)
    }
}

struct ChatTitle: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 1) {
            Text(model.agentName(agentId))
                .font(.headline)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
            if let agent = model.state.agent(agentId) {
                HStack(spacing: 5) {
                    Circle()
                        .fill(Palette.dot(model.state.dot(for: agent)))
                        .frame(width: 6, height: 6)
                    Text(AgentPanelModel.statusParts(agent).joined(separator: " · "))
                        .font(.caption)
                        .foregroundStyle(Palette.text2)
                        .lineLimit(1)
                }
            }
        }
    }
}

struct ChatComposer: View {
    let agentId: String
    let agentName: String
    let onSent: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var text: String = ""
    @State private var loaded: Bool = false
    @State private var recording: Bool = false
    @FocusState private var focused: Bool

    private var hasText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        let reply: ReplyRef? = model.replyTargets.reply(for: agentId)
        VStack(spacing: 0) {
            if let reply {
                ReplyBar(reply: reply, agentName: agentName) {
                    model.clearReply(agentId: agentId)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            HStack(alignment: .bottom, spacing: 8) {
                if !recording {
                    TextField("Message", text: $text, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($focused)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Palette.border, lineWidth: 1))
                }
                if hasText && !recording {
                    Button(action: send) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 34))
                            .foregroundStyle(Palette.accent)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Send")
                } else {
                    VoiceMessageButton(agentId: agentId, replyTo: reply?.id, questionId: nil, isRecording: $recording)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(.bar)
        .animation(.easeOut(duration: 0.18), value: reply?.id)
        .onAppear {
            if !loaded {
                text = model.draft(for: agentId)
                loaded = true
            }
        }
        .onChange(of: text) { _, newValue in
            model.setDraft(newValue, for: agentId)
        }
        .onChange(of: reply?.id) { _, newValue in
            if newValue != nil {
                focused = true
            }
        }
    }

    private func send() {
        guard hasText else { return }
        model.send(text: text, to: agentId)
        text = ""
        onSent()
    }
}

struct ReplyBar: View {
    let reply: ReplyRef
    let agentName: String
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrowshape.turn.up.left.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Palette.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text(reply.composerTitle(agentName: agentName))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.accent)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic.fill")
                            .font(.caption2)
                    }
                    Text(reply.text)
                        .font(.footnote)
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text2)
            }
            .padding(.leading, 9)
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(Palette.accent)
                    .frame(width: 3)
            }
            Spacer(minLength: 4)
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Palette.text2)
                    .frame(width: 30, height: 30)
                    .background(Palette.muted, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel reply")
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
    }
}
