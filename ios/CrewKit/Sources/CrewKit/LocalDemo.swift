import Foundation

public enum LocalDemoControl: String, Sendable {
    case take, release, back, forward
}

public struct LocalDemoData: Hashable, Sendable, Decodable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public static let maxBytes = 3 * 1024 * 1024
    let value: JSONValue
    let epoch: Int
    public var description: String { "<demo>" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [:]) }

    init?(_ value: JSONValue) {
        guard let fields = value.objectValue, let op = fields["op"]?.stringValue, !op.isEmpty,
              op.utf8.count <= 64, let epoch = fields["epoch"]?.intValue, epoch > 0,
              let data = try? Self.encode(value), data.count <= Self.maxBytes else { return nil }
        self.value = value
        self.epoch = epoch
    }

    private static func encode(_ value: JSONValue) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        return try encoder.encode(value)
    }

    public func object() throws -> Any {
        try JSONSerialization.jsonObject(with: Self.encode(value))
    }

    public init(from decoder: Decoder) throws {
        guard let checked = Self(try JSONValue(from: decoder)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid live app message"))
        }
        self = checked
    }
}

public struct LocalDemoMessage: Decodable, Hashable, Sendable {
    let callId: String
    let floorVersion: Int
    let agentId: String
    let id: String
    let data: LocalDemoData
}
