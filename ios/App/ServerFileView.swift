import SwiftUI
import UIKit
import AVFoundation
import PDFKit
import UniformTypeIdentifiers
import CrewKit

private struct ServerFileBaseKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

extension EnvironmentValues {
    var serverFileBase: String? {
        get { self[ServerFileBaseKey.self] }
        set { self[ServerFileBaseKey.self] = newValue }
    }
}

struct ServerFileSheetItem: Identifiable {
    let id: UUID = UUID()
    let target: ServerFileTarget
}

struct ServerFileLinks: ViewModifier {
    var modal: Bool = false
    @Environment(CrewModel.self) private var model
    @State private var opened: ServerFileSheetItem? = nil
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
            .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
                guard let target = ServerFileLink.parse(url) else { return .systemAction }
                if !modal, let router {
                    router.openFile(target)
                } else {
                    opened = ServerFileSheetItem(target: target)
                }
                return .handled
            })
            .sheet(item: $opened) { (item: ServerFileSheetItem) in
                ServerFileView(target: item.target)
                    .environment(model)
            }
        #else
        content
            .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
                guard let target = ServerFileLink.parse(url) else { return .systemAction }
                opened = ServerFileSheetItem(target: target)
                return .handled
            })
            .fullScreenCover(item: $opened) { (item: ServerFileSheetItem) in
                ServerFileView(target: item.target)
                    .environment(model)
            }
        #endif
    }
}

extension View {
    func serverFileLinks(modal: Bool = false) -> some View {
        modifier(ServerFileLinks(modal: modal))
    }
}

struct ServerFileView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var stack: ServerFileStack
    @State private var path: [Int] = []

    init(target: ServerFileTarget) {
        _stack = State(initialValue: ServerFileStack(root: target))
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let root = stack.sessions.first {
                    page(root, pushed: false)
                }
            }
            .navigationDestination(for: Int.self) { (id: Int) in
                if let session = stack.session(id) {
                    page(session, pushed: true)
                }
            }
        }
        .environment(\.openURL, OpenURLAction { (url: URL) -> OpenURLAction.Result in
            guard let next = ServerFileLink.parse(url) else { return .systemAction }
            path.append(stack.push(next).id)
            return .handled
        })
        .onChange(of: path) { _, ids in
            stack.keepPushed(ids)
        }
        .onChange(of: stack.sessions.map { (session: ServerFileSession) -> Int in session.id }) { _, ids in
            let pushed: [Int] = Array(ids.dropFirst())
            if path != pushed {
                path = pushed
            }
        }
        .interactiveDismissDisabled(stack.dirty)
        .modifier(ServerFileAskAlert(stack: stack))
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .modifier(SheetTheme(size: .document))
    }

    private func page(_ session: ServerFileSession, pushed: Bool) -> some View {
        ServerFilePage(session: session, pushed: pushed, onBack: {
            stack.leave(.back) {
                if !path.isEmpty {
                    path.removeLast()
                }
            }
        }, onDone: {
            stack.leave(.close) {
                dismiss()
            }
        })
    }
}

struct ServerFileAskAlert: ViewModifier {
    let stack: ServerFileStack
    @Environment(CrewModel.self) private var model

