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
    @State private var scrollRequest: Int = 0

    var body: some View {
        let agentName: String = model.agentName(agentId)
        let items: [TimelineItem] = model.state.timeline(agentId: agentId, outbox: model.outbox, now: Date(), calendar: Calendar.current)
        ScrollViewReader { (proxy: ScrollViewProxy) in
            messageList(items: items, agentName: agentName, proxy: proxy)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ChatComposer(agentId: agentId, agentName: agentName) {
                scrollRequest += 1
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                ChatHeader(agentId: agentId)
                CallBar()
                ConnectionBanner()
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .overlay(alignment: .bottom) {
            if let toast {
                ToastLabel(text: toast)
                    .padding(.bottom, 96)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
            }
        }
    }

    private func messageList(items: [TimelineItem], agentName: String, proxy: ScrollViewProxy) -> some View {
        let lastKey: String = items.last?.id ?? ""
        return ScrollView {
            LazyVStack(spacing: 6) {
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
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
        }
        .onChange(of: lastKey) { _, _ in
            arrived(items.last, proxy: proxy)
        }
        .onChange(of: scrollRequest) { _, _ in
            withAnimation(.easeOut(duration: 0.24)) {
                proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
            }
        }
        .overlay(alignment: .bottom) {
            NewMessagesButton(visible: unseen) {
                unseen = false
                withAnimation(.easeOut(duration: 0.25)) {
                    proxy.scrollTo(ChatView.bottomId, anchor: .bottom)
                }
            }
            .padding(.bottom, 10)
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
            withAnimation(.smooth(duration: 0.24)) {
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

struct ChatHeader: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let agentName: String = model.agentName(agentId)
        HStack(spacing: 4) {
            BackButton(title: "Crew") {
                dismiss()
            }
            .frame(minWidth: 88, alignment: .leading)
            NavigationLink(value: CrewRoute.info(agentId)) {
                ChatTitle(agentId: agentId)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(DimOnPress())
            .accessibilityLabel(Text("\(agentName): details and sub-agents"))
            HStack(spacing: 6) {
                if model.state.connection != .open {
                    ConnIndicator(status: model.state.connection)
                }
                CallButton(agentId: agentId)
                NavigationLink(value: CrewRoute.info(agentId)) {
                    AvatarView(initials: Initials.of(agentName), dot: nil, size: 36, agentId: agentId)
                }
                .buttonStyle(PressScale(scale: 0.94))
                .accessibilityLabel(Text("About \(agentName)"))
            }
            .frame(minWidth: 88, alignment: .trailing)
        }
        .padding(.leading, 4)
        .padding(.trailing, 12)
        .frame(height: 56)
        .barBackground()
        .hairline(.bottom)
    }
}

struct BackButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 0) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 22, weight: .semibold))
                    .frame(width: 28, height: 28)
                Text(title)
                    .font(.crew(17))
            }
            .foregroundStyle(Palette.accent)
            .frame(height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(title == "Crew" ? "Back to agents" : "Back to the chat")
    }
}

struct NewMessagesButton: View {
    let visible: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text("New messages")
                    .font(.crew(13, .semibold))
                Image(systemName: "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
            }
            .foregroundStyle(Palette.accentText)
            .padding(.leading, 14)
            .padding(.trailing, 12)
            .frame(height: 34)
            .background(Palette.elevated, in: Capsule())
            .overlay(Capsule().stroke(Palette.border, lineWidth: 1))
            .shadow(color: Palette.popShadow, radius: 20, x: 0, y: 12)
        }
        .buttonStyle(PressScale())
        .opacity(visible ? 1 : 0)
        .scaleEffect(visible ? 1 : 0.96)
        .offset(y: visible ? 0 : 8)
        .allowsHitTesting(visible)
        .animation(.spring(response: 0.3, dampingFraction: 0.7), value: visible)
        .accessibilityHidden(!visible)
    }
}

struct ToastLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.crew(13))
            .foregroundStyle(Color.white)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.hex(0x1C1C21), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .shadow(color: Color.black.opacity(0.22), radius: 16, x: 0, y: 12)
            .padding(.horizontal, 16)
    }
}

struct ChatIntro: View {
    let agentId: String
    let agentName: String

    var body: some View {
        VStack(spacing: 6) {
            AvatarView(initials: Initials.of(agentName), dot: nil, size: 72, agentId: agentId)
            Text(agentName)
                .font(.crew(17, .semibold))
                .foregroundStyle(Palette.text)
                .padding(.top, 6)
            Text("Nothing here yet. Write, record a voice message or call.")
                .font(.crew(17))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: 360)
        .padding(24)
        .frame(maxWidth: .infinity)
        .padding(.top, 80)
    }
}

