import SwiftUI
import UIKit
import CrewKit

struct InboxView: View {
    @Binding var path: [CrewRoute]
    @Environment(CrewModel.self) private var model
    @State private var removals: AgendaRemovals = AgendaRemovals()

    var body: some View {
        TimelineView(.everyMinute) { context in
            content(model.state.inboxPage(now: context.date, calendar: Calendar.current))
        }
        .background(Palette.canvas.ignoresSafeArea())
        .navigationTitle(InboxText.title)
        .navigationBarTitleDisplayMode(.large)
        .toolbar(.visible, for: .navigationBar)
        .onChange(of: model.state.inbox) { _, items in
            removals.confirm(items.compactMap(\.agenda))
        }
        .task(id: removals.deadline) {
            guard let deadline = removals.deadline else { return }
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow)
            do {
                try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            } catch {
                return
            }
            removals.expire(now: max(Date(), deadline))
        }
    }

    private func content(_ page: InboxPage) -> some View {
        let ids: [String] = page.sections.flatMap(\.entries).map(\.id)
        return List {
            if !page.isEmpty {
                Text(page.summary)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 4, trailing: 4))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
            ForEach(page.sections) { (section: InboxSection) in
                Section {
                    ForEach(section.entries) { (entry: InboxEntry) in
                        row(entry)
                    }
                } header: {
                    CrewSectionHeader(title: section.title, detail: section.detail)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .animation(.snappy, value: ids)
        .overlay {
            if page.isEmpty && model.state.ready {
                ContentUnavailableView(InboxText.empty, systemImage: "checkmark.circle")
            }
        }
    }

    @ViewBuilder
    private func row(_ entry: InboxEntry) -> some View {
        switch InboxSectionKind.of(entry.kind) ?? .needsAnswer {
        case .missedCalls:
            missedCallRow(entry)
        case .toDiscuss:
            agendaRow(entry)
        case .needsAnswer:
            cardRow(entry)
        }
    }

    private func cardRow(_ entry: InboxEntry) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            InboxAgentLine(entry: entry) {
                openChat(entry.agentId)
            }
            .padding(.horizontal, 6)
            card(entry)
        }
        .padding(.vertical, 6)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    @ViewBuilder
    private func card(_ entry: InboxEntry) -> some View {
        if let message = entry.message, let question = entry.question {
            ChatQuestionCard(message: message, card: question, agentName: entry.agentName)
        } else if let message = entry.message, let secret = entry.secret {
            SecretCardView(message: message, secret: secret, agentName: entry.agentName)
        } else {
            InboxPromptNotice(text: entry.promptText, link: entry.promptLink)
        }
    }

    private func missedCallRow(_ entry: InboxEntry) -> some View {
        let callable: Bool = model.canCall(agentId: entry.agentId)
        return VStack(alignment: .leading, spacing: 10) {
            InboxAgentLine(entry: entry) {
                openChat(entry.agentId)
            }
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: "phone.arrow.down.left.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Palette.urgent)
                    .frame(width: 36, height: 36)
                    .background(Palette.urgentSoft, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Missed call")
                        .font(.crew(.subheadline).weight(.semibold))
                        .foregroundStyle(Palette.text)
                    if !entry.callLine.isEmpty {
                        Text(entry.callLine)
                            .font(.crew(.caption))
                            .foregroundStyle(Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                InboxButton(title: "Call back", systemImage: "phone.fill", prominent: true) {
                    callBack(entry.agentId)
                }
                .disabled(!callable)
                .opacity(callable ? 1 : 0.45)
                .accessibilityLabel("Call \(entry.agentName) back")
            }
        }
        .padding(.vertical, 6)
        .listRowBackground(Palette.cell)
    }

    private func agendaRow(_ entry: InboxEntry) -> some View {
        let busy: Bool = entry.agenda.map { removals.isPending($0.id) } ?? false
        let callable: Bool = model.canCall(agentId: entry.agentId)
        return VStack(alignment: .leading, spacing: 8) {
            InboxAgentLine(entry: entry) {
                openChat(entry.agentId)
            }
            Text(entry.agenda?.text ?? "")
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                InboxButton(title: "Call", systemImage: "phone.fill") {
                    model.call(agentId: entry.agentId)
                }
                .disabled(!callable)
                .opacity(callable ? 1 : 0.45)
                .accessibilityLabel("Call \(entry.agentName)")
                InboxButton(title: "Chat", systemImage: "bubble.left.fill") {
                    openChat(entry.agentId)
                }
                .accessibilityLabel("Open the chat with \(entry.agentName)")
                Spacer(minLength: 0)
            }
        }
        .padding(.vertical, 6)
        .opacity(busy ? 0.5 : 1)
        .animation(.easeOut(duration: 0.2), value: busy)
        .listRowBackground(Palette.cell)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button {
                done(entry)
            } label: {
                Label("Done", systemImage: "checkmark")
            }
            .tint(Palette.work)
        }
    }

    private func openChat(_ agentId: String) {
        path.append(.chat(agentId))
    }

    private func callBack(_ agentId: String) {
        openChat(agentId)
        model.call(agentId: agentId)
    }

    private func done(_ entry: InboxEntry) {
        guard let item = entry.agenda, removals.begin(item.id, at: Date()) else { return }
        CrewHaptics.light()
        model.removeAgendaItem(agentId: entry.agentId, itemId: item.id)
    }
}

