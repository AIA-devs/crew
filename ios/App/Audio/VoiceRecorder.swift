import AVFoundation
import CrewKit
import Foundation

enum VoiceRecorderError: Error {
    case denied
    case failed
}

@MainActor
final class VoiceRecorder {
    static let mime = "audio/mp4"

    private var recorder: AVAudioRecorder?
    private var url: URL?

    var isRecording: Bool { recorder?.isRecording ?? false }

    var duration: TimeInterval { recorder?.currentTime ?? 0 }

    func start() async throws {
        guard await MicPermission.request() else { throw VoiceRecorderError.denied }
        try AudioSession.activate(.recording)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 44100,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64000,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]
        let recorder = try AVAudioRecorder(url: url, settings: settings)
        recorder.isMeteringEnabled = true
        guard recorder.prepareToRecord(), recorder.record() else {
            AudioSession.deactivate(.recording)
            throw VoiceRecorderError.failed
        }
        self.recorder = recorder
        self.url = url
    }

    func level() -> Double {
        guard let recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        let db = Double(recorder.averagePower(forChannel: 0))
        return max(0, min(1, (db + 55) / 40))
    }

    func stop() -> Data? {
        guard let recorder, let url else { return nil }
        recorder.stop()
        self.recorder = nil
        self.url = nil
        AudioSession.deactivate(.recording)
        defer { try? FileManager.default.removeItem(at: url) }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { return nil }
        return data
    }

    func cancel() {
        guard let recorder else { return }
        recorder.stop()
        recorder.deleteRecording()
        self.recorder = nil
        url = nil
        AudioSession.deactivate(.recording)
    }
}
