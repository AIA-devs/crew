#if targetEnvironment(macCatalyst)
import CrewKit
import Foundation
import SwiftUI
import UIKit
import UserNotifications

@MainActor
final class DeskSession {
    weak var model: CrewModel?
    private var presence: DeskPresence = DeskPresence(now: Date())
    private var sceneKnown: Bool = false
    private var sent: PresenceReport?
    private var idleTask: Task<Void, Never>?
    private var alerts: DeskAlerts = DeskAlerts()
    private var badge: Int?
    private var status: ConnectionStatus?
    private var input: DeskInput?

    func begin(visible: Bool) {
        if !visible && !sceneKnown {
            presence.setShown(false, at: Date())
        }
        if input == nil {
            let input = DeskInput { [weak self] in
                self?.used()
            }
            self.input = input
            input.start()
        }
        sendPresence()
    }

    func sceneChanged(_ phase: ScenePhase) {
        sceneKnown = true
        let now = Date()
        presence.setShown(phase != .background, at: now)
        if phase == .active {
            presence.input(at: now)
        }
        sendPresence()
    }

    func used() {
        presence.input(at: Date())
        sendPresence()
    }

    func sendPresence() {
        guard let model else { return }
        let report: PresenceReport = presence.report(agentId: model.openAgentId, at: Date())
        scheduleIdleCheck()
        guard report != sent else { return }
        sent = report
        let connection = model.connection
        Task { await connection.setPresence(visible: report.visible, agentId: report.agentId, why: report.why) }
    }

    private func scheduleIdleCheck() {
        guard idleTask == nil, let at = presence.idleCheck(at: Date()) else { return }
        idleTask = Task { [weak self] in
            let delay: TimeInterval = max(0, at.timeIntervalSinceNow) + 0.5
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !Task.isCancelled else { return }
            self.idleTask = nil
            self.sendPresence()
        }
    }

    func handle(_ event: CrewEvent) {
        switch event {
        case .frame(let frame):
            deliver(alerts.note(frame))
        case .changed(let snapshot):
            syncBadge(DeskBadge.count(snapshot.state))
            let connection: ConnectionStatus = snapshot.state.connection
            if connection != status {
                status = connection
                if connection == .open {
                    sendPresence()
                }
            }
        case .server:
            sent = nil
            status = nil
            alerts = DeskAlerts()
        case .audio, .stopAudio, .moved:
            break
        }
    }

    func authorized() {
        badge = nil
        guard let model else { return }
        syncBadge(DeskBadge.count(model.state))
    }

    private func deliver(_ events: [DeskAlertEvent]) {
        guard !events.isEmpty, let model else { return }
        let active: Bool = UIApplication.shared.applicationState == .active && model.isForeground
        var shown: [DeskAlert] = []
        var gone: [String] = []
        for event in events {
            switch event {
            case .post(let alert):
                if alert.shows(appActive: active, openAgentId: model.openAgentId) {
                    shown.append(alert)
                }
            case .withdraw(let identifier):
                gone.append(identifier)
            }
        }
        let center = UNUserNotificationCenter.current()
        let replaced: Set<String> = Set(shown.map(\.identifier))
        let removed: [String] = gone.filter { !replaced.contains($0) }
        if !removed.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: removed)
            center.removePendingNotificationRequests(withIdentifiers: removed)
        }
        let asleep: Bool = model.state.sleep != nil
        for alert in shown {
            post(alert, asleep: asleep, center: center)
        }
    }

    private func post(_ alert: DeskAlert, asleep: Bool, center: UNUserNotificationCenter) {
        let content = UNMutableNotificationContent()
        content.title = alert.title
        if let subtitle = alert.subtitle {
            content.subtitle = subtitle
        }
        content.body = alert.body
        content.threadIdentifier = alert.agentId
        if let category = alert.category {
            content.categoryIdentifier = category
        }
        content.userInfo = alert.userInfo(asleep: asleep)
        if alert.silent(asleep: asleep) {
            content.sound = nil
            content.interruptionLevel = .passive
        } else {
            content.sound = UNNotificationSound(named: UNNotificationSoundName(rawValue: DeskAlert.sound))
        }
        center.add(UNNotificationRequest(identifier: alert.identifier, content: content, trigger: nil))
    }

    private func syncBadge(_ count: Int) {
        guard count != badge else { return }
        badge = count
        let center = UNUserNotificationCenter.current()
        Task {
            try? await center.setBadgeCount(count)
        }
    }
}
#endif
