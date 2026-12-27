import CrewKit
import SwiftUI
import UIKit

final class ShareViewController: UIViewController {
    private let model: ShareModel = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = ShareViewController.style(model.context?.theme)
        view.backgroundColor = UIColor(Palette.canvas)
        let host = UIHostingController(rootView: ShareView(model: model, onCancel: { [weak self] in
            self?.cancel()
        }, onSend: { [weak self] in
            self?.send()
        }))
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(host)
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        model.begin(extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? [])
    }

    private static func style(_ theme: String?) -> UIUserInterfaceStyle {
        switch theme.flatMap({ CrewTheme(rawValue: $0) }) ?? .system {
        case .system: return .unspecified
        case .light: return .light
        case .dark: return .dark
        }
    }

    private func cancel() {
        model.leave()
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    private func send() {
        Task { @MainActor in
            guard await model.send() else { return }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            extensionContext?.completeRequest(returningItems: nil)
        }
    }
}
