#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import CrewKit

struct MacComposerField: UIViewRepresentable {
    static let maxLines: CGFloat = 6

    @Binding var text: String
    let focusToken: Int?
    var active: Bool = true
    var replying: Bool = false
    let onReturn: () -> Void
    let onEscape: () -> Bool
    let onPasteAttachments: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text, focusToken: focusToken, active: active)
    }

    func makeUIView(context: Context) -> MacComposerTextView {
        let view: MacComposerTextView = MacComposerTextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isScrollEnabled = false
        view.showsHorizontalScrollIndicator = false
        view.accessibilityLabel = "Message"
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.text = text
        view.autofocus = active
        apply(to: view)
        return view
    }

    func updateUIView(_ view: MacComposerTextView, context: Context) {
        context.coordinator.text = $text
        apply(to: view)
        if view.text != text && view.markedTextRange == nil {
            view.text = text
        }
        if focusToken != context.coordinator.focusToken {
            context.coordinator.focusToken = focusToken
            if focusToken != nil {
                view.focusSoon()
            }
        }
        if active != context.coordinator.active {
            context.coordinator.active = active
            view.autofocus = active
            view.settleFocusSoon()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: MacComposerTextView, context: Context) -> CGSize? {
        let width: CGFloat = proposal.width.flatMap { (value: CGFloat) -> CGFloat? in
            value.isFinite && value > 0 ? value : nil
        } ?? 240
        let font: UIFont = uiView.font ?? UIFont.preferredFont(forTextStyle: .body)
        let line: CGFloat = ceil(font.lineHeight)
        let limit: CGFloat = ceil(font.lineHeight * MacComposerField.maxLines)
        let measured: CGFloat = MacComposerField.contentHeight(uiView.text ?? "", font: font, width: width)
        return CGSize(width: width, height: min(max(measured, line), limit))
    }

    static func contentHeight(_ text: String, font: UIFont, width: CGFloat) -> CGFloat {
        let sample: String = text.isEmpty || text.hasSuffix("\n") ? text + "W" : text
        let bounds: CGRect = (sample as NSString).boundingRect(
            with: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: font],
            context: nil
        )
        return ceil(bounds.height)
    }

    private func apply(to view: MacComposerTextView) {
        view.textColor = UIColor(Palette.text)
        view.tintColor = UIColor(Palette.accent)
        view.onReturn = onReturn
        view.onEscape = onEscape
        view.replying = replying
        view.onPasteAttachments = onPasteAttachments
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var text: Binding<String>
        var focusToken: Int?
        var active: Bool

        init(text: Binding<String>, focusToken: Int?, active: Bool) {
            self.text = text
            self.focusToken = focusToken
            self.active = active
        }

        func textViewDidChange(_ textView: UITextView) {
            let value: String = textView.text ?? ""
            if text.wrappedValue != value {
                text.wrappedValue = value
            }
            textView.invalidateIntrinsicContentSize()
        }
    }
}

final class MacComposerTextView: UITextView {
    var onReturn: (() -> Void)?
    var onEscape: (() -> Bool)?
    var replying: Bool = false
    var onPasteAttachments: (() -> Void)?
    var autofocus: Bool = true
    private var consumed: Set<UIKeyboardHIDUsage> = []
    private var focusedOnce: Bool = false

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0 else { return }
        let font: UIFont = self.font ?? UIFont.preferredFont(forTextStyle: .body)
        let limit: CGFloat = ceil(font.lineHeight * MacComposerField.maxLines)
        let scrolls: Bool = MacComposerField.contentHeight(text ?? "", font: font, width: bounds.width) > limit
        if isScrollEnabled != scrolls {
            isScrollEnabled = scrolls
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let drop = textDropInteraction {
            removeInteraction(drop)
        }
        guard window != nil, !focusedOnce, autofocus else { return }
        focusedOnce = true
        settleFocusSoon()
    }

    func focusSoon() {
        DispatchQueue.main.async { [weak self] in
            _ = self?.becomeFirstResponder()
        }
    }