struct InboxAgentLine: View {
    let entry: InboxEntry
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                AgentAvatar(agentId: entry.agentId, name: entry.agentName, size: AvatarSize.island)
                Text(entry.agentName)
                    .font(.crew(.footnoteEmphasized))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                if !entry.age.isEmpty {
                    Text(entry.age)
                        .font(.crew(.caption))
                        .foregroundStyle(Palette.text3)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.crew(.caption))
                    .fontWeight(.semibold)
                    .foregroundStyle(Palette.text3)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(entry.age.isEmpty ? entry.agentName : "\(entry.agentName), \(entry.age)")
        .accessibilityHint("Opens the chat")
        .accessibilityAddTraits(.isButton)
    }
}

struct InboxButton: View {
    let title: String
    let systemImage: String
    var prominent: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: systemImage)
                    .font(.system(size: 13, weight: .semibold))
                Text(title)
                    .font(.crew(.subheadline).weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(prominent ? Palette.onAccent : Palette.text)
            .padding(.horizontal, 14)
            .frame(minHeight: 34)
            .background(prominent ? Palette.accent : Palette.muted, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(PressScale())
    }
}

struct InboxPromptNotice: View {
    let text: String
    let link: URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12, weight: .semibold))
            Text(RichText.linkified(text))
                .font(.crew(.footnote))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let link {
                Button {
                    openURL(link)
                } label: {
                    Text("Open in T3")
                        .font(.crew(.footnoteEmphasized))
                        .foregroundStyle(Palette.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Palette.surface, in: Capsule())
                }
                .buttonStyle(PressScale())
            }
        }
        .foregroundStyle(Palette.wait)
        .padding(.leading, 14)
        .padding(.trailing, link == nil ? 14 : 8)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.waitSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

struct WaitingForYouRow: View {
    let page: InboxPage

    static func badge(_ tone: InboxTone) -> BadgeKind {
        tone == .attention ? .attention : .muted
    }

    static func accessibility(_ page: InboxPage) -> String {
        "\(InboxText.title), \(page.summary)"
    }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "tray.full.fill")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Palette.accentText)
                .frame(width: AvatarSize.row, height: AvatarSize.row)
                .background(Palette.accentSoft, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(InboxText.title)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                Text(page.summary)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            BadgeView(count: page.count, kind: WaitingForYouRow.badge(page.tone))
                .animation(.snappy, value: page.count)
        }
        .padding(.vertical, 10)
        .frame(minHeight: Metrics.listRowHeight)
        .contentShape(Rectangle())
    }
}