    func body(content: Content) -> some View {
        let shown: Binding<Bool> = Binding(get: {
            stack.ask != nil
        }, set: { (value: Bool) in
            if !value {
                stack.ask = nil
            }
        })
        content
            .alert(stack.ask?.title ?? "", isPresented: shown, presenting: stack.ask) { (ask: ServerFileAsk) in
                Button("Save") {
                    Task { await stack.answer(ask, save: true, socket: model.serverURL) }
                }
                Button("Discard", role: .destructive) {
                    Task { await stack.answer(ask, save: false, socket: model.serverURL) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { (_: ServerFileAsk) in
                Text("Your changes are lost if you don’t save them.")
            }
    }
}

struct MarkdownDocument: Sendable {
    static let gap: Double = 12
    static let partLength: Int = 1500

    let id: String = UUID().uuidString
    let parts: [MarkdownFlowPart]

    init(_ text: String) {
        parts = MarkdownFlow.parts(MarkdownParser.blocks(text), gap: MarkdownDocument.gap, limit: MarkdownDocument.partLength)
    }
}

struct TextDocument: Sendable {
    let id: String = UUID().uuidString
    let lines: [ServerTextLine]
    let columns: Int

    init(_ text: String) {
        lines = ServerFileText.lines(text)
        columns = lines.reduce(0) { (widest: Int, line: ServerTextLine) -> Int in
            max(widest, ServerFileText.columns(line.shown))
        }
    }
}

enum ServerFileContent: Sendable {
    case other
    case markdown(MarkdownDocument)
    case text(TextDocument)

    static func make(_ file: ServerFile) -> ServerFileContent {
        switch file.kind {
        case .markdown:
            return .markdown(MarkdownDocument(file.text ?? ""))
        case .text:
            return .text(TextDocument(file.text ?? ""))
        default:
            return .other
        }
    }
}

enum ServerFilePhase {
    case loading
    case loaded(ServerFile, ServerFileContent)
    case folder
    case refused(ServerFileRefusal)
    case failed(String)
}

struct ServerFilePage: View {
    let session: ServerFileSession
    let pushed: Bool
    let onBack: () -> Void
    let onDone: () -> Void

    var body: some View {
        ServerFileBody(session: session)
            .navigationTitle(session.name)
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(pushed && session.dirty)
            .toolbar {
                toolbarContent
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if session.editable {
                    ServerFileEditBar(session: session)
                }
            }
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        if pushed && session.dirty {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    onBack()
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 17, weight: .semibold))
                }
                .accessibilityLabel("Back")
            }
        }
        ToolbarItem(placement: .principal) {
            VStack(spacing: 1) {
                Text(verbatim: session.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(verbatim: session.display)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .accessibilityElement(children: .combine)
        }
        ToolbarItem(placement: .topBarTrailing) {
            ServerFileMenu(session: session) {
                Image(systemName: "ellipsis.circle")
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            Button("Done") {
                onDone()
            }
        }
    }
}

struct ServerFileBody: View {
    let session: ServerFileSession
    @Environment(CrewModel.self) private var model

    var body: some View {
        let shareURL: Binding<URL?> = Binding(get: { session.shareURL }, set: { (value: URL?) in session.shareURL = value })
        let downloadFailed: Binding<Bool> = Binding(get: { session.downloadFailed }, set: { (value: Bool) in session.downloadFailed = value })
        let conflictShown: Binding<Bool> = Binding(get: { session.conflict != nil }, set: { (value: Bool) in
            if !value { session.conflict = nil }
        })
        let failureShown: Binding<Bool> = Binding(get: { session.failure != nil }, set: { (value: Bool) in
            if !value { session.failure = nil }
        })
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if session.downloading {
                    downloadBar
                }
            }
            .background(SharePresenter(url: shareURL))
            .alert("Download failed", isPresented: downloadFailed) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Crew couldn’t download the file. Try again.")
            }
            .alert("Couldn’t save “\(session.name)”", isPresented: conflictShown, presenting: session.conflict) { (conflict: ServerFileConflict) in
                Button("Reload", role: .destructive) {
                    session.reload()
                }
                if let version = conflict.version {
                    Button("Save Anyway") {
                        Task { await session.save(socket: model.serverURL, version: version) }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { (conflict: ServerFileConflict) in
                Text(verbatim: conflict.message)
            }
            .alert("Couldn’t save “\(session.name)”", isPresented: failureShown, presenting: session.failure) { (_: ServerFileFailure) in
                Button("OK", role: .cancel) {}
            } message: { (failure: ServerFileFailure) in
                Text(verbatim: failure.message)
            }
            .task(id: session.attempt) {
                await session.load(socket: model.serverURL)
            }
            .onDisappear {
                session.cancelDownload()
            }
    }

    @ViewBuilder
    private var content: some View {
        switch session.phase {
        case .loading:
            ProgressView()
                .tint(Palette.text3)
        case .failed(let message):
            ServerFileFailureView(message: message) {
                session.retry()
            }
        case .refused(let refusal):
            ServerFileRefusalView(refusal: refusal, path: session.display)
        case .loaded(let file, let prepared):
            loaded(file, prepared)
        case .folder:
            ServerFolderBody(session: session)
        }
    }

    @ViewBuilder
    private func loaded(_ file: ServerFile, _ prepared: ServerFileContent) -> some View {
        switch prepared {
        case .markdown(let document):
            if file.editable && session.mode == .edit {
                ServerMarkdownEditor(session: session)
            } else {
                VStack(spacing: 0) {
                    if file.truncated {
                        ServerFileNote(text: ServerFileText.truncatedNote(size: file.size))
                    }
                    ServerMarkdownBody(document: document, base: file.folder)
                }
            }
        case .text(let document):
            VStack(spacing: 0) {
                if file.truncated {
                    ServerFileNote(text: ServerFileText.truncatedNote(size: file.size))
                }
                ServerTextBody(document: document, line: session.target.line)
            }
        case .other:
            switch file.kind {
            case .image:
                ServerImageBody(url: rawURL(file), name: file.name)
            case .audio:
                ServerAudioBody(file: file, url: rawURL(file), downloading: session.downloading) {
                    session.startDownload(socket: model.serverURL)
                }
            case .video:
                ServerVideoBody(file: file, url: rawURL(file), downloading: session.downloading) {
                    session.startDownload(socket: model.serverURL)
                }
            default:
                if file.isPDF {
                    ServerPDFBody(session: session, file: file)
                } else {
                    ServerFileCard(file: file, downloading: session.downloading) {
                        session.startDownload(socket: model.serverURL)
                    }
                }
            }
        }
    }

    private var downloadLabel: String {
        guard session.progress > 0 else { return "Downloading…" }
        return "Downloading… \(Int((min(session.progress, 1) * 100).rounded()))%"
    }

    private var downloadBar: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: downloadLabel)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
                    .monospacedDigit()
                ProgressView(value: min(max(session.progress, 0), 1))
                    .tint(Palette.accent)
            }
            Button {
                session.cancelDownload()
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(Palette.text3)
                    .frame(width: Metrics.glassButton, height: Metrics.glassButton)
                    .contentShape(Rectangle())
            }
            .buttonStyle(DimOnPress())
            .accessibilityLabel("Cancel Download")
        }
        .padding(.leading, Spacing.gutter)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .background(Palette.surface)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 0.5)
        }
    }

    private func rawURL(_ file: ServerFile) -> URL? {
        guard let socket = model.serverURL else { return nil }
        return ServerFileEndpoint.raw(socket: socket, path: file.path)
    }
}

