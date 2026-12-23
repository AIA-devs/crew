import SwiftUI
import UIKit
import CrewKit

enum ServerFolderMetrics {
    #if targetEnvironment(macCatalyst)
    static let rowHeight: CGFloat = 40
    #else
    static let rowHeight: CGFloat = 44
    #endif
    static let indent: CGFloat = 18
    static let chevron: CGFloat = 14
    static let icon: CGFloat = 24
    static let gap: CGFloat = 6
    static let pathBar: CGFloat = 40
}

struct ServerFolderBody: View {
    let session: ServerFileSession
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let tree = session.tree {
            VStack(spacing: 0) {
                ServerFolderPathBar(crumbs: tree.crumbs, workspace: tree.isWorkspace) { (path: String) in
                    session.reroot(path, socket: model.serverURL)
                }
                content(tree)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    @ViewBuilder
    private func content(_ tree: ServerFolderTree) -> some View {
        switch tree.rootState {
        case .loaded(let root):
            if root.entries.isEmpty {
                empty(root)
            } else {
                list(tree, root: root)
            }
        case .failed(let message):
            ServerFileFailureView(message: message) {
                session.retryFolder(tree.rootPath, socket: model.serverURL)
            }
        case .loading, nil:
            ProgressView()
                .tint(Palette.text3)
        }
    }

    private func list(_ tree: ServerFolderTree, root: ServerFolder) -> some View {
        let notes: [String] = root.notes
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(tree.rows) { (row: ServerFolderRow) in
                    ServerFolderRowView(row: row, onTap: {
                        tap(row)
                    }, onRetry: { (path: String) in
                        session.retryFolder(path, socket: model.serverURL)
                    }, onShowOnly: { (path: String) in
                        session.reroot(path, socket: model.serverURL)
                    })
                }
                if !notes.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(notes, id: \.self) { (note: String) in
                            Text(verbatim: note)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text3)
                    .padding(.horizontal, Spacing.gutter)
                    .padding(.top, 14)
                }
            }
            .padding(.top, 6)
            .padding(.bottom, Spacing.xxl)
        }
        .refreshable {
            await session.refresh(socket: model.serverURL)
        }
    }

    private func empty(_ root: ServerFolder) -> some View {
        ScrollView {
            VStack(spacing: 10) {
                Image(systemName: root.isWorkspace ? "folder.badge.questionmark" : "folder")
                    .font(.system(size: 30, weight: .regular))
                    .foregroundStyle(Palette.text3)
                    .accessibilityHidden(true)
                ForEach(root.notes, id: \.self) { (note: String) in
                    Text(verbatim: note)
                        .font(.crew(.body))
                        .foregroundStyle(Palette.text2)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, Spacing.xxl)
            .padding(.top, 72)
        }
        .refreshable {
            await session.refresh(socket: model.serverURL)
        }
    }

    private func tap(_ row: ServerFolderRow) {
        guard let entry = row.entry else { return }
        if entry.isFolder {
            session.toggle(entry.path, socket: model.serverURL)
        } else if let url = ServerFileLink.url(path: entry.path, line: nil) {
            openURL(url)
        }
    }
}

struct ServerFolderPathBar: View {
    let crumbs: [ServerFolderCrumb]
    let workspace: Bool
    let onPick: (String) -> Void

