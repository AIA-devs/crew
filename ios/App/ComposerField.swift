import SwiftUI
import UIKit
import UniformTypeIdentifiers
import CrewKit

struct ComposerField: UIViewRepresentable {
    @Binding var text: String
    let focusToken: Int?
    var regain: Int = 0
    var autofocus: Bool = false
    var takesEscape: Bool = false
    let onReturn: () -> Void
    let onEscape: () -> Bool
    var onPasteAttachments: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text, focusToken: focusToken, regain: regain, autofocus: autofocus)
    }

    func makeUIView(context: Context) -> ComposerTextView {
        let view: ComposerTextView = ComposerTextView.make()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.contentInsetAdjustmentBehavior = .never
        view.alwaysBounceVertical = false
        view.showsHorizontalScrollIndicator = false
        view.scrollsToTop = false
        view.accessibilityLabel = "Message"
        view.textColor = PaletteUI.text
        view.tintColor = PaletteUI.accentText
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.text = text
        view.autofocus = autofocus
        view.onStorageEdit = { [weak coordinator = context.coordinator, weak view] in
            guard let coordinator, let view else { return }
            coordinator.sync(view)
        }
        apply(to: view)
        return view
    }

    func updateUIView(_ view: ComposerTextView, context: Context) {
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
        if regain != context.coordinator.regain {
            context.coordinator.regain = regain
            view.focusSoon()
        }
        if autofocus != context.coordinator.autofocus {
            context.coordinator.autofocus = autofocus
            view.autofocus = autofocus
            view.settleFocusSoon()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerTextView, context: Context) -> CGSize? {
        let width: CGFloat = proposal.width.flatMap { (value: CGFloat) -> CGFloat? in
            value.isFinite && value > 0 ? value : nil
        } ?? 240
        return CGSize(width: width, height: uiView.fittingHeight(width: width))
    }

    private func apply(to view: ComposerTextView) {
        view.onReturn = onReturn
        view.onEscape = onEscape
        view.takesEscape = takesEscape
        view.onPasteAttachments = onPasteAttachments
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var text: Binding<String>
        var focusToken: Int?
        var regain: Int
        var autofocus: Bool

        init(text: Binding<String>, focusToken: Int?, regain: Int, autofocus: Bool) {
            self.text = text
            self.focusToken = focusToken
            self.regain = regain
            self.autofocus = autofocus
        }

        func textViewDidChange(_ textView: UITextView) {
            let value: String = textView.text ?? ""
            if text.wrappedValue != value {
                text.wrappedValue = value
            }
            (textView as? ComposerTextView)?.edited()
        }

        func sync(_ view: ComposerTextView) {
            let value: String = view.text ?? ""
            guard text.wrappedValue != value else { return }
            text.wrappedValue = value
            view.edited()
        }
    }
}

final class ComposerTextView: UITextView {
    var onReturn: (() -> Void)?
    var onEscape: (() -> Bool)?
    var takesEscape: Bool = false
    var onPasteAttachments: (() -> Void)?
    var autofocus: Bool = false
    var onStorageEdit: (() -> Void)?
    private var storage: NSTextStorage?
    private var storageObserver: NSObjectProtocol?
    private var version: Int = 0
    private var revealPending: Bool = false
    private var placedVersion: Int = -1
    private var placedSize: CGSize = .zero
    private var heights: [Measure: CGFloat] = [:]
    private var line: (size: CGFloat, height: CGFloat)?
    private var consumed: Set<UIKeyboardHIDUsage> = []
    private var focusedOnce: Bool = false

    private struct Measure: Hashable {
        let width: CGFloat
        let version: Int
        let length: Int
        let size: CGFloat
    }

    static func make() -> ComposerTextView {
        let storage: NSTextStorage = NSTextStorage()
        let manager: NSLayoutManager = NSLayoutManager()
        manager.allowsNonContiguousLayout = false
        storage.addLayoutManager(manager)
        let container: NSTextContainer = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        let view: ComposerTextView = ComposerTextView(frame: .zero, textContainer: container)
        view.storage = storage
        view.storageObserver = NotificationCenter.default.addObserver(forName: NSTextStorage.didProcessEditingNotification, object: storage, queue: .main) { [weak view] _ in
            MainActor.assumeIsolated {
                guard let view, view.textStorage.editedMask.contains(.editedCharacters) else { return }
                view.onStorageEdit?()
            }
        }
        return view
    }