struct ServerFileMenu<Face: View>: View {
    let session: ServerFileSession
    @ViewBuilder let face: Face
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL

    var body: some View {
        Menu {
            if let copied = session.copyPath {
                Button {
                    UIPasteboard.general.string = copied
                } label: {
                    Label("Copy Path", systemImage: "doc.on.doc")
                }
            }
            if session.isFolder {
                Button {
                    Task { await session.refresh(socket: model.serverURL) }
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
            } else {
                Button {
                    if let file = session.file, let url = ServerFileLink.url(path: file.folder, line: nil) {
                        openURL(url)
                    }
                } label: {
                    Label("Show in Folder", systemImage: "folder")
                }
                .disabled(session.file == nil)
                Button {
                    session.startDownload(socket: model.serverURL)
                } label: {
                    Label("Download", systemImage: "arrow.down.circle")
                }
                .disabled(session.file == nil || session.downloading)
            }
        } label: {
            face
        }
        .accessibilityLabel("More")
    }
}

struct ServerFileEditBar: View {
    let session: ServerFileSession
    @Environment(CrewModel.self) private var model

    var body: some View {
        let saveShown: Bool = session.dirty || session.saving
        HStack(spacing: 12) {
            ServerFileModeSwitch(session: session)
            Spacer(minLength: 0)
            if saveShown {
                ServerFileSaveButton(session: session) {
                    Task { await session.save(socket: model.serverURL) }
                }
                .transition(.opacity)
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 8)
        .background(Palette.canvas)
        .hairline(.bottom)
        .animation(.easeOut(duration: 0.15), value: saveShown)
    }
}

struct ServerFileModeSwitch: View {
    static let thumb: Color = Color.crew(light: 0xFFFFFF, dark: 0x46464E)

    let session: ServerFileSession

    var body: some View {
        HStack(spacing: 2) {
            segment(Text("Preview"), label: "Preview Markdown", mode: .preview)
            segment(Text("Edit"), label: "Edit Markdown", mode: .edit)
        }
        .padding(2)
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .fixedSize()
    }

