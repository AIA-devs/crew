import Foundation

public enum MicState: String, Hashable, Sendable {
    case starting
    case on
    case error
}

public enum MicProblem: String, Hashable, Sendable {
    case denied
    case noAudio
    case interrupted
    case unavailable

    public var title: String {
        switch self {
        case .denied: return "No microphone access"
        case .noAudio: return "The microphone gives no sound"
        case .interrupted: return "Audio was interrupted"
        case .unavailable: return "The microphone is unavailable"
        }
    }

    public func body(agentName: String) -> String {
        switch self {
        case .denied: return "Turn it on in Settings → Crew → Microphone"
        case .noAudio: return "Check it isn’t muted. Until then \(agentName) can’t hear you."
        case .interrupted: return "Another call or app took the audio. Until then \(agentName) can’t hear you."
        case .unavailable: return "Until then \(agentName) can’t hear you."
        }
    }

    public var opensSettings: Bool { self == .denied }
}

public struct CallSession: Hashable, Sendable {
    public var agentId: String
    public var callId: String?
    public var muted: Bool
    public var mic: MicState
    public var micProblem: MicProblem?
    public var micNote: String?
    public var since: Date
    public var queued: Int
    public var unspoken: [Int]
    public var speaking: Bool
    public var ringing: Bool
    public var transfer: CallTransfer?
    public var moving: Bool
    public var legs: [String]
    public var room: [RoomSeat]?
    public var firstAt: Date?
    public var joining: Date?

    public init(agentId: String, callId: String?, since: Date) {
        self.agentId = agentId
        self.callId = callId
        self.muted = false
        self.mic = .starting
        self.micProblem = nil
        self.micNote = nil
        self.since = since
        self.queued = 0
        self.unspoken = []
        self.speaking = false
        self.ringing = false
        self.transfer = nil
        self.moving = false
        self.legs = []
        self.room = nil
        self.firstAt = nil
        self.joining = nil
    }
}

public enum CallEffect: Hashable, Sendable {
    case send(ClientFrame, Data?)
    case sendVoice(agentId: String, mime: String, data: Data)
    case openMic(token: Int)
    case closeMic
    case setMuted(Bool)
    case stopPlayback
    case duck(Bool)
    case startRingback
    case pickUp
    case stopRingback
    case play(CallAudioHeader, Data, greeting: Bool)
    case toast(String)
    case endTone
    case playCue(ThinkingCue)
    case nextLeg
    case switchServer(CallServerSwitch)
    case returnHome
    case awaitDeparture(Date)
    case arrived(URL)
    case clearToast(String)
}

public enum CallStagePhase: String, Hashable, Sendable {
    case offline
    case connecting
    case joining
    case listening
    case thinking
    case speaking
    case muted
    case noMicrophone

    public var label: String {
        switch self {
        case .offline: return "offline"
        case .connecting: return "connecting…"
        case .joining: return "joining…"
        case .listening: return "listening"
        case .thinking: return "thinking"
        case .speaking: return "speaking"
        case .muted: return "muted"
        case .noMicrophone: return "no microphone"
        }
    }

    public static func of(_ session: CallSession, phase: CallPhase?, offline: Bool) -> CallStagePhase {
        if session.moving || session.joining != nil {
            if session.mic == .error { return .noMicrophone }
            if session.muted { return .muted }
            if session.moving || !offline { return .joining }
        }
        if offline { return .offline }
        if session.callId == nil || session.ringing { return .connecting }
        if session.mic == .error { return .noMicrophone }
        let agent: CallStagePhase
        if session.speaking {
            agent = .speaking
        } else if phase == .thinking {
            agent = .thinking
        } else if phase == .speaking {
            agent = .speaking
        } else {
            agent = .listening
        }
        if session.muted && agent == .listening { return .muted }
        return agent
    }

    public static func subtitle(_ session: CallSession) -> String {
        if session.micProblem != nil { return "" }
        if session.mic == .starting { return session.micNote ?? "Turning on the microphone…" }
        if session.muted { return "Your microphone is off" }
        return ""
    }
}
