import AVFoundation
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
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }
}

enum AudioSessionUse {
    case call
    case recording
    case tone
}

@MainActor
enum AudioSession {
    private(set) static var use: AudioSessionUse?

    static func callOptions(speaker: Bool) -> AVAudioSession.CategoryOptions {
        let bluetooth: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        return speaker ? bluetooth.union(.defaultToSpeaker) : bluetooth
    }

    static func activate(_ use: AudioSessionUse, speaker: Bool = true) throws {
        let session = AVAudioSession.sharedInstance()
        switch use {
        case .call:
            do {
                try session.setCategory(.playAndRecord, mode: .voiceChat, options: callOptions(speaker: speaker))
            } catch {
                try session.setCategory(.playAndRecord, mode: .voiceChat, options: speaker ? [.defaultToSpeaker, .allowBluetoothHFP] : [.allowBluetoothHFP])
            }
            try? session.setPreferredIOBufferDuration(0.02)
        case .recording:
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        case .tone:
            try session.setCategory(.soloAmbient, mode: .default, options: [])
        }
        try session.setActive(true)
        self.use = use
    }

    static func deactivate(_ use: AudioSessionUse) {
        guard self.use == use else { return }
        self.use = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    static var routeDescription: String {
        let route = AVAudioSession.sharedInstance().currentRoute
        let inputs = route.inputs.map { "\($0.portType.rawValue):\($0.portName)" }.joined(separator: ",")
        let outputs = route.outputs.map { "\($0.portType.rawValue):\($0.portName)" }.joined(separator: ",")
        return "in=\(inputs.isEmpty ? "-" : inputs) out=\(outputs.isEmpty ? "-" : outputs)"
    }
}