    private func segment(_ title: Text, label: String, mode: ServerFileMode) -> some View {
        let on: Bool = session.mode == mode
        return Button {
            session.show(mode)
        } label: {
            title
                .font(.crew(.subheadline).weight(.medium))
                .foregroundStyle(on ? Palette.text : Palette.text2)
                .padding(.horizontal, 12)
                .frame(height: 28)
                .background {
                    if on {
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(ServerFileModeSwitch.thumb)
                            .shadow(color: Color.black.opacity(0.08), radius: 1.5, x: 0, y: 1)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(Text(verbatim: label))
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct ServerFileSaveButton: View {
    let session: ServerFileSession
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Text("Save")
                    .opacity(session.saving ? 0 : 1)
                if session.saving {
                    ProgressView()
                        .controlSize(.small)
                        .tint(Palette.onAccent)
                }
            }
            .font(.crew(.subheadline).weight(.semibold))
            .foregroundStyle(Palette.onAccent)
            .padding(.horizontal, 14)
            .frame(height: 30)
            .background(Palette.accent, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(PressScale(scale: 0.95))
        .disabled(session.saving)
        .accessibilityLabel("Save the file")
    }
}

struct ServerMarkdownEditor: UIViewRepresentable {
    let session: ServerFileSession

    static var font: UIFont {
        UIFontMetrics(forTextStyle: .footnote).scaledFont(for: UIFont.monospacedSystemFont(ofSize: 13, weight: .regular))
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        let session: ServerFileSession
        var revision: Int = -1

        init(session: ServerFileSession) {
            self.session = session
        }

        func textViewDidChange(_ textView: UITextView) {
            session.edit(textView.text ?? "")
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(session: session)
    }

    func makeUIView(context: Context) -> UITextView {
        let view: UITextView = UITextView()
        view.delegate = context.coordinator
        view.font = ServerMarkdownEditor.font
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = UIColor(Palette.canvas)
        view.textColor = UIColor(Palette.text)
        view.tintColor = UIColor(Palette.accent)
        view.autocorrectionType = .no
        view.autocapitalizationType = .none
        view.spellCheckingType = .no
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.smartInsertDeleteType = .no
        view.dataDetectorTypes = []
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(top: 14, left: Spacing.gutter, bottom: Spacing.xxl, right: Spacing.gutter)
        view.accessibilityLabel = "Markdown text"
        view.text = session.draft
        context.coordinator.revision = session.revision
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let revision: Int = session.revision
        guard revision != context.coordinator.revision else { return }
        context.coordinator.revision = revision
        view.text = session.draft
    }
}

struct ServerPDFBody: View {
    let session: ServerFileSession
    let file: ServerFile
    @Environment(CrewModel.self) private var model

    var body: some View {
        Group {
            switch session.pdf {
            case .idle:
                ProgressView()
                    .tint(Palette.text3)
            case .loading(let fraction):
                loading(fraction)
            case .loaded(let document):
                ServerPDFView(document: document)
                    .accessibilityLabel(Text(verbatim: file.name))
            case .failed:
                ServerFileCard(file: file, downloading: session.downloading) {
                    session.startDownload(socket: model.serverURL)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            session.loadPDF(socket: model.serverURL)
        }
    }

    @ViewBuilder
    private func loading(_ fraction: Double) -> some View {
        if fraction > 0 {
            VStack(spacing: 10) {
                ProgressView(value: min(max(fraction, 0), 1))
                    .tint(Palette.accent)
                    .frame(width: 180)
                Text(verbatim: "\(Int((min(fraction, 1) * 100).rounded()))%")
                    .font(.crew(.footnote))
                    .monospacedDigit()
                    .foregroundStyle(Palette.text2)
            }
        } else {
            ProgressView()
                .tint(Palette.text3)
        }
    }
}

struct ServerPDFView: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        #if targetEnvironment(macCatalyst)
        let view: PDFView = UserDefaults.standard.bool(forKey: "crewNativePDF") ? PDFView() : MacPDFView(frame: .zero)
        #else
        let view: PDFView = PDFView()
        #endif
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = UIColor(Palette.canvas)
        view.document = document
        #if targetEnvironment(macCatalyst)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak view] in
            MouseTrace.watch(view?.window)
        }
        #endif
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document {
            view.document = document
        }
    }
}

struct ServerFileNote: View {
    let text: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "scissors")
                .font(.system(size: 12, weight: .semibold))
                .accessibilityHidden(true)
            Text(verbatim: text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.crew(.footnote))
        .foregroundStyle(Palette.wait)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 8)
        .background(Palette.waitSoft)
    }
}

struct ServerMarkdownBody: View {
    let document: MarkdownDocument
    let base: String
    @State private var controller: DocumentController = DocumentController()
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let source: DocumentSource = ServerMarkdownBody.source(document, base: base, typeSize: typeSize)
        let fonts: BubbleFonts = BubbleFonts.current()
        ScrollView {
            if document.parts.isEmpty {
                Text("This file is empty.")
                    .font(.crew(.body))
                    .foregroundStyle(Palette.text3)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Spacing.xxl)
            } else {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(0..<document.parts.count, id: \.self) { (index: Int) in
                        part(index, source: source, fonts: fonts)
                            .padding(.top, CGFloat(document.parts[index].spaceBefore))
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.horizontal, Spacing.gutter)
                .padding(.top, 14)
                .padding(.bottom, Spacing.xxl)
                .documentSelection(controller, source)
            }
        }
    }

