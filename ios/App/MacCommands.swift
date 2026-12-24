#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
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
            Button("Record Voice Message") {
                router.perform(.record)
            }
            .keyboardShortcut("r", modifiers: .command)
        }
        CommandGroup(replacing: .saveItem) {
            Button("Save") {
                router.perform(.save)
            }
            .keyboardShortcut("s", modifiers: .command)
        }
        CommandGroup(after: .pasteboard) {
            MacFindItems(router: router)
        }
        CommandGroup(replacing: .textFormatting) {}
        SidebarCommands()
        CommandGroup(after: .sidebar) {
            MacInfoItem(router: router)
            MacFilesItem(router: router)
            MacFlockItem(router: router)
            Divider()
            MacZoomItems()
        }
        CommandMenu("Chats") {
            MacChatItems(router: router)
        }
        CommandMenu("Call") {
            MacCallItems(model: model, router: router)
        }
    }
}

@MainActor
enum MacSystemMenus {
    static func install() {
        guard #available(iOS 26, *) else { return }
        let configuration: UIMainMenuSystem.Configuration = UIMainMenuSystem.Configuration()
        configuration.findingPreference = .removed
        configuration.textFormattingPreference = .included
        UIMainMenuSystem.shared.setBuildConfiguration(configuration)
    }
}

struct MacFindItems: View {
    let router: MacRouter

    var body: some View {
        Button("Find in Chat…") {
            router.perform(router.selectedChat == nil ? .searchChats : .find)
        }
        .keyboardShortcut("f", modifiers: .command)
        Button("Find Next") {
            router.perform(.findNext)
        }
        .keyboardShortcut("g", modifiers: .command)
        .disabled(!router.canFindNext)
        Button("Find Previous") {
            router.perform(.findPrevious)
        }
        .keyboardShortcut("g", modifiers: [.command, .shift])
        .disabled(!router.canFindNext)
        Divider()
        Button("Search Chats…") {
            router.perform(.searchChats)
        }
        .keyboardShortcut("f", modifiers: [.command, .shift])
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

struct MacFilesItem: View {
    let router: MacRouter

    var body: some View {
        Button("Files") {
            router.openWorkspace()
        }
        .keyboardShortcut("e", modifiers: [.command, .shift])
    }
}

struct MacFlockItem: View {
    let router: MacRouter

    var body: some View {
        Button("Flock") {
            router.perform(.select(.flock))
        }
        .keyboardShortcut("l", modifiers: [.command, .shift])
    }
}

struct MacChatItems: View {
    let router: MacRouter

    var body: some View {
        Button("Tasks") {
            router.perform(.select(.inbox))
        }
        .keyboardShortcut("0", modifiers: .command)
        Divider()
        Group {
            item(1)
            item(2)
            item(3)
            item(4)
            item(5)
            item(6)
            item(7)
            item(8)
            item(9)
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

    private func item(_ number: Int) -> some View {
        Button(title(number)) {
            router.selectChat(at: number - 1)
        }
        .keyboardShortcut(KeyEquivalent(Character(String(number))), modifiers: .command)
    }

    private func title(_ number: Int) -> String {
        let chats: [MacChatEntry] = router.chats
        return chats.indices.contains(number - 1) ? chats[number - 1].name : "Chat \(number)"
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