    deinit {
        if let storageObserver {
            NotificationCenter.default.removeObserver(storageObserver)
        }
    }

    override var text: String! {
        didSet {
            changed()
        }
    }

    func edited() {
        changed()
        invalidateIntrinsicContentSize()
    }

    private func changed() {
        version += 1
        revealPending = true
        setNeedsLayout()
    }

    func fittingHeight(width: CGFloat) -> CGFloat {
        let font: UIFont = self.font ?? UIFont.preferredFont(forTextStyle: .body)
        let content: CGFloat = contentHeight(width: width, font: font)
        return CGFloat(ComposerLayout.height(content: Double(content), lineHeight: Double(lineHeight(font))))
    }

    private func lineHeight(_ font: UIFont) -> CGFloat {
        if let line, line.size == font.pointSize {
            return line.height
        }
        let measured: CGFloat = ComposerTextView.measure(NSAttributedString(string: "W", attributes: [.font: font]), width: 1000, padding: 0)
        let height: CGFloat = measured > 0 ? measured : font.lineHeight
        line = (font.pointSize, height)
        return height
    }

    private func contentHeight(width: CGFloat, font: UIFont) -> CGFloat {
        let key: Measure = Measure(width: width, version: version, length: textStorage.length, size: font.pointSize)
        if let known = heights[key] {
            return known
        }
        let height: CGFloat
        if abs(textContainer.size.width - width) < 0.5 {
            height = laidOutHeight()
        } else {
            height = ComposerTextView.measure(textStorage, width: width, padding: textContainer.lineFragmentPadding) + textContainerInset.top + textContainerInset.bottom
        }
        if heights.count > 8 {
            heights.removeAll()
        }
        heights[key] = height
        return height
    }

    private func laidOutHeight() -> CGFloat {
        layoutManager.ensureLayout(for: textContainer)
        return layoutManager.usedRect(for: textContainer).height + textContainerInset.top + textContainerInset.bottom
    }

    private static func measure(_ text: NSAttributedString, width: CGFloat, padding: CGFloat) -> CGFloat {
        guard text.length > 0 else { return 0 }
        let storage: NSTextStorage = NSTextStorage(attributedString: text)
        let manager: NSLayoutManager = NSLayoutManager()
        manager.allowsNonContiguousLayout = false
        storage.addLayoutManager(manager)
        let container: NSTextContainer = NSTextContainer(size: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = padding
        manager.addTextContainer(container)
        manager.ensureLayout(for: container)
        return manager.usedRect(for: container).height
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        guard version != placedVersion || bounds.size != placedSize else { return }
        placedVersion = version
        placedSize = bounds.size
        let content: CGFloat = laidOutHeight()
        var caret: ClosedRange<Double>? = nil
        if revealPending || caretAtEnd, let end = selectedTextRange?.end {
            let rect: CGRect = caretRect(for: end)
            if rect.minY.isFinite && rect.maxY.isFinite && rect.maxY >= rect.minY {
                caret = Double(rect.minY)...Double(rect.maxY)
            }
        }
        let next: CGFloat = CGFloat(ComposerLayout.offset(current: Double(contentOffset.y), content: Double(content), visible: Double(bounds.height), caret: caret))
        if abs(next - contentOffset.y) > 0.25 {
            contentOffset = CGPoint(x: contentOffset.x, y: next)
        }
        if revealPending && abs(bounds.height - fittingHeight(width: bounds.width)) < 0.5 {
            revealPending = false
        }
    }

    private var caretAtEnd: Bool {
        let range: NSRange = selectedRange
        return range.length == 0 && range.location >= textStorage.length
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        #if targetEnvironment(macCatalyst)
        if let drop = textDropInteraction {
            removeInteraction(drop)
        }
        #endif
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
        if takesEscape {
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

    #if targetEnvironment(macCatalyst)
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), ComposerTextView.pastesAttachments {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        if ComposerTextView.pastesAttachments, let onPasteAttachments {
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
    #endif
}