    @ViewBuilder
    private func part(_ index: Int, source: DocumentSource, fonts: BubbleFonts) -> some View {
        switch document.parts[index] {
        case .text:
            DocumentPart(controller: controller, source: source, index: index)
        case .code(_, let outer, _):
            CodeBox {
                DocumentPart(controller: controller, source: source, index: index)
            }
            .padding(.leading, BubbleText.indentation(outer, fonts: fonts))
        case .table(_, _, let outer, _):
            ScrollView(.horizontal, showsIndicators: false) {
                DocumentPart(controller: controller, source: source, index: index)
                    .fixedSize()
                    .padding(.vertical, 2)
            }
            .padding(.leading, BubbleText.indentation(outer, fonts: fonts))
        case .rule(let outer, _):
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 1)
                .padding(.vertical, 2)
                .padding(.leading, BubbleText.indentation(outer, fonts: fonts))
        }
    }

    private static func source(_ document: MarkdownDocument, base: String, typeSize: DynamicTypeSize) -> DocumentSource {
        let parts: [MarkdownFlowPart] = document.parts
        return DocumentSource(id: "\(document.id) \(typeSize)", count: parts.count, text: { (index: Int) -> DocumentText in
            switch parts[index] {
            case .text(let lines):
                let flow: (text: NSAttributedString, paragraphs: [NSRange]) = BubbleText.flow(lines, base: base, fonts: BubbleFonts.current())
                return DocumentText(text: flow.text.string, paragraphs: flow.paragraphs)
            case .code(let code, _, _):
                return DocumentText(text: code)
            case .table(let head, let rows, _, _):
                return ServerMarkdownBody.text(ServerMarkdownBody.cells(head: head, rows: rows, base: base))
            case .rule:
                return DocumentText(text: "")
            }
        }, content: { (index: Int) -> DocumentContent in
            switch parts[index] {
            case .text(let lines):
                return .flow(BubbleText.run(lines, base: base, fonts: BubbleFonts.current()))
            case .code(let code, _, _):
                return .code(BubbleText.code(code, fonts: BubbleFonts.current()))
            case .table(let head, let rows, _, _):
                return .table(ServerMarkdownBody.cells(head: head, rows: rows, base: base))
            case .rule:
                return .empty
            }
        })
    }

    private static func cells(head: [String], rows: [[String]], base: String) -> [[NSAttributedString]] {
        let font: UIFont = UIFont.preferredFont(forTextStyle: .footnote)
        return ([head] + rows).enumerated().map { (row: (offset: Int, element: [String])) -> [NSAttributedString] in
            head.indices.map { (column: Int) -> NSAttributedString in
                let text: String = column < row.element.count ? row.element[column] : ""
                return BubbleText.inline(MarkdownParser.inline(text, base: base), base: font, weight: row.offset == 0 ? .semibold : .regular, color: PaletteUI.text)
            }
        }
    }

    private static func text(_ cells: [[NSAttributedString]]) -> DocumentText {
        var start: Int = 0
        var ranges: [NSRange] = []
        for cell in cells.joined() {
            ranges.append(NSRange(location: start, length: cell.length))
            start += cell.length + 1
        }
        let text: String = cells.map { (row: [NSAttributedString]) -> String in
            row.map { (cell: NSAttributedString) -> String in cell.string }.joined(separator: "\t")
        }.joined(separator: "\n")
        return DocumentText(text: text, paragraphs: ranges)
    }
}