    func settleFocusSoon() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if !self.autofocus {
                if self.isFirstResponder {
                    _ = self.resignFirstResponder()
                }
            } else if let window = self.window, window.rootViewController?.presentedViewController == nil {
                _ = self.becomeFirstResponder()
            }
        }
    }

    override var keyCommands: [UIKeyCommand]? {
        let send: UIKeyCommand = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(returnPressed))
        let shift: UIKeyCommand = UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(newLinePressed))
        let option: UIKeyCommand = UIKeyCommand(input: "\r", modifierFlags: .alternate, action: #selector(newLinePressed))
        var commands: [UIKeyCommand] = [send, shift, option]
        if replying {
            commands.append(UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(escapePressed)))
        }
        for command in commands {
            command.wantsPriorityOverSystemBehavior = true
        }
        return (super.keyCommands ?? []) + commands
    }

    @objc private func returnPressed() {
        if markedTextRange != nil {
            unmarkText()
            return
        }
        onReturn?()
    }

    @objc private func escapePressed() {
        _ = onEscape?()
    }

    @objc private func newLinePressed() {
        if markedTextRange != nil {
            unmarkText()
        }
        insertText("\n")
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        guard markedTextRange == nil, presses.count == 1, let key = presses.first?.key else {
            super.pressesBegan(presses, with: event)
            return
        }
        let flags: UIKeyModifierFlags = key.modifierFlags.intersection([.shift, .alternate, .control, .command])
        switch key.keyCode {
        case .keyboardEscape:
            if flags.isEmpty, onEscape?() == true {
                consumed.insert(key.keyCode)
                return
            }
        default:
            break
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.count == 1, let code = presses.first?.key?.keyCode, consumed.remove(code) != nil {
            return
        }
        super.pressesEnded(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.count == 1, let code = presses.first?.key?.keyCode, consumed.remove(code) != nil {
            return
        }
        super.pressesCancelled(presses, with: event)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), MacComposerTextView.pastesAttachments {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        if MacComposerTextView.pastesAttachments, let onPasteAttachments {
            onPasteAttachments()
            return
        }
        super.paste(sender)
    }

    static var pastesAttachments: Bool {
        let board: UIPasteboard = UIPasteboard.general
        return pastesFiles || (board.hasImages && !board.hasStrings)
    }

    static var pastesFiles: Bool {
        UIPasteboard.general.contains(pasteboardTypes: [UTType.fileURL.identifier])
    }
}

struct MacFileDrop: ViewModifier {
    let agentId: String
    var enabled: Bool = true
    let onToast: (String) -> Void
    @Environment(CrewModel.self) private var model
    @State private var targeted: Bool = false

    func body(content: Content) -> some View {
        content
            .onDrop(of: [UTType.item], delegate: MacDropTarget(targeted: $targeted, enabled: enabled, accept: { (providers: [NSItemProvider]) -> Bool in
                accept(providers)
            }))
            .overlay {
                if targeted {
                    MacDropHint()
                        .macTrailPadding()
                        .transition(.opacity)
                        .allowsHitTesting(false)
                }
            }
            .animation(.easeOut(duration: 0.15), value: targeted)
    }

    private func accept(_ providers: [NSItemProvider]) -> Bool {
        let files: [(NSItemProvider, MacDropKind)] = providers.compactMap { (provider: NSItemProvider) -> (NSItemProvider, MacDropKind)? in
            MacDropKind.of(provider).map { (provider, $0) }
        }
        guard !files.isEmpty else { return false }
        MacDropLoader.attach(files, agentId: agentId, uploads: model.uploads, onToast: onToast)
        return true
    }
}

struct MacDropTarget: DropDelegate {
    @Binding var targeted: Bool
    var enabled: Bool = true
    let accept: ([NSItemProvider]) -> Bool

    func validateDrop(info: DropInfo) -> Bool {
        enabled && info.itemProviders(for: [UTType.item]).contains { (provider: NSItemProvider) -> Bool in
            MacDropKind.of(provider) != nil
        }
    }

    func dropEntered(info: DropInfo) {
        targeted = true
    }

    func dropExited(info: DropInfo) {
        targeted = false
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .copy)
    }

    func performDrop(info: DropInfo) -> Bool {
        targeted = false
        return accept(info.itemProviders(for: [UTType.item]))
    }
}

enum MacDropKind {
    case representation(UTType)
    case fileURL

    var type: UTType? {
        if case .representation(let type) = self { return type }
        return nil
    }

    static func of(_ provider: NSItemProvider) -> MacDropKind? {
        let types: [UTType] = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.filter { (type: UTType) -> Bool in
            !type.conforms(to: .url)
        }
        let isFile: Bool = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        if isFile {
            if let type = types.first(where: { $0.conforms(to: .data) }) {
                return .representation(type)
            }
            return .fileURL
        }
        let media: UTType? = types.first { (type: UTType) -> Bool in
            type.conforms(to: .image) || type.conforms(to: .audiovisualContent) || type.conforms(to: .pdf)
        }
        return media.map { .representation($0) }
    }

    static func provisionalName(_ provider: NSItemProvider, kind: MacDropKind) -> String {
        let base: String = provider.suggestedName ?? "File"
        guard (base as NSString).pathExtension.isEmpty, let ext = kind.type?.preferredFilenameExtension else { return base }
        return "\(base).\(ext)"
    }
}

