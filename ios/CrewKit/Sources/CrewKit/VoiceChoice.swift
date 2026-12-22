import Foundation

public enum VoiceSampleLanguage: String, CaseIterable, Hashable, Sendable {
    case ru
    case en

    public var label: String {
        switch self {
        case .ru: return "Russian"
        case .en: return "English"
        }
    }
}

public struct VoiceSampleKey: Hashable, Sendable {
    public var voiceId: String
    public var language: VoiceSampleLanguage

    public init(voiceId: String, language: VoiceSampleLanguage) {
        self.voiceId = voiceId
        self.language = language
    }
}

public enum VoiceSampleSource: Equatable, Sendable {
    case bundled(URL)
    case server(URL)
}

public enum VoiceSamples {
    public static let resourceExtension: String = "mp3"

    public static func resourceName(_ key: VoiceSampleKey) -> String {
        "voice-\(key.voiceId)-\(key.language.rawValue)"
    }

    public static func previewURL(socket: URL, _ key: VoiceSampleKey) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        let language: String = key.language == .en ? "?lang=en" : ""
        return URL(string: "\(base.absoluteString)/voices/\(FileEndpoint.encodeComponent(key.voiceId))/preview\(language)")
    }

    public static func source(_ key: VoiceSampleKey, socket: URL?, bundled: (String) -> URL?) -> VoiceSampleSource? {
        if let file = bundled(resourceName(key)) { return .bundled(file) }
        guard let socket, let url = previewURL(socket: socket, key) else { return nil }
        return .server(url)
    }

    public static func genderLabel(_ gender: String) -> String {
        switch gender {
        case "female": return "Female"
        case "male": return "Male"
        default: return "Neutral"
        }
    }

    public static func playbackRate(_ speechRate: Double) -> Float {
        Float(SpeechRate.clamp(speechRate))
    }
}

public enum VoiceSampleTrouble: Error, Equatable, Sendable {
    case noFile
    case server(String)
    case unreadable(String)
    case refused(prepared: Bool)
    case stuck(at: TimeInterval)
    case call(String)

    public var text: String {
        switch self {
        case .noFile: return "no file in the app and no server address"
        case .server(let answer): return "the server did not send the sample: \(answer)"
        case .unreadable(let error): return "the sample cannot be read: \(error)"
        case .refused(let prepared): return prepared ? "the player refused to play" : "the player refused to prepare"
        case .stuck(let seconds): return "the player says it plays but has stood still for \(Int(VoiceSampleWatch.patience)) s at \(String(format: "%.2f", seconds)) s"
        case .call(let call): return "play is off during a call: \(call)"
        }
    }
}

public enum VoiceSampleRetry: Equatable, Sendable {
    case inUse(String)
    case helped(reset: String)
    case failed(VoiceSampleTrouble, reset: String)

    public var text: String {
        switch self {
        case .inUse(let use): return "not tried again: the session is in use (\(use))"
        case .helped(let reset): return "a second try after a session reset (\(reset)) started"
        case .failed(let trouble, let reset): return "a second try after a session reset (\(reset)) failed too: \(trouble.text)"
        }
    }
}

public struct VoiceSampleWatch: Equatable, Sendable {
    public static let patience: TimeInterval = 3

    private var position: TimeInterval = 0
    private var movedAt: TimeInterval

    public init(now: TimeInterval) {
        movedAt = now
    }

    public mutating func stuck(at position: TimeInterval, now: TimeInterval) -> Bool {
        if position > self.position {
            self.position = position
            movedAt = now
            return false
        }
        return now - movedAt >= VoiceSampleWatch.patience
    }
}

public struct VoiceChoice: Equatable, Sendable {
    public static let confirmWindow: TimeInterval = 6
    public static let failed: String = "The voice didn’t change. Try again."
    public static let offline: String = "No connection to the server"

    public private(set) var pending: String?
    public private(set) var deadline: Date?

    public init() {}

    public func selected(current: String?) -> String? {
        pending ?? current
    }

    public mutating func choose(_ voiceId: String, current: String?, now: Date) -> Bool {
        if voiceId == selected(current: current) { return false }
        if voiceId == current {
            clear()
            return false
        }
        pending = voiceId
        deadline = now.addingTimeInterval(VoiceChoice.confirmWindow)
        return true
    }

    public mutating func notSent() {
        clear()
    }

    public mutating func restart(at now: Date) {
        if pending != nil { deadline = now.addingTimeInterval(VoiceChoice.confirmWindow) }
    }

    public mutating func confirm(current: String?) {
        if let pending, pending == current { clear() }
    }

    public mutating func expire(now: Date) -> Bool {
        guard pending != nil, let deadline, now >= deadline else { return false }
        clear()
        return true
    }

    private mutating func clear() {
        pending = nil
        deadline = nil
    }
}