struct ServerTextBody: View {
    let document: TextDocument
    let line: Int?
    @State private var controller: DocumentController = DocumentController()
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let look: DocumentLines = DocumentLines(count: document.lines.count, marked: line)
        let chunks: [Range<Int>] = DocumentChunks.make(count: document.lines.count, around: line)
        let source: DocumentSource = ServerTextBody.source(document, chunks: chunks, look: look, typeSize: typeSize)
        let textWidth: CGFloat = look.width(columns: document.columns)
        GeometryReader { (geometry: GeometryProxy) in
            let rowWidth: CGFloat = max(geometry.size.width, textWidth)
            ScrollViewReader { (proxy: ScrollViewProxy) in
                ScrollView([.vertical, .horizontal]) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(0..<chunks.count, id: \.self) { (index: Int) in
                            DocumentPart(controller: controller, source: source, index: index)
                                .frame(width: rowWidth)
                                .id(index)
                        }
                    }
                    .padding(.vertical, 10)
                    .documentSelection(controller, source)
                }
                .task {
                    guard let line, let chunk = chunks.firstIndex(where: { (chunk: Range<Int>) -> Bool in chunk.contains(line - 1) }) else { return }
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    proxy.scrollTo(chunk, anchor: UnitPoint(x: 0, y: 0.5))
                    for _ in 0..<2 {
                        try? await Task.sleep(nanoseconds: 100_000_000)
                        controller.center(part: chunk, y: (CGFloat(line - 1 - chunks[chunk].lowerBound) + 0.5) * look.rowHeight)
                    }
                }
            }
        }
    }

    private static func source(_ document: TextDocument, chunks: [Range<Int>], look: DocumentLines, typeSize: DynamicTypeSize) -> DocumentSource {
        let lines: [ServerTextLine] = document.lines
        return DocumentSource(id: "\(document.id) \(typeSize)", count: chunks.count, text: { (index: Int) -> DocumentText in
            var length: Int = 0
            var originals: [DocumentText.Original] = []
            let shown: [String] = lines[chunks[index]].map { (line: ServerTextLine) -> String in
                let text: String = line.shown
                length += text.utf16.count
                if let rest = line.rest {
                    let mark: Int = ServerTextLine.cutMark.utf16.count
                    originals.append(DocumentText.Original(range: NSRange(location: length - mark, length: mark), text: rest))
                }
                length += 1
                return text
            }
            return DocumentText(text: shown.joined(separator: "\n"), originals: originals)
        }, content: { (index: Int) -> DocumentContent in
            let chunk: Range<Int> = chunks[index]
            let text: String = lines[chunk].map { (line: ServerTextLine) -> String in line.shown }.joined(separator: "\n")
            return .lines(NSAttributedString(string: text, attributes: look.attributes(PaletteUI.text)), first: chunk.lowerBound, count: chunk.count, look: look)
        })
    }
}

struct ServerImageBody: View {
    let url: URL?
    let name: String
    @State private var image: UIImage? = nil
    @State private var failed: Bool = false

    var body: some View {
        ZStack {
            if let image {
                ZoomableImage(image: image)
                    .accessibilityLabel(Text(verbatim: name))
            } else if failed {
                VStack(spacing: 8) {
                    Image(systemName: "photo")
                        .font(.system(size: 28, weight: .regular))
                        .accessibilityHidden(true)
                    Text("Couldn’t load the image")
                        .font(.crew(.footnote))
                }
                .foregroundStyle(Palette.text3)
            } else {
                ProgressView()
                    .tint(Palette.text3)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: url) {
            await load()
        }
    }

    private func load() async {
        guard let url else {
            failed = true
            return
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch {
            if !Task.isCancelled {
                failed = true
            }
            return
        }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            failed = true
            return
        }
        let data: Data = result.0
        let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
            RemoteImageCache.picture(data, maxPixel: 2400, budget: AnimatedPicture.viewerBudget)?.image
        }.value
        image = decoded
        failed = decoded == nil
    }
}

@MainActor
@Observable
final class ServerAudioPlayer {
    private(set) var playing: Bool = false
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    private(set) var failed: Bool = false
    var scrubbing: Bool = false

    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var endObserver: NSObjectProtocol?
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?
    @ObservationIgnored private var holdsSession: Bool = false

