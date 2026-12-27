import CrewKit
import Foundation
import UIKit
import UserNotifications

@MainActor
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    private let model: CrewModel
    private var asked: Bool = false
    private var reportedFailure: Bool = false

    init(model: CrewModel) {
        self.model = model
        super.init()
    }

    func install() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(PushCenter.categories())
    }

    func connected() {
        guard !asked else { return }
        asked = true
        Task { @MainActor in
            let center = UNUserNotificationCenter.current()
            let granted: Bool = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
            #if targetEnvironment(macCatalyst)
            if granted {
                self.model.desk.authorized()
            }
            #else
            if granted {
                UIApplication.shared.registerForRemoteNotifications()
            }
            #endif
        }
    }

    func registered(deviceToken: Data) {
        let token: String = PushToken.hex(deviceToken)
        let connection = model.connection
        Task { await connection.setAPNsToken(token) }
    }

    func registrationFailed(_ error: Error) {
        guard !reportedFailure else { return }
        reportedFailure = true
        let ns = error as NSError
        let detail: String = "\(ns.domain) \(ns.code): \(ns.localizedDescription)"
        let connection = model.connection
        Task { await connection.diag(event: "apns-register-failed", detail: detail) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let payload = PushPayload(userInfo: notification.request.content.userInfo)
        Task { @MainActor in
            completionHandler(self.presentation(for: payload))
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let action: String = response.actionIdentifier
        guard action != UNNotificationDismissActionIdentifier else {
            completionHandler()
            return
        }
        let payload = PushPayload(userInfo: response.notification.request.content.userInfo)
        let text: String? = (response as? UNTextInputNotificationResponse)?.userText
        let intent: PushIntent = payload.intent(action: action, text: text)
        Task { @MainActor in
            await self.perform(intent)
            completionHandler()
        }
    }

    private func presentation(for payload: PushPayload) -> UNNotificationPresentationOptions {
        let active: Bool = UIApplication.shared.applicationState == .active && model.isForeground
        if payload.showsBanner(appActive: active, openAgentId: model.openAgentId) {
            return [.banner, .list, .sound, .badge]
        }
        return [.badge]
    }

    private func perform(_ intent: PushIntent) async {
        switch intent {
        case .ignore:
            return
        case .openChat(let agentId):
            model.calls.chatRequest = ChatRequest(agentId: agentId)
        case .answer(let agentId, let questionId, let value):
            await deliver { connection in
                await connection.answer(agentId: agentId, questionId: questionId, value: value)
            }
        case .send(let agentId, let text):
            await deliver { connection in
                await connection.sendText(agentId: agentId, text: text)
            }
        }
    }

    @discardableResult
    func deliver(_ submit: (CrewConnection) async -> String) async -> AckResult {
        let assertion = BackgroundAssertion(name: "crew-push-action")
        model.start(visible: UIApplication.shared.applicationState == .active)
        await model.beginNotificationWork()
        let connection = model.connection
        await connection.reconnectNow()
        let clientId: String = await submit(connection)
        var result: AckResult = await connection.waitForAck(clientId: clientId, timeout: 10)
        if result == .timedOut {
            if await connection.state.connection == .open {
                await connection.forceReconnect()
            }
            result = await connection.waitForAck(clientId: clientId, timeout: 15)
        }
        model.endNotificationWork(inBackground: UIApplication.shared.applicationState == .background)
        assertion.end()
        return result
    }

    #if !targetEnvironment(macCatalyst)
    func deliver(_ package: SharePackage, files: [Attachment]) async -> Bool {
        guard model.serverURL == package.server else { return false }
        model.keepShare(package, files: files)
        let submit = { (connection: CrewConnection) async -> String in
            await connection.sendText(agentId: package.agentId, text: package.text, attachments: files, clientId: package.id)
        }
        if UIApplication.shared.applicationState == .background {
            await deliver(submit)
        } else {
            _ = await submit(model.connection)
        }
        return true
    }
    #endif

    static func categories() -> Set<UNNotificationCategory> {
        let yes = UNNotificationAction(identifier: PushActionID.yes, title: "Yes", options: [])
        let answer = UNTextInputNotificationAction(identifier: PushActionID.answer, title: "Answer", options: [], textInputButtonTitle: "Send", textInputPlaceholder: "Your answer")
        let reply = UNTextInputNotificationAction(identifier: PushActionID.reply, title: "Reply", options: [], textInputButtonTitle: "Send", textInputPlaceholder: "Message")
        let question = UNNotificationCategory(identifier: PushCategory.question, actions: [yes, answer], intentIdentifiers: [], options: [])
        let message = UNNotificationCategory(identifier: PushCategory.message, actions: [reply], intentIdentifiers: [], options: [])
        return [question, message]
    }
}

@MainActor
final class BackgroundAssertion {
    private var identifier: UIBackgroundTaskIdentifier = .invalid

    init(name: String) {
        identifier = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            self?.end()
        }
    }

    func end() {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
        identifier = .invalid
    }
}