    var body: some View {
        ScrollViewReader { (proxy: ScrollViewProxy) in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    crumb(ServerFolderText.workspace, path: "", current: crumbs.isEmpty)
                        .id(-1)
                    ForEach(Array(crumbs.enumerated()), id: \.offset) { (pair: (offset: Int, element: ServerFolderCrumb)) in
                        Image(systemName: "chevron.compact.right")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Palette.text3)
                            .accessibilityHidden(true)
                        crumb(pair.element.name, path: pair.element.path, current: pair.offset == crumbs.count - 1)
                            .id(pair.offset)
                    }
                }
                .padding(.horizontal, Spacing.gutter - 8)
            }
            .onChange(of: crumbs, initial: true) { _, value in
                proxy.scrollTo(value.isEmpty ? -1 : value.count - 1, anchor: .trailing)
            }
        }
        .frame(height: ServerFolderMetrics.pathBar)
        .frame(maxWidth: .infinity)
        .background(Palette.canvas)
        .hairline(.bottom)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Path")
    }

    private func crumb(_ name: String, path: String, current: Bool) -> some View {
        Button {
            onPick(path)
        } label: {
            Text(verbatim: name)
                .font(.crew(.subheadline).weight(current ? .semibold : .regular))
                .foregroundStyle(current ? Palette.text : Palette.accentText)
                .lineLimit(1)
                .padding(.horizontal, 8)
                .frame(height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(ServerFolderPressStyle(radius: 8))
        .disabled(current)
        .accessibilityLabel(Text(verbatim: name))
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}

struct ServerFolderPressStyle: ButtonStyle {
    var radius: CGFloat = 0

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.pressed : Color.clear, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

struct ServerFolderRowView: View {
    let row: ServerFolderRow
    let onTap: () -> Void
    let onRetry: (String) -> Void
    let onShowOnly: (String) -> Void
    @State private var hovering: Bool = false

    var body: some View {
        switch row.kind {
        case .entry(let entry, let state, let display):
            entryRow(entry, state: state, display: display)
        case .note(let text):
            Text(verbatim: text)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text3)
                .lineLimit(2)
                .padding(.leading, lead + ServerFolderMetrics.chevron + ServerFolderMetrics.gap)
                .padding(.trailing, Spacing.gutter)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
        }
    }

    private var lead: CGFloat {
        Spacing.gutter + CGFloat(row.depth) * ServerFolderMetrics.indent
    }

    private func entryRow(_ entry: ServerFolderEntry, state: ServerFolderRowState, display: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: onTap) {
                line(entry, state: state)
            }
            .buttonStyle(ServerFolderPressStyle())
            .background(hovering ? Palette.pressed : Color.clear)
            .onHover { (inside: Bool) in
                hovering = inside
            }
            .contextMenu {
                Button {
                    UIPasteboard.general.string = display
                } label: {
                    Label("Copy Path", systemImage: "doc.on.doc")
                }
                if entry.isFolder {
                    Button {
                        onShowOnly(entry.path)
                    } label: {
                        Label("Show Only This Folder", systemImage: "scope")
                    }
                }
            }
            .accessibilityLabel(Text(verbatim: entry.name))
            .accessibilityValue(Text(verbatim: value(entry, state: state)))
            .accessibilityHint(entry.isFolder ? Text("Shows or hides what is inside") : Text("Opens the file"))
            if case .failed(let message) = state {
                failure(message, path: entry.path)
            }
        }
    }

    private func line(_ entry: ServerFolderEntry, state: ServerFolderRowState) -> some View {
        HStack(spacing: ServerFolderMetrics.gap) {
            Group {
                if entry.isFolder {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Palette.text3)
                        .rotationEffect(.degrees(state == .open || state == .loading ? 90 : 0))
                        .animation(.easeOut(duration: 0.15), value: state)
                }
            }
            .frame(width: ServerFolderMetrics.chevron)
            Image(systemName: ServerFileIcon.symbol(name: entry.name, kind: entry.kind))
                .font(.system(size: 16, weight: .regular))
                .symbolVariant(entry.isFolder ? .fill : .none)
                .foregroundStyle(entry.isFolder ? Palette.accentText : Palette.text2)
                .frame(width: ServerFolderMetrics.icon)
            Text(verbatim: entry.name)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .truncationMode(.middle)
            if entry.link {
                Image(systemName: "arrow.turn.up.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Palette.text3)
            }
            Spacer(minLength: 8)
            if state == .loading {
                ProgressView()
                    .controlSize(.small)
                    .tint(Palette.text3)
            } else if let size = entry.size, !entry.isFolder {
                Text(verbatim: AttachmentText.size(size))
                    .font(.crew(.footnote))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
        }
        .padding(.leading, lead)
        .padding(.trailing, Spacing.gutter)
        .frame(maxWidth: .infinity, minHeight: ServerFolderMetrics.rowHeight, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func failure(_ message: String, path: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: message)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                onRetry(path)
            } label: {
                Text("Try Again")
                    .font(.crew(.footnote).weight(.semibold))
                    .foregroundStyle(Palette.accentText)
            }
            .buttonStyle(DimOnPress())
        }
        .padding(.leading, lead + ServerFolderMetrics.chevron + ServerFolderMetrics.icon + ServerFolderMetrics.gap * 2)
        .padding(.trailing, Spacing.gutter)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func value(_ entry: ServerFolderEntry, state: ServerFolderRowState) -> String {
        switch state {
        case .file: return entry.size.map { (size: Int) -> String in AttachmentText.size(size) } ?? "File"
        case .closed: return "Folder, closed"
        case .open: return "Folder, open"
        case .loading: return "Folder, loading"
        case .failed(let message): return "Folder, " + message
        }
    }
}

struct ServerFileFailureView: View {
    let message: String
    let onRetry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 30, weight: .regular))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            Text(verbatim: message)
                .font(.crew(.body))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: onRetry) {
                Text("Try Again")
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.accentText)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            }
            .buttonStyle(PressScale())
        }
        .padding(Spacing.xxl)
    }
}
