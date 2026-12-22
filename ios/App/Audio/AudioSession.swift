import AVFoundation
import CrewKit
import Foundation
import UIKit

enum MicPermission {
    case granted
    case denied
    case undetermined

    static var current: MicPermission {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return .granted
        case .denied: return .denied
        default: return .undetermined
        }
    }

    static func request() async -> Bool {
        switch current {
        case .granted: return true
        case .denied: return false
        case .undetermined: return await AVAudioApplication.requestRecordPermission()
        }
    }

    @MainActor
    static func openSettings() {
        #if targetEnvironment(macCatalyst)
        let address: String = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        #else
        let address: String = UIApplication.openSettingsURLString
        #endif
        guard let url = URL(string: address) else { return }
        UIApplication.shared.open(url)
    }
}

enum AudioSessionUse {
    case call
    case recording
    case tone
    case playback
}

struct AudioSessionFailure: Error {
    let step: String
    let error: Error
}

@MainActor
enum AudioSession {
    private(set) static var use: AudioSessionUse?

    static func callOptions(speaker: Bool) -> AVAudioSession.CategoryOptions {
        let bluetooth: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        return speaker ? bluetooth.union(.defaultToSpeaker) : bluetooth
    }

    @discardableResult
    static func activate(_ use: AudioSessionUse, speaker: Bool = true) throws -> [String] {
        let session = AVAudioSession.sharedInstance()
        var notes: [String] = []
        switch use {
        case .call:
            let options = callOptions(speaker: speaker)
            let sameCategory: Bool = session.category == .playAndRecord
            let sameMode: Bool = session.mode == .voiceChat
            let sameOptions: Bool = session.categoryOptions == options
            if !(sameCategory && sameMode && sameOptions) {
                do {
                    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
                } catch {
                    notes.append("category opts=\(options.rawValue) \(AudioDiag.error(error))")
                    let fallback: AVAudioSession.CategoryOptions = speaker ? [.defaultToSpeaker, .allowBluetoothHFP] : [.allowBluetoothHFP]
                    do {
                        try session.setCategory(.playAndRecord, mode: .voiceChat, options: fallback)
                    } catch {
                        throw AudioSessionFailure(step: "category", error: error)
                    }
                }
            }
            if abs(session.preferredIOBufferDuration - 0.02) > 0.001 {
                do {
                    try session.setPreferredIOBufferDuration(0.02)
                } catch {
                    notes.append("io-buffer \(AudioDiag.error(error))")
                }
            }
        case .recording:
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        case .tone:
            try session.setCategory(.soloAmbient, mode: .default, options: [])
        case .playback:
            try session.setCategory(.playback, mode: .default, options: [])
        }
        do {
            try session.setActive(true)
        } catch {
            throw AudioSessionFailure(step: "active", error: error)
        }
        self.use = use
        return notes
    }

    static func prepareCall(speaker: Bool = true) -> String? {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: callOptions(speaker: speaker))
            return nil
        } catch {
            return AudioDiag.error(error)
        }
    }

    static func reactivate() throws {
        do {
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            throw AudioSessionFailure(step: "reactivate", error: error)
        }
    }

    static func deactivate(_ use: AudioSessionUse) {
        guard self.use == use else { return }
        self.use = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    static func reset() -> String {
        use = nil
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            return "off"
        } catch {
            return AudioDiag.error(error)
        }
    }

    static var routeDescription: String {
        let route = AVAudioSession.sharedInstance().currentRoute
        let inputs = route.inputs.map { "\($0.portType.rawValue):\($0.portName)" }.joined(separator: ",")
        let outputs = route.outputs.map { "\($0.portType.rawValue):\($0.portName)" }.joined(separator: ",")
        return "in=\(inputs.isEmpty ? "-" : inputs) out=\(outputs.isEmpty ? "-" : outputs)"
    }
}

enum AudioDiag {
    static func nsError(_ error: Error) -> NSError {
        if let failure = error as? AudioSessionFailure {
            return failure.error as NSError
        }
        return error as NSError
    }

    static func error(_ error: Error) -> String {
        let ns = nsError(error)
        let code: String = AudioFailure.describe(domain: ns.domain, code: ns.code)
        if let failure = error as? AudioSessionFailure {
            return "step=\(failure.step) err=\(code)"
        }
        return "err=\(code)"
    }

    static func problem(_ error: Error) -> MicProblem {
        AudioFailure.problem(code: nsError(error).code)
    }

    static func format(_ format: AVAudioFormat) -> String {
        "\(Int(format.sampleRate))x\(format.channelCount)"
    }

    static func same(_ format: AVAudioFormat, _ other: AVAudioFormat?) -> Bool {
        guard let other else { return false }
        return format.sampleRate == other.sampleRate && format.channelCount == other.channelCount
    }

    @MainActor
    static var session: String {
        let session = AVAudioSession.sharedInstance()
        let category: String = session.category.rawValue.replacingOccurrences(of: "AVAudioSessionCategory", with: "")
        let mode: String = session.mode.rawValue.replacingOccurrences(of: "AVAudioSessionMode", with: "")
        let rate: Int = Int(session.sampleRate)
        let io: Int = Int((session.ioBufferDuration * 1000).rounded())
        let channels: String = "\(session.inputNumberOfChannels)/\(session.outputNumberOfChannels)"
        return "cat=\(category) mode=\(mode) opts=\(session.categoryOptions.rawValue) hw=\(rate) io=\(io)ms ch=\(channels) other=\(session.isOtherAudioPlaying)"
    }

    @MainActor
    static var appActive: Bool {
        UIApplication.shared.applicationState == .active
    }

    @MainActor
    static var appState: String {
        switch UIApplication.shared.applicationState {
        case .active: return "active"
        case .inactive: return "inactive"
        case .background: return "background"
        @unknown default: return "unknown"
        }
    }
}
