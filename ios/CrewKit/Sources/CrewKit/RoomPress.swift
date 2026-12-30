import Foundation

public struct RoomPress: Hashable, Sendable {
    public static let ackWait: TimeInterval = 30
    public static let legWait: TimeInterval = 5
    public static let offline: String = "No connection to the server"

    public var key: String
    public var name: String
    public var callId: String
    public var clientId: String
    public var at: Date
    public var ackedAt: Date?

    public init(key: String, name: String, callId: String, clientId: String, at: Date, ackedAt: Date? = nil) {
        self.key = key
        self.name = name
        self.callId = callId
        self.clientId = clientId
        self.at = at
        self.ackedAt = ackedAt
    }

    public func expired(now: Date) -> Bool {
        if let ackedAt { return now.timeIntervalSince(ackedAt) >= RoomPress.legWait }
        return now.timeIntervalSince(at) >= RoomPress.ackWait
    }

    public static func lost(_ name: String) -> String {
        "The call did not reach \(name)"
    }
}