struct ChatTitle: View {
    let agentId: String
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            Text(model.agentName(agentId))
                .font(.crew(17, .semibold))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
            if let agent = model.state.agent(agentId) {
                HStack(spacing: 4) {
                    Circle()
                        .fill(Palette.dot(model.state.dot(for: agent)))
                        .frame(width: 7, height: 7)
                        .padding(.trailing, 3)
                    if let session = model.calls.session, session.agentId == agentId {
                        HStack(spacing: 4) {
                            Image(systemName: "phone")
                                .font(.system(size: 11, weight: .semibold))
                            CallTimer(since: CallSince.of(session, state: model.state))
                                .font(.crew(13))
                                .monospacedDigit()
                        }
                        .foregroundStyle(Palette.work)
                        Text("· " + AgentPanelModel.statusParts(agent).joined(separator: " · "))
                            .font(.crew(13))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                    } else {
                        Text(AgentPanelModel.statusParts(agent).joined(separator: " · "))
                            .font(.crew(13))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                    }
                }
            }
        }
        .contentShape(Rectangle())
    }
}

struct ChatComposer: View {
    let agentId: String
    let agentName: String
    let onSent: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var text: String = ""
    @State private var loaded: Bool = false
    @State private var voice: VoiceDraft = VoiceDraft()
    @FocusState private var focused: Bool

    private var hasText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var inCall: Bool { model.calls.session != nil }

    var body: some View {
        let reply: ReplyRef? = model.replyTargets.reply(for: agentId)
        HStack(alignment: .bottom, spacing: 10) {
            field(reply: reply)
            if !voice.active {
                swapButton(reply: reply)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .barBackground()
        .hairline(.top)
        .animation(.easeOut(duration: 0.18), value: reply?.id)
        .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hasText)
        .animation(.easeOut(duration: 0.2), value: voice.active)
        .voiceAlerts(voice)
        .onAppear {
            if !loaded {
                text = model.draft(for: agentId)
                loaded = true
            }
        }
        .onDisappear {
            voice.cancel()
        }
        .onChange(of: inCall) { _, calling in
            if calling { voice.cancel() }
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

    private func field(reply: ReplyRef?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let reply {
                ReplyBar(reply: reply, agentName: agentName) {
                    model.clearReply(agentId: agentId)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if voice.active {
                VoiceRecordingRow(draft: voice, onCancel: {
                    voice.cancel()
                }, onSend: {
                    sendVoice(reply: reply)
                })
                .padding(.horizontal, 3)
                .frame(minHeight: 38)
                .transition(.opacity)
            } else {
                TextField("Message", text: $text, prompt: Text("Message").foregroundStyle(Palette.text3), axis: .vertical)
                    .font(.crew(17))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1...8)
                    .focused($focused)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .frame(minHeight: 38)
            }
        }
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).stroke(Palette.borderStrong, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func swapButton(reply: ReplyRef?) -> some View {
        if hasText {
            RoundIconButton(systemImage: "arrow.up", size: 38, iconSize: 17, weight: .bold, foreground: Color.white, background: Palette.accent, label: "Send", action: send)
        } else {
            RoundIconButton(systemImage: "mic", size: 38, iconSize: 18, weight: .medium, foreground: Palette.accent, background: Palette.accentSoft, label: "Record a voice message") {
                voice.begin(blocked: { [model] in model.calls.session != nil })
            }
            .disabled(inCall || voice.starting)
            .opacity(inCall ? 0.45 : 1)
        }
    }

    private func send() {
        guard hasText else { return }
        model.send(text: text, to: agentId)
        text = ""
        onSent()
    }

    private func sendVoice(reply: ReplyRef?) {
        guard let data = voice.finish() else { return }
        model.calls.sendVoiceMessage(agentId: agentId, mime: VoiceRecorder.mime, data: data, questionId: nil, replyTo: reply?.id)
        onSent()
    }
}

struct ReplyBar: View {
    let reply: ReplyRef
    let agentName: String
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrowshape.turn.up.left")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Palette.accent)
            VStack(alignment: .leading, spacing: 0) {
                Text(reply.composerTitle(agentName: agentName))
                    .font(.crew(13, .semibold))
                    .foregroundStyle(Palette.accentText)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if reply.isVoice {
                        Image(systemName: "mic")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(reply.text)
                        .font(.crew(13))
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text2)
            }
            .padding(.leading, 10)
            .overlay(alignment: .leading) {
                Rectangle()
                    .fill(Palette.accent)
                    .frame(width: 3)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Palette.text2)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .accessibilityLabel("Cancel reply")
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .padding(.top, 6)
        .frame(height: 46)
    }
}
