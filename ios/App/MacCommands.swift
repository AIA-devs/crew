#if targetEnvironment(macCatalyst)
import SwiftUI
import CrewKit

struct CrewCommands: Commands {
    let model: CrewModel
    let router: MacRouter

    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") {
                router.perform(.settings)
            }
            .keyboardShortcut(",", modifiers: .command)
        }
        CommandGroup(replacing: .newItem) {
            MacAttachItem(router: router)
        }
        CommandGroup(replacing: .textEditing) {
            Button("Find…") {
                router.perform(.find)
            }
            .keyboardShortcut("f", modifiers: .command)
        }
        CommandGroup(replacing: .textFormatting) {}
        SidebarCommands()
        CommandGroup(after: .sidebar) {
            MacInfoItem(router: router)
        }
        CommandMenu("Chats") {
            MacChatItems(router: router)
        }
        CommandMenu("Call") {
            MacCallItems(model: model, router: router)
        }
    }
}

struct MacAttachItem: View {
    let router: MacRouter

    var body: some View {
        Button("Attach File…") {
            router.perform(.attach)
        }
        .keyboardShortcut("a", modifiers: [.command, .shift])
        .disabled(router.selectedChat == nil)
    }
}

struct MacInfoItem: View {
    let router: MacRouter

    var body: some View {
        Button(router.showInfo ? "Hide Agent Info" : "Show Agent Info") {
            router.toggleInfo()
        }
        .keyboardShortcut("i", modifiers: .command)
        .disabled(router.selectedChat == nil)
    }
}

struct MacChatItems: View {
    let router: MacRouter

    var body: some View {
        let shortcuts: [MacChatEntry] = Array(router.chats.prefix(9))
        Button("Waiting for You") {
            router.perform(.select(.inbox))
        }
        .keyboardShortcut("0", modifiers: .command)
        if !shortcuts.isEmpty {
            Divider()
        }
        ForEach(Array(shortcuts.enumerated()), id: \.element.id) { (pair: EnumeratedSequence<[MacChatEntry]>.Element) in
            Button(pair.element.name) {
                router.perform(.select(.chat(pair.element.id)))
            }
            .keyboardShortcut(KeyEquivalent(Character(String(pair.offset + 1))), modifiers: .command)
        }
        Divider()
        Button("Next Chat") {
            router.perform(.next)
        }
        .keyboardShortcut(.tab, modifiers: .control)
        .disabled(router.chats.isEmpty)
        Button("Previous Chat") {
            router.perform(.previous)
        }
        .keyboardShortcut(.tab, modifiers: [.control, .shift])
        .disabled(router.chats.isEmpty)
    }
}

struct MacCallItems: View {
    let model: CrewModel
    let router: MacRouter

    var body: some View {
        let calls: CallController = model.calls
        let session: CallSession? = calls.session
        let agentId: String? = router.selectedChat
        Button(title(agentId: agentId, session: session)) {
            guard let agentId else { return }
            CallAction.perform(model: model, agentId: agentId)
        }
        .keyboardShortcut("c", modifiers: [.command, .shift])
        .disabled(agentId == nil || (session != nil && session?.agentId != agentId))
        Button("End Call") {
            calls.end()
        }
        .keyboardShortcut("h", modifiers: [.command, .shift])
        .disabled(session == nil)
    }

    private func title(agentId: String?, session: CallSession?) -> String {
        guard let agentId else { return "Call" }
        if session?.agentId == agentId { return "Show Call" }
        let live: CallView? = model.calls.liveCall(agentId: agentId)
        if let live, live.status == .ringing, live.direction == .outgoing { return "Answer Call" }
        if live?.status == .active { return "Join Call" }
        return "Call \(router.name(agentId))"
    }
}
#endif
