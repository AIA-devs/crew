import CrewKit
import SwiftUI
import UIKit
import UserNotifications
import UserNotificationsUI

final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    private var host: UIHostingController<QuestionNotificationView>?
    private var fittedWidth: CGFloat = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        fit()
    }

    nonisolated func didReceive(_ notification: UNNotification) {
        MainActor.assumeIsolated {
            self.receive(notification)
        }
    }

    nonisolated func didReceive(_ response: UNNotificationResponse, completionHandler completion: @escaping (UNNotificationContentExtensionResponseOption) -> Void) {
        completion(.dismissAndForwardAction)
    }

    private func receive(_ notification: UNNotification) {
        let content: UNNotificationContent = notification.request.content
        let payload = PushPayload(userInfo: content.userInfo)
        show(QuestionNotificationView(
            agentId: payload.agentId ?? "",
            agentName: content.title,
            tagLine: content.subtitle,
            question: content.body,
            recommendation: payload.recommendation.trimmingCharacters(in: .whitespacesAndNewlines),
            time: ChatDay.listTime(notification.date, now: Date(), calendar: Calendar.current)
        ))
        extensionContext?.notificationActions = NotificationViewController.actions(payload)
    }

    static func actions(_ payload: PushPayload) -> [UNNotificationAction] {
        var actions: [UNNotificationAction] = payload.choiceActions.map { (choice: PushChoiceAction) -> UNNotificationAction in
            let icon: UNNotificationActionIcon? = choice.recommended ? UNNotificationActionIcon(systemImageName: "checkmark") : nil
            return UNNotificationAction(identifier: choice.identifier, title: choice.title, options: [], icon: icon)
        }
        let answer = UNTextInputNotificationAction(identifier: PushActionID.answer, title: "Answer", options: [], icon: UNNotificationActionIcon(systemImageName: "text.bubble"), textInputButtonTitle: "Send", textInputPlaceholder: "Your answer")
        actions.append(answer)
        return actions
    }

    private func show(_ card: QuestionNotificationView) {
        if let host {
            host.rootView = card
        } else {
            let host = UIHostingController(rootView: card)
            host.safeAreaRegions = []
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
            self.host = host
        }
        fittedWidth = 0
        fit()
    }

    private func fit() {
        guard let host else { return }
        let width: CGFloat = view.bounds.width
        guard width > 0, width != fittedWidth else { return }
        fittedWidth = width
        let size: CGSize = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        preferredContentSize = CGSize(width: width, height: ceil(size.height))
    }
}
