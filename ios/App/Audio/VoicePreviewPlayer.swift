import AVFoundation
import CrewKit
import Foundation

@MainActor
@Observable
final class VoicePreviewPlayer {
    enum Phase: Equatable {
        case loading
        case playing
    }

    private(set) var key: VoiceSampleKey?
    private(set) var phase: Phase?
    private(set) var failures: Int = 0

    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var holdsSession: Bool = false
    @ObservationIgnored private var token: Int = 0

    func phase(of key: VoiceSampleKey) -> Phase? {
        self.key == key ? phase : nil
    }

    func toggle(_ key: VoiceSampleKey, socket: URL?, rate: Double) {
        if self.key == key {
            stop()
            return
        }
        stop()
        let bundled: (String) -> URL? = { Bundle.main.url(forResource: $0, withExtension: VoiceSamples.resourceExtension) }
        guard let source = VoiceSamples.source(key, socket: socket, bundled: bundled) else {
            fail()
            return
        }
        let mine: Int = token
        self.key = key
        switch source {
        case .bundled(let file):
            start((try? AVAudioPlayer(contentsOf: file)), rate: rate, token: mine)
        case .server(let url):
            phase = .loading
            task = Task { [weak self] in
                var request = URLRequest(url: url)
                request.timeoutInterval = 20
                let answer: (Data, URLResponse)? = try? await URLSession.shared.data(for: request)
                guard let self, self.token == mine else { return }
                guard let answer, (answer.1 as? HTTPURLResponse)?.statusCode == 200 else {
                    self.fail()
                    return
                }
                self.start((try? AVAudioPlayer(data: answer.0, fileTypeHint: AVFileType.mp3.rawValue)), rate: rate, token: mine)
            }
        }
    }

    func stop() {
        token += 1
        task?.cancel()
        task = nil
        player?.stop()
        player = nil
        key = nil
        phase = nil
        releaseSession()
    }

    private func fail() {
        stop()
        failures += 1
    }

    private func start(_ player: AVAudioPlayer?, rate: Double, token mine: Int) {
        guard let player else {
            fail()
            return
        }
        takeSession()
        player.enableRate = true
        player.rate = VoiceSamples.playbackRate(rate)
        guard player.prepareToPlay(), player.play() else {
            fail()
            return
        }
        self.player = player
        phase = .playing
        task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 150_000_000)
                guard let self, self.token == mine else { return }
                if self.player?.isPlaying != true {
                    self.stop()
                    return
                }
            }
        }
    }

    private func takeSession() {
        guard !holdsSession, AudioSession.use == nil else { return }
        holdsSession = (try? AudioSession.activate(.playback)) != nil
    }

    private func releaseSession() {
        guard holdsSession else { return }
        holdsSession = false
        AudioSession.deactivate(.playback)
    }
}
