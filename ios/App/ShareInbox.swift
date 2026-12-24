import Foundation
import SwiftUI
import UIKit
import CrewKit

struct SharedFile: Identifiable, Hashable, Sendable {
    let id: String
    let url: URL
    let name: String
    let mime: String
    let size: Int
}

enum AttachmentStaging {
    static var folder: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("crew-uploads", isDirectory: true)
    }

    static func target(for name: String) -> URL? {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return nil
        }
        let ext: String = (name as NSString).pathExtension
        let base: String = UUID().uuidString
        return folder.appendingPathComponent(ext.isEmpty ? base : "\(base).\(ext)")
    }

    static func copy(_ source: URL, name: String) -> URL? {
        guard let target = target(for: name) else { return nil }
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var failure: NSError? = nil
        var copied: Bool = false
        coordinator.coordinate(readingItemAt: source, options: [.withoutChanges], error: &failure) { (url: URL) in
            copied = (try? FileManager.default.copyItem(at: url, to: target)) != nil
        }
        if copied && failure == nil {
            return target
        }
        remove(target)
        return nil
    }

    static func take(_ source: URL, name: String) -> URL? {
        guard isOwned(source) else {
            return copy(source, name: name)
        }
        guard let target = target(for: name) else {
            remove(source)
            return nil
        }
        let manager = FileManager.default
        if (try? manager.moveItem(at: source, to: target)) != nil {
            return target
        }
        if (try? manager.copyItem(at: source, to: target)) != nil {
            remove(source)
            return target
        }
        remove(target)
        remove(source)
        return nil
    }

    static func isOwned(_ url: URL) -> Bool {
        let manager = FileManager.default
        let roots: [URL] = [manager.urls(for: .documentDirectory, in: .userDomainMask).first, manager.temporaryDirectory].compactMap { $0 }
        let path: String = url.resolvingSymlinksInPath().standardizedFileURL.path
        return roots.contains { (root: URL) -> Bool in
            let prefix: String = root.resolvingSymlinksInPath().standardizedFileURL.path
            return path.hasPrefix(prefix.hasSuffix("/") ? prefix : prefix + "/")
        }
    }

    static func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    static func clear() {
        try? FileManager.default.removeItem(at: folder)
    }
}

@MainActor
enum ScreenPresentations {
    static var shown: Bool {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).contains { $0.isKeyWindow && $0.rootViewController?.presentedViewController != nil }
    }

    static func dismissAll() -> Bool {
        let scenes: [UIWindowScene] = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            for window in scene.windows where window.isKeyWindow {
                guard let root = window.rootViewController, root.presentedViewController != nil else { continue }
                root.dismiss(animated: true)
                return true
            }
        }
        return false
    }
}

struct SendToSheet: View {
    let files: [SharedFile]
    let onPick: (String) -> Void
    let onCancel: () -> Void
    @Environment(CrewModel.self) private var model

    var body: some View {
        let items: [ChatListItem] = model.state.chatList().rows
        NavigationStack {
            List {
                Section {
                    ForEach(files) { (file: SharedFile) in
                        SharedFileRow(file: file)
                    }
                }
                .listRowBackground(Palette.cell)
                Section {
                    if items.isEmpty {
                        ListNote(text: model.state.ready ? "No agents yet" : "Loading…")
                    }
                    ForEach(items) { (item: ChatListItem) in
                        agentRow(item)
                    }
                } header: {
                    CrewSectionHeader(title: "Agents")
                }
                .listRowBackground(Palette.cell)
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Palette.canvas.ignoresSafeArea())
            .navigationTitle("Send to…")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
            }
        }
        .modifier(SheetTheme())
    }

    private func agentRow(_ item: ChatListItem) -> some View {
        let full: Bool = model.uploads.room(for: item.id) <= 0
        let detail: String? = full ? "Already has 10 attachments" : (item.projectName == item.row.name ? nil : item.projectName)
        return Button {
            onPick(item.id)
        } label: {
            HStack(spacing: 12) {
                AgentAvatar(agentId: item.id, name: item.row.name, size: AvatarSize.sheet, dot: item.row.dot, ring: Palette.cell)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.row.name)
                        .font(.crew(.headline))
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    if let detail {
                        Text(detail)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .disabled(full)
        .accessibilityLabel(Text(detail.map { "\(item.row.name), \($0)" } ?? item.row.name))
    }
}

struct SharedFileRow: View {
    let file: SharedFile

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: AudioFiles.isAudio(mime: file.mime, name: file.name) ? "waveform" : (VideoFiles.isVideo(mime: file.mime, name: file.name) ? "film" : "doc"))
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Palette.accentText)
                .frame(width: AvatarSize.sheet, height: AvatarSize.sheet)
                .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(file.name)
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .lineLimit(2)
                Text(AttachmentText.size(file.size))
                    .font(.crew(.caption))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}