    func load(_ url: URL) {
        guard player == nil else { return }
        playing = false
        position = 0
        duration = 0
        failed = false
        let item = AVPlayerItem(url: url)
        let player = AVPlayer(playerItem: item)
        self.player = player
        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] (observed: AVPlayerItem, _: NSKeyValueObservedChange<AVPlayerItem.Status>) in
            let failed: Bool = observed.status == .failed
            let seconds: Double = observed.duration.seconds
            Task { @MainActor in
                self?.statusChanged(failed: failed, duration: seconds)
            }
        }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] (time: CMTime) in
            let seconds: Double = time.seconds
            MainActor.assumeIsolated {
                self?.tick(seconds)
            }
        }
        endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.ended()
            }
        }
    }

    func toggle() {
        if playing {
            pause()
        } else {
            play()
        }
    }

    func play() {
        guard let player, !failed else { return }
        takeSession()
        player.play()
        playing = true
    }

    func pause() {
        player?.pause()
        playing = false
        releaseSession()
    }

    func seek(to seconds: Double) {
        position = seconds
        player?.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func stop() {
        pause()
        if let timeObserver {
            player?.removeTimeObserver(timeObserver)
        }
        timeObserver = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        statusObservation = nil
        player = nil
    }

    private func statusChanged(failed: Bool, duration seconds: Double) {
        if failed {
            self.failed = true
            pause()
            return
        }
        if seconds.isFinite, seconds > 0 {
            duration = seconds
        }
    }

    private func tick(_ seconds: Double) {
        if let total = player?.currentItem?.duration.seconds, total.isFinite, total > 0 {
            duration = total
        }
        if !scrubbing, seconds.isFinite {
            position = max(0, seconds)
        }
    }

    private func ended() {
        playing = false
        position = 0
        player?.seek(to: .zero)
        releaseSession()
    }

    private func takeSession() {
        guard !holdsSession, AudioSession.use == nil else { return }
        holdsSession = (try? AudioSession.activate(.playback)) != nil
    }

    private func releaseSession() {
        guard holdsSession else { return }
        holdsSession = false
        AudioSession.deactivate(.playback)
    }
}

struct ServerAudioBody: View {
    let file: ServerFile
    let url: URL?
    let downloading: Bool
    let onDownload: () -> Void
    @Environment(CrewModel.self) private var model
    @State private var player: ServerAudioPlayer = ServerAudioPlayer()
    @State private var scrub: Double = 0

    private var shownPosition: Double {
        player.scrubbing ? scrub : player.position
    }

    private var scrubBinding: Binding<Double> {
        Binding(get: {
            player.scrubbing ? scrub : player.position
        }, set: { (value: Double) in
            scrub = value
            if !player.scrubbing {
                player.seek(to: value)
            }
        })
    }

    var body: some View {
        VStack(spacing: 18) {
            Spacer(minLength: 0)
            ZStack {
                Circle()
                    .fill(Palette.accentSoft)
                Image(systemName: "waveform")
                    .font(.system(size: 40, weight: .medium))
                    .foregroundStyle(Palette.accent)
            }
            .frame(width: 112, height: 112)
            .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(verbatim: file.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: AttachmentText.size(file.size))
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
            }
            if player.failed || url == nil {
                Text("This audio can’t be played here. Download it to open it in another app.")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                ServerDownloadButton(downloading: downloading, action: onDownload)
                    .padding(.top, 8)
            } else {
                controls
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 28)
        .onAppear {
            if let url {
                player.load(url)
            }
        }
        .onDisappear {
            player.stop()
        }
        .onChange(of: model.calls.session != nil) { (_: Bool, calling: Bool) in
            if calling {
                player.pause()
            }
        }
    }

    private var controls: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Slider(value: scrubBinding, in: 0...max(player.duration, 1), onEditingChanged: { (editing: Bool) in
                    if editing {
                        scrub = player.position
                        player.scrubbing = true
                    } else {
                        player.seek(to: scrub)
                        player.scrubbing = false
                    }
                })
                .tint(Palette.accent)
                .disabled(player.duration <= 0)
                .accessibilityLabel("Position")
                .accessibilityValue(Text(verbatim: ServerFileText.clock(shownPosition)))
                HStack {
                    Text(verbatim: ServerFileText.clock(shownPosition))
                    Spacer(minLength: 0)
                    Text(verbatim: player.duration > 0 ? ServerFileText.clock(player.duration) : "–:––")
                }
                .font(.crew(.caption))
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
            }
            Button {
                player.toggle()
            } label: {
                Image(systemName: player.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(Palette.onAccent)
                    .frame(width: Metrics.callButton, height: Metrics.callButton)
                    .background(Palette.accent, in: Circle())
            }
            .buttonStyle(PressScale())
            .accessibilityLabel(player.playing ? Text("Pause") : Text("Play"))
        }
    }
}

