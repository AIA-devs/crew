#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

struct MacChatFinding: ViewModifier {
    let agentId: String
    let active: Bool
    let finder: ChatFinder
    let onStep: (ChatHistorySide) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(MacRouter.self) private var router: MacRouter?

    func body(content: Content) -> some View {
        content
            .onChange(of: router?.request) { _, request in
                guard active, let action = request?.action, !ScreenPresentations.shown else { return }
                perform(action)
            }
            .onChange(of: finder.search.canStep) { _, able in
                if active || !able {
                    router?.canFindNext = able
                }
            }
            .onChange(of: active) { _, shown in
                if !shown {
                    finder.leave()
                }
            }
            .onChange(of: model.serverURL) { _, _ in
                finder.leave()
            }
            .onChange(of: model.state.isLive) { _, live in
                if live, finder.failure == .offline {
                    finder.again()
                }
            }
            .onDisappear {
                finder.leave()
            }
    }

    private func perform(_ action: MacAction) {
        switch action {
        case .find:
            guard model.calls.incoming == nil else { return }
            if model.calls.coversScreen {
                model.calls.minimize()
            }
            finder.open(agentId, model: model)
        case .findNext:
            onStep(.older)
        case .findPrevious:
            onStep(.newer)
        default:
            break
        }
    }
}

struct MacFindBar: View {
    static let fieldHeight: CGFloat = 32

    let finder: ChatFinder
    let onStep: (ChatHistorySide) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                field
                    .padding(.trailing, 4)
                button("chevron.up", label: "Older match", enabled: finder.search.canStep) {
                    onStep(.older)
                }
                button("chevron.down", label: "Newer match", enabled: finder.search.canStep) {
                    onStep(.newer)
                }
                button("xmark", label: "Close search", enabled: true) {
                    finder.close()
                }
            }
            .frame(height: MacChrome.stripHeight)
            if let failure = finder.failure {
                trouble(failure)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 14)
        .frame(maxWidth: .infinity)
        .background {
            Palette.canvas
                .padding(.top, -2)
        }
        .hairline(.bottom)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.find")
    }

    private var field: some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Palette.text3)
                .accessibilityHidden(true)
            MacFindField(request: finder.fieldRequest, onType: { (text: String) in
                finder.type(text)
            }, onStep: onStep, onClose: {
                finder.close()
            })
            if finder.failure == nil {
                if finder.busy {
                    MacFindProgress()
                }
                if let label = finder.search.label {
                    Text(label)
                        .font(.crew(.subheadline))
                        .monospacedDigit()
                        .foregroundStyle(Palette.text2)
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityIdentifier("chat.find.count")
                }
            }
        }
        .padding(.horizontal, 10)
        .frame(height: MacFindBar.fieldHeight)
        .frame(maxWidth: .infinity)
        .background(Palette.muted, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func trouble(_ failure: ChatSearchFailure) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(failure.text)
                .foregroundStyle(Palette.waitText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("chat.find.trouble")
            if failure != .unsupported {
                Button("Try Again") {
                    finder.again()
                }
                .buttonStyle(.plain)
                .fontWeight(.semibold)
                .foregroundStyle(Palette.accentText)
            }
        }
        .font(.crew(.footnote))
        .padding(.leading, 10)
        .padding(.bottom, 9)
    }

    private func button(_ icon: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(enabled ? Palette.text2 : Palette.text3.opacity(0.6))
        }
        .buttonStyle(MacIconButtonStyle(size: MacFindBar.fieldHeight))
        .disabled(!enabled)
        .accessibilityLabel(label)
    }
}

struct MacFindProgress: View {
    @State private var slow: Bool = false

    var body: some View {
        ProgressView()
            .controlSize(.mini)
            .opacity(slow ? 1 : 0)
            .task {
                try? await Task.sleep(nanoseconds: 400_000_000)
                slow = true
            }
            .accessibilityHidden(!slow)
    }
}

struct MacFindField: UIViewRepresentable {
    let request: Int
    let onType: (String) -> Void
    let onStep: (ChatHistorySide) -> Void
    let onClose: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(request: request)
    }

    func makeUIView(context: Context) -> MacFindTextField {
        let field: MacFindTextField = MacFindTextField(frame: .zero)
        field.borderStyle = .none
        field.font = UIFont.preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.textColor = PaletteUI.text
        field.tintColor = PaletteUI.accentText
        field.attributedPlaceholder = NSAttributedString(string: "Search this chat", attributes: [.foregroundColor: PaletteUI.text3])
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.returnKeyType = .search
        field.accessibilityLabel = "Search this chat"
        field.accessibilityIdentifier = "chat.find.field"
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.addTarget(field, action: #selector(MacFindTextField.typed), for: .editingChanged)
        apply(to: field)
        return field
    }

    func updateUIView(_ field: MacFindTextField, context: Context) {
        apply(to: field)
        if request != context.coordinator.request {
            context.coordinator.request = request
            field.take()
        }
    }

    private func apply(to field: MacFindTextField) {
        field.onType = onType
        field.onStep = onStep
        field.onClose = onClose
    }

    final class Coordinator {
        var request: Int

        init(request: Int) {
            self.request = request
        }
    }
}

final class MacFindTextField: UITextField {
    var onType: ((String) -> Void)?
    var onStep: ((ChatHistorySide) -> Void)?
    var onClose: (() -> Void)?
    private var taken: Bool = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil, !taken else { return }
        taken = true
        take()
    }

    func take() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window != nil else { return }
            _ = self.becomeFirstResponder()
            self.selectAll(nil)
        }
    }

    override var keyCommands: [UIKeyCommand]? {
        let commands: [UIKeyCommand] = [
            UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(older)),
            UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(newer)),
            UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(closed)),
        ]
        for command in commands {
            command.wantsPriorityOverSystemBehavior = true
        }
        return (super.keyCommands ?? []) + commands
    }

    @objc func typed() {
        guard markedTextRange == nil else { return }
        onType?(text ?? "")
    }

    @objc private func older() {
        go(.older)
    }

    @objc private func newer() {
        go(.newer)
    }

    @objc private func closed() {
        onClose?()
    }

    private func go(_ side: ChatHistorySide) {
        if markedTextRange != nil {
            unmarkText()
            typed()
            return
        }
        onStep?(side)
    }
}
#endif
