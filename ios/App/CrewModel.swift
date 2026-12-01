import Foundation
import Observation
import SwiftUI
import CrewKit

@MainActor
@Observable
final class CrewModel {
    static let urlKey = "crew.serverURL"
    static let deviceKey = "crew.deviceId"

    private(set) var state: CrewState = CrewState()
    private(set) var outbox: [OutboxItem] = []
    private(set) var serverURL: URL
    private(set) var openAgentId: String?
    private(set) var isForeground: Bool = true

    private let connection: CrewConnection
    @ObservationIgnored private var eventsTask: Task<Void, Never>?
    @ObservationIgnored private var started: Bool = false

    init() {
        let stored: URL? = UserDefaults.standard.string(forKey: CrewModel.urlKey).flatMap { URL(string: $0) }
        let url: URL = stored ?? URLSessionWebSocketTransport.defaultURL
        serverURL = url
        connection = CrewConnection(url: url)
    }

    var defaultURL: URL { URLSessionWebSocketTransport.defaultURL }

    func start() {
        guard !started else { return }
        started = true
        let connection = self.connection
        eventsTask = Task { [weak self] in
            for await event in connection.events {
                guard let self else { return }
                self.handle(event)
            }
        }
        let registration = CrewModel.deviceRegistration()
        Task {
            await connection.register(registration)
            await connection.setPresence(visible: true, agentId: nil)
            await connection.start()
        }
    }

    private func handle(_ event: CrewEvent) {
        switch event {
        case .changed(let snapshot):
            state = snapshot.state
            outbox = snapshot.outbox
        case .frame(let frame):
            if case .message(let message) = frame, message.agentId == openAgentId, isForeground, message.role != .andrei {
                markRead(message.agentId)
            }
        case .audio, .stopAudio, .moved:
            break
        }
    }

    func agentName(_ agentId: String) -> String {
        state.agent(agentId)?.name ?? agentId
    }

    func openChat(_ agentId: String) {
        openAgentId = agentId
        markRead(agentId)
        sendPresence()
    }

    func closeChat(_ agentId: String) {
        guard openAgentId == agentId else { return }
        openAgentId = nil
        sendPresence()
    }

    func scenePhaseChanged(active: Bool) {
        isForeground = active
        let connection = self.connection
        if active {
            Task { await connection.reconnectNow() }
            if let agentId = openAgentId { markRead(agentId) }
        }
        sendPresence()
    }

    private func sendPresence() {
        let connection = self.connection
        let visible: Bool = isForeground
        let agentId: String? = isForeground ? openAgentId : nil
        Task { await connection.setPresence(visible: visible, agentId: agentId) }
    }

    func markRead(_ agentId: String) {
        let connection = self.connection
        Task { await connection.markRead(agentId: agentId) }
    }

    func send(text: String, to agentId: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let connection = self.connection
        Task { _ = await connection.sendText(agentId: agentId, text: trimmed) }
    }

    func retry(_ clientId: String) {
        let connection = self.connection
        Task { await connection.retry(clientId: clientId) }
    }

    func discard(_ clientId: String) {
        let connection = self.connection
        Task { await connection.discard(clientId: clientId) }
    }

    func setServerURL(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss", url.host != nil else {
            return false
        }
        if url == defaultURL {
            UserDefaults.standard.removeObject(forKey: CrewModel.urlKey)
        } else {
            UserDefaults.standard.set(url.absoluteString, forKey: CrewModel.urlKey)
        }
        serverURL = url
        let connection = self.connection
        Task { await connection.setURL(url) }
        return true
    }

    static func deviceRegistration() -> DeviceRegistration {
        let defaults = UserDefaults.standard
        let deviceId: String
        if let stored = defaults.string(forKey: deviceKey) {
            deviceId = stored
        } else {
            deviceId = UUID().uuidString
            defaults.set(deviceId, forKey: deviceKey)
        }
        #if DEBUG
        let env = "sandbox"
        #else
        let env = "production"
        #endif
        let bundleId: String = Bundle.main.bundleIdentifier ?? "dev.aiadevs.crew"
        let version: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return DeviceRegistration(deviceId: deviceId, env: env, bundleId: bundleId, appVersion: version)
    }
}