struct ServerFileCard: View {
    let file: ServerFile
    let downloading: Bool
    let onDownload: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Spacer(minLength: 0)
            ZStack {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .fill(Palette.accentSoft)
                Image(systemName: FileAttachmentRow.icon(mime: ServerFileCard.mime(file)))
                    .font(.system(size: 38, weight: .medium))
                    .foregroundStyle(Palette.accent)
            }
            .frame(width: 96, height: 96)
            .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(verbatim: file.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: "\(AttachmentText.size(file.size)) · \(ServerFileCard.typeName(file))")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ServerDownloadButton(downloading: downloading, action: onDownload)
                .padding(.top, 8)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 28)
    }

    static func mime(_ file: ServerFile) -> String {
        let ext: String = (file.name as NSString).pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext), let mime = type.preferredMIMEType {
            return mime
        }
        return file.mime
    }

    static func typeName(_ file: ServerFile) -> String {
        let ext: String = (file.name as NSString).pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext), let description = type.localizedDescription {
            return description
        }
        return file.mime
    }
}

struct ServerDownloadButton: View {
    let downloading: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if downloading {
                    ProgressView()
                        .tint(Palette.onAccent)
                } else {
                    Image(systemName: "arrow.down.circle.fill")
                }
                Text("Download")
            }
            .font(.crew(.headline))
            .foregroundStyle(Palette.onAccent)
            .frame(maxWidth: .infinity)
            .frame(height: Metrics.sheetButtonHeight)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
        }
        .buttonStyle(PressScale(scale: 0.98))
        .disabled(downloading)
    }
}

struct ServerFileRefusalView: View {
    let refusal: ServerFileRefusal
    let path: String

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            Text(verbatim: refusal.error)
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: path)
                .font(.crew(.mono))
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .padding(Spacing.xxl)
    }

    private var icon: String {
        switch refusal.reason {
        case .missing: return "questionmark.folder"
        case .folder: return "folder"
        case .denied, .outside, .off: return "lock"
        default: return "exclamationmark.triangle"
        }
    }
}

final class DownloadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let report: @Sendable (Double) -> Void
    private let lock: NSLock = NSLock()
    private var observation: NSKeyValueObservation?
    private var reported: Int = -1

    init(report: @escaping @Sendable (Double) -> Void) {
        self.report = report
    }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        observation = task.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] (progress: Progress, _: NSKeyValueObservedChange<Double>) in
            self?.changed(progress.fractionCompleted)
        }
    }

    private func changed(_ fraction: Double) {
        let percent: Int = Int((fraction * 100).rounded(.down))
        let fresh: Bool = lock.withLock {
            guard percent != reported else { return false }
            reported = percent
            return true
        }
        if fresh {
            report(fraction)
        }
    }
}

enum ServerFileDownload {
    static func fetch(_ remote: URL, name: String, progress: @escaping @MainActor (Double) -> Void) async -> URL? {
        var request = URLRequest(url: remote)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let delegate = DownloadProgress { (value: Double) in
            Task { @MainActor in
                progress(value)
            }
        }
        guard let result = try? await URLSession.shared.download(for: request, delegate: delegate) else { return nil }
        if let http = result.1 as? HTTPURLResponse, http.statusCode != 200 {
            try? FileManager.default.removeItem(at: result.0)
            return nil
        }
        return DownloadedFiles.keep(result.0, folder: "server-" + UUID().uuidString, name: name)
    }
}

struct SharePresenter: UIViewControllerRepresentable {
    @Binding var url: URL?

    final class Coordinator {
        var presenting: Bool = false
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIViewController(context: Context) -> UIViewController {
        UIViewController()
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        guard let url, !context.coordinator.presenting else { return }
        let coordinator: Coordinator = context.coordinator
        let binding: Binding<URL?> = $url
        coordinator.presenting = true
        DispatchQueue.main.async {
            var top: UIViewController? = controller.view.window?.rootViewController
            while let next = top?.presentedViewController, !next.isBeingDismissed {
                top = next
            }
            guard let top else {
                coordinator.presenting = false
                binding.wrappedValue = nil
                return
            }
            let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            activity.completionWithItemsHandler = { (_: UIActivity.ActivityType?, _: Bool, _: [Any]?, _: Error?) in
                coordinator.presenting = false
                binding.wrappedValue = nil
            }
            activity.popoverPresentationController?.sourceView = top.view
            top.present(activity, animated: true)
        }
    }
}
