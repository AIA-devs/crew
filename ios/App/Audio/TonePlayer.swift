import AVFoundation
import AudioToolbox
import CrewKit
import Foundation

@MainActor
final class TonePlayer {
    static let shared = TonePlayer()

    private var ring: AVAudioPlayer?
    private var buzz: Task<Void, Never>?
    private var endPlayer: AVAudioPlayer?
    private lazy var ringData: Data = Wav.encode(Tones.ringtone(sampleRate: 24000), sampleRate: 24000)
    private lazy var endData: Data = Wav.encode(Tones.endTone(sampleRate: 24000), sampleRate: 24000)

    var isRinging: Bool { ring != nil }

    func startRingtone() {
        guard ring == nil else { return }
        _ = try? AudioSession.activate(.tone)
        let player = try? AVAudioPlayer(data: ringData, fileTypeHint: AVFileType.wav.rawValue)
        player?.numberOfLoops = -1
        player?.prepareToPlay()
        player?.play()
        ring = player
        buzz = Task {
            while !Task.isCancelled {
                AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
                try? await Task.sleep(nanoseconds: UInt64(Tones.ringtoneCycleSeconds * 1_000_000_000))
            }
        }
    }

    func stopRingtone() {
        buzz?.cancel()
        buzz = nil
        guard let ring else { return }
        ring.stop()
        self.ring = nil
        AudioSession.deactivate(.tone)
    }

    func vibrate() {
        #if !targetEnvironment(macCatalyst)
        AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        #endif
    }

    func playEndTone() {
        _ = try? AudioSession.activate(.tone)
        let player = try? AVAudioPlayer(data: endData, fileTypeHint: AVFileType.wav.rawValue)
        player?.prepareToPlay()
        player?.play()
        endPlayer = player
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 900_000_000)
            guard let self, self.endPlayer === player else { return }
            self.endPlayer = nil
            if self.ring == nil { AudioSession.deactivate(.tone) }
        }
    }
}
