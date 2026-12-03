import Foundation

public enum BackgroundAction: Hashable, Sendable {
    case keepSocket
    case closeAfterPresence
}

public struct SocketLifecycle: Hashable, Sendable {
    public private(set) var inBackground: Bool = false
    public private(set) var notifications: Int = 0
    public private(set) var parked: Bool = false
    public let keepsSocket: Bool

    public init(keepsSocket: Bool = false) {
        self.keepsSocket = keepsSocket
    }

    public static func backgroundAction(callActive: Bool, ringing: Bool, handlingNotification: Bool) -> BackgroundAction {
        if callActive || ringing || handlingNotification { return .keepSocket }
        return .closeAfterPresence
    }

    public mutating func phaseChanged(active: Bool, background: Bool) {
        inBackground = background && !active
        if active { parked = false }
    }

    public mutating func notificationBegan() {
        notifications += 1
        parked = false
    }

    public mutating func notificationEnded(inBackground background: Bool) {
        notifications = max(0, notifications - 1)
        if background { inBackground = true }
    }

    public mutating func shouldPark(callActive: Bool, ringing: Bool) -> Bool {
        guard inBackground, !parked, !keepsSocket else { return false }
        let action: BackgroundAction = SocketLifecycle.backgroundAction(callActive: callActive, ringing: ringing, handlingNotification: notifications > 0)
        guard action == .closeAfterPresence else { return false }
        parked = true
        return true
    }
}