enum MacDropLoader {
    static let readFailed: String = "Couldn’t read the file"

    @MainActor
    static func attach(_ files: [(NSItemProvider, MacDropKind)], agentId: String, uploads: AttachmentUploads, onToast: (String) -> Void) {
        for (provider, kind) in files {
            let name: String = MacDropKind.provisionalName(provider, kind: kind)
            let mime: String = AttachmentPreparer.mime(for: kind.type, name: name)
            guard let id = uploads.begin(agentId: agentId, name: name, mime: mime) else {
                onToast(ChatComposer.limitText)
                break
            }
            load(provider, kind: kind, id: id, uploads: uploads)
        }
    }

    @MainActor
    static func pasteFiles(agentId: String, uploads: AttachmentUploads, onToast: (String) -> Void) -> Bool {
        guard MacComposerTextView.pastesFiles else { return false }
        let files: [(NSItemProvider, MacDropKind)] = UIPasteboard.general.itemProviders.compactMap { (provider: NSItemProvider) -> (NSItemProvider, MacDropKind)? in
            provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) ? (provider, .fileURL) : nil
        }
        guard !files.isEmpty else { return false }
        attach(files, agentId: agentId, uploads: uploads, onToast: onToast)
        return true
    }

    @MainActor
    static func load(_ provider: NSItemProvider, kind: MacDropKind, id: String, uploads: AttachmentUploads) {
        switch kind {
        case .representation(let type):
            let fallback: String = MacDropKind.provisionalName(provider, kind: kind)
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { (url: URL?, _: Error?) in
                let name: String = url.map(MacDropLoader.name) ?? fallback
                let staged: URL? = url.flatMap { AttachmentStaging.take($0, name: name) }
                Task { @MainActor in
                    finish(staged: staged, name: name, type: type, id: id, uploads: uploads)
                }
            }
        case .fileURL:
            _ = provider.loadObject(ofClass: URL.self) { (url: URL?, _: Error?) in
                guard let url, url.isFileURL else {
                    Task { @MainActor in
                        uploads.prepareFailed(id, error: readFailed)
                    }
                    return
                }
                let scoped: Bool = url.startAccessingSecurityScopedResource()
                defer {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                }
                let values: URLResourceValues? = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey])
                if values?.isDirectory == true {
                    Task { @MainActor in
                        uploads.prepareFailed(id, error: "Folders can’t be attached")
                    }
                    return
                }
                let name: String = MacDropLoader.name(url)
                let staged: URL? = AttachmentStaging.copy(url, name: name)
                let type: UTType? = values?.contentType
                Task { @MainActor in
                    finish(staged: staged, name: name, type: type, id: id, uploads: uploads)
                }
            }
        }
    }

    static func name(_ url: URL) -> String {
        let name: String = url.lastPathComponent
        return name.isEmpty ? "File" : name
    }

    @MainActor
    static func finish(staged: URL?, name: String, type: UTType?, id: String, uploads: AttachmentUploads) {
        guard let staged else {
            uploads.prepareFailed(id, error: readFailed)
            return
        }
        let mime: String = AttachmentPreparer.mime(for: type, name: name)
        let size: Int = AttachmentUploads.fileSize(staged)
        if size > AttachmentLimits.maxBytes(mime: mime, name: name) {
            AttachmentStaging.remove(staged)
            uploads.prepareFailed(id, error: AttachmentLimits.tooLargeText(mime: mime, name: name))
            return
        }
        if AttachmentLimits.uploadsFromDisk(mime: mime, name: name, size: size) {
            uploads.prepared(id, file: staged, name: name, mime: mime)
            return
        }
        Task { @MainActor in
            let prepared: PreparedFile? = await Task.detached(priority: .userInitiated) { () -> PreparedFile? in
                defer {
                    AttachmentStaging.remove(staged)
                }
                guard let data = try? Data(contentsOf: staged) else { return nil }
                return AttachmentPreparer.prepare(data: data, name: name, mime: mime)
            }.value
            guard let prepared else {
                uploads.prepareFailed(id, error: readFailed)
                return
            }
            if let preview = prepared.preview {
                uploads.setPreview(id, preview)
            }
            uploads.prepared(id, data: prepared.data, name: prepared.name, mime: prepared.mime)
        }
    }
}

struct MacDropHint: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
            .fill(Palette.accentSoft.opacity(0.55))
            .overlay {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .strokeBorder(Palette.accent, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
            }
            .overlay {
                Label("Drop to attach", systemImage: "paperclip")
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.accentText)
            }
            .padding(12)
            .accessibilityHidden(true)
    }
}
#endif
