import CrewKit
import SwiftUI

struct ShareView: View {
    static let searchFrom: Int = 8

    @Bindable var model: ShareModel
    let onCancel: () -> Void
    let onSend: () -> Void
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            content
                .background(Palette.canvas.ignoresSafeArea())
                .navigationTitle("Send to…")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: onCancel)
                    }
                }
        }
        .tint(Palette.accent)
        .foregroundStyle(Palette.text)
        .alert("Not sent", isPresented: Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.problem ?? "")
        }
    }

    @ViewBuilder
    private var content: some View {
        if !model.grouped {
            ContentUnavailableView("Sharing is not set up", systemImage: "exclamationmark.triangle", description: Text("This build of Crew has no App Group, so it cannot take files from other apps."))
        } else if (model.context?.chats ?? []).isEmpty {
            ContentUnavailableView("Open Crew first", systemImage: "bubble.left.and.bubble.right", description: Text("Your chats appear here once Crew has loaded them from your server."))
        } else if (model.context?.chats.count ?? 0) >= ShareView.searchFrom {
            picker
                .searchable(text: $model.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search chats")
        } else {
            picker
        }
    }

    private var picker: some View {
        List {
            if model.query.isEmpty {
                ShareContents(model: model)
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 10, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            ForEach(model.chats) { (chat: ShareChat) in
                row(chat)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .environment(\.defaultMinListRowHeight, 0)
        .overlay {
            if model.chats.isEmpty {
                ContentUnavailableView.search(text: model.query)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            composer
        }
    }

    private func row(_ chat: ShareChat) -> some View {
        let picked: Bool = model.chat?.id == chat.id
        return Button {
            withAnimation(.snappy(duration: 0.2)) {
                model.chat = chat
            }
        } label: {
            HStack(spacing: 12) {
                AgentAvatar(agentId: chat.id, name: chat.name, size: 44)
                VStack(alignment: .leading, spacing: 1) {
                    Text(chat.name)
                        .font(.crew(.headline))
                        .foregroundStyle(Palette.text)
                        .lineLimit(1)
                    if let project = chat.project {
                        Text(project)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(picked ? Palette.accent : Palette.text3)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowSeparator(.hidden)
        .listRowBackground(rowBackground(picked))
        .accessibilityLabel(Text(chat.project.map { "\(chat.name), \($0)" } ?? chat.name))
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private func rowBackground(_ picked: Bool) -> some View {
        RoundedRectangle(cornerRadius: Radius.selection, style: .continuous)
            .fill(picked ? Palette.selected : Color.clear)
            .padding(.horizontal, 8)
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if model.reach == .closed {
                Label("Crew can’t be reached now. It will be sent when it can.", systemImage: "wifi.slash")
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.waitText)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.waitSoft, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            }
            HStack(alignment: .bottom, spacing: 4) {
                TextField("", text: $model.words, prompt: Text(prompt).foregroundStyle(Palette.text3), axis: .vertical)
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1...5)
                    .focused($typing)
                    .padding(.leading, 17)
                    .padding(.vertical, 12)
                    .accessibilityLabel("Message")
                sendButton
                    .padding(.trailing, 6)
                    .padding(.bottom, 6)
            }
            .frame(minHeight: Metrics.composerHeight)
            .glassSurface(RoundedRectangle(cornerRadius: Metrics.composerHeight / 2, style: .continuous))
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .background {
            VStack(spacing: 0) {
                LinearGradient(colors: [Palette.canvas.opacity(0), Palette.canvas], startPoint: .top, endPoint: .bottom)
                    .frame(height: 24)
                Palette.canvas
            }
            .ignoresSafeArea()
            .allowsHitTesting(false)
        }
        .animation(.easeOut(duration: 0.2), value: model.reach)
    }

    private var prompt: String {
        guard let chat = model.chat else { return "Message" }
        return "Message to \(chat.name)"
    }

    private var sendButton: some View {
        Button(action: onSend) {
            ZStack {
                if model.sending {
                    ProgressView()
                        .tint(Palette.onAccent)
                } else {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(Palette.onAccent)
                }
            }
            .frame(width: 34, height: 34)
            .background(Palette.accent, in: Circle())
        }
        .buttonStyle(PressScale(scale: 0.9))
        .opacity(model.canSend || model.sending ? 1 : 0.35)
        .disabled(!model.canSend)
        .accessibilityLabel("Send")
    }
}

struct ShareContents: View {
    let model: ShareModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if model.pieces.count == 1, let piece = model.pieces.first {
                single(piece)
            } else if !model.pieces.isEmpty {
                strip
            }
            ForEach(Array(model.texts.enumerated()), id: \.offset) { (entry: (offset: Int, element: String)) in
                quote(entry.element)
            }
            if model.pieces.isEmpty, model.texts.isEmpty {
                ProgressView()
                    .tint(Palette.text3)
                    .frame(maxWidth: .infinity, minHeight: SharePieceTile.side)
                    .opacity(model.loading ? 1 : 0)
            }
            if model.pieces.count > 1 {
                ForEach(model.pieces.filter { $0.error != nil }) { (piece: SharePiece) in
                    Text(verbatim: "\(piece.name): \(piece.error ?? "")")
                        .font(.crew(.caption))
                        .foregroundStyle(Palette.urgentText)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .cardShadow()
    }

    private func single(_ piece: SharePiece) -> some View {
        HStack(spacing: 12) {
            SharePieceTile(piece: piece)
            VStack(alignment: .leading, spacing: 2) {
                Text(piece.name)
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .lineLimit(2)
                Text(detail(piece))
                    .font(.crew(.caption))
                    .monospacedDigit()
                    .foregroundStyle(piece.error == nil ? Palette.text2 : Palette.urgentText)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private func detail(_ piece: SharePiece) -> String {
        switch piece.state {
        case .loading: return "Preparing…"
        case .ready(let item): return AttachmentText.size(item.size)
        case .failed(let error): return error
        }
    }

    private var strip: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(model.pieces) { (piece: SharePiece) in
                        SharePieceTile(piece: piece)
                            .accessibilityLabel(Text(piece.name))
                    }
                }
            }
            Text(summary)
                .font(.crew(.caption))
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
        }
    }

    private var summary: String {
        let items: [ShareItem] = model.pieces.compactMap(\.item)
        let count: String = items.count == 1 ? "1 file" : "\(items.count) files"
        return model.loading ? "Preparing…" : "\(count) · \(AttachmentText.size(items.reduce(0) { $0 + $1.size }))"
    }

    private func quote(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                .fill(Palette.accentText)
                .frame(width: 3)
            Text(text)
                .font(.crew(.subheadline))
                .foregroundStyle(Palette.text)
                .lineLimit(4)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct SharePieceTile: View {
    static let side: CGFloat = 64

    let piece: SharePiece

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        face
            .frame(width: SharePieceTile.side, height: SharePieceTile.side, alignment: isPage ? .top : .center)
            .background(Palette.accentSoft)
            .clipShape(shape)
            .overlay {
                shape.strokeBorder(piece.error == nil ? Palette.glassEdge : Palette.urgent, lineWidth: piece.error == nil ? 0.5 : 2)
            }
    }

    @ViewBuilder
    private var face: some View {
        if let picture = piece.picture {
            Image(uiImage: picture)
                .resizable()
                .scaledToFill()
                .overlay {
                    if let item = piece.item, VideoFiles.isVideo(mime: item.mime, name: item.name) {
                        Image(systemName: "play.fill")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Color.white)
                            .frame(width: 28, height: 28)
                            .background(Color.black.opacity(0.5), in: Circle())
                    }
                }
        } else if case .loading = piece.state {
            ProgressView()
                .tint(Palette.text3)
        } else {
            Image(systemName: icon)
                .font(.system(size: 22, weight: .medium))
                .foregroundStyle(Palette.accentText)
        }
    }

    private var isPage: Bool {
        guard piece.picture != nil, let item = piece.item else { return false }
        return !AttachmentPreparer.isImage(item.mime) && !VideoFiles.isVideo(mime: item.mime, name: item.name)
    }

    private var icon: String {
        guard let item = piece.item else { return "exclamationmark.triangle" }
        if AttachmentPreparer.isImage(item.mime) { return "photo" }
        if AudioFiles.isAudio(mime: item.mime, name: item.name) { return "waveform" }
        if VideoFiles.isVideo(mime: item.mime, name: item.name) { return "film" }
        if item.mime.contains("zip") || item.mime.contains("compressed") { return "doc.zipper" }
        return "doc"
    }
}
