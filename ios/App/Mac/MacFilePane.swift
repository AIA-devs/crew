#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

enum MacFilePaneWidth {
    static let key: String = "crew.mac.filePaneWidth"
}

struct MacFileSplit<Chat: View>: View {
    @ViewBuilder let chat: Chat
    @Environment(MacRouter.self) private var router
    @AppStorage(MacFilePaneWidth.key) private var stored: Double = 0
    @State private var width: CGFloat = 0

    var body: some View {
        let pane: CGFloat = CGFloat(FilePaneWidth.pane(stored: stored, detail: Double(width)))
        HStack(spacing: 0) {
            chat
            if router.filesShown {
                MacFilePane(stack: router.files)
                    .frame(width: pane)
                    .overlay(alignment: .leading) {
                        MacFileDivider(pane: pane, detail: width) { (next: CGFloat) in
                            stored = Double(next)
                        }
                    }
                    .zIndex(1)
            }
        }
        .onGeometryChange(for: CGFloat.self) { (proxy: GeometryProxy) in
            proxy.size.width
        } action: { (value: CGFloat) in
            if width != value {
                width = value
            }
        }
    }
}

struct MacFileDivider: View {
    let pane: CGFloat
    let detail: CGFloat
    let onResize: (CGFloat) -> Void
    @GestureState private var shift: CGFloat? = nil

    var body: some View {
        Rectangle()
            .fill(Palette.separator)
            .frame(width: 0.5)
            .frame(maxHeight: .infinity)
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(Rectangle())
                    .offset(x: 1.5)
                    .gesture(drag)
            }
            .overlay {
                if let shift {
                    Rectangle()
                        .fill(Palette.accent)
                        .frame(width: 2)
                        .offset(x: pane - target(shift))
                        .allowsHitTesting(false)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Resize the file pane")
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .updating($shift) { (value: DragGesture.Value, state: inout CGFloat?, _: inout Transaction) in
                state = value.translation.width
            }
            .onEnded { (value: DragGesture.Value) in
                onResize(target(value.translation.width))
            }
    }

    private func target(_ translation: CGFloat) -> CGFloat {
        CGFloat(FilePaneWidth.pane(stored: Double(pane - translation), detail: Double(detail)))
    }
}

struct MacFilePane: View {
    let stack: ServerFileStack
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router

    var body: some View {
        let sessions: [ServerFileSession] = stack.sessions
        let topId: Int? = sessions.last?.id
        VStack(spacing: 0) {
            if let top = sessions.last {
                MacFileHeader(session: top, depth: sessions.count, onBack: {
                    stack.leave(.back) {
                        stack.pop()
                    }
                }, onClose: {
                    router.closeFiles()
                })
            }
            ZStack {
                ForEach(sessions) { (session: ServerFileSession) in
                    let shown: Bool = session.id == topId
                    ServerFileBody(session: session)
                        .opacity(shown ? 1 : 0)
                        .allowsHitTesting(shown)
                        .accessibilityHidden(!shown)
                        .zIndex(shown ? 1 : 0)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
            guard let target = ServerFileLink.parse(url) else { return .systemAction }
            router.openFile(target)
            return .handled
        })
        .modifier(ServerFileAskAlert(stack: stack))
        .onChange(of: router.request) { _, request in
            guard request?.action == .save, let top = stack.top, top.dirty else { return }
            Task { await top.save(socket: model.serverURL) }
        }
    }
}

struct MacFileHeader: View {
    let session: ServerFileSession
    let depth: Int
    let onBack: () -> Void
    let onClose: () -> Void
    @Environment(CrewModel.self) private var model

    var body: some View {
        let saveShown: Bool = session.dirty || session.saving
        HStack(spacing: 10) {
            if depth > 1 {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle())
                .accessibilityLabel("Back to the previous file")
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: session.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(verbatim: session.display)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if session.editable {
                ServerFileModeSwitch(session: session)
            }
            if saveShown {
                ServerFileSaveButton(session: session) {
                    Task { await session.save(socket: model.serverURL) }
                }
            }
            HStack(spacing: 4) {
                ServerFileMenu(session: session) {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(Palette.text2)
                        .frame(width: MacChrome.icon, height: MacChrome.icon)
                        .contentShape(Rectangle())
                }
                .menuIndicator(.hidden)
                .hoverEffect(.highlight)
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(Palette.text2)
                }
                .buttonStyle(MacIconButtonStyle())
                .accessibilityLabel(session.isFolder ? "Close the folder" : "Close the file")
            }
        }
        .padding(.leading, depth > 1 ? 10 : 18)
        .padding(.trailing, 14)
        .frame(height: MacChrome.headerHeight)
        .frame(maxWidth: .infinity)
        .barBackground()
        .hairline(.bottom)
    }
}
#endif
