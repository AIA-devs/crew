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
    @ObservationIgnored private var sessionNote: String = "not asked"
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
        let mine: Int = token
        self.key = key
        guard let source = VoiceSamples.source(key, socket: socket, bundled: bundled) else {
            fail(.noFile)
            return
        }
        switch source {
        case .bundled(let file):
            start(rate: rate, token: mine) { try AVAudioPlayer(contentsOf: file) }
        case .server(let url):
            phase = .loading
            task = Task { [weak self] in
                var request = URLRequest(url: url)
                request.timeoutInterval = 20
                let answer: Result<(Data, URLResponse), Error>
                do {
                    answer = .success(try await URLSession.shared.data(for: request))
                } catch {
                    answer = .failure(error)
                }
                guard let self, self.token == mine else { return }
                switch answer {
                case .failure(let error):
                    self.fail(.server(AudioDiag.error(error)))
                case .success(let (data, response)):
                    let status: Int = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard status == 200 else {
                        self.fail(.server("status \(status)"))
                        return
                    }
                    self.start(rate: rate, token: mine) { try AVAudioPlayer(data: data, fileTypeHint: AVFileType.mp3.rawValue) }
                }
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

    func report(_ trouble: VoiceSampleTrouble) {
        log(trouble, retry: nil, state: state)
    }

    private var state: String {
        "session \(sessionNote) · \(AppHealth.shared.age) · app \(AudioDiag.appState) \(AudioDiag.session) \(AudioSession.routeDescription)"
    }

    private func log(_ trouble: VoiceSampleTrouble, retry: VoiceSampleRetry?, state: String) {
        let sample: String = key.map { "\($0.voiceId) \($0.language.rawValue)" } ?? "-"
        let parts: [String?] = [trouble.text, retry?.text, "sample \(sample)", state]
        AppHealth.shared.log("voice-sample", parts.compactMap { $0 }.joined(separator: " · "))
    }

    private func fail(_ trouble: VoiceSampleTrouble) {
        report(trouble)
        giveUp()
    }

    private func giveUp() {
        stop()
        failures += 1
    }

    private func start(rate: Double, token mine: Int, open: () throws -> AVAudioPlayer) {
        switch attempt(rate: rate, open: open) {
        case .success(let player):
            follow(player, token: mine)
        case .failure(let trouble):
            let before: String = state
            if !holdsSession, let use = AudioSession.use {
                log(trouble, retry: .inUse("\(use)"), state: before)
                giveUp()
                return
            }
            holdsSession = false
            let reset: String = AudioSession.reset()
            switch attempt(rate: rate, open: open) {
            case .success(let player):
                log(trouble, retry: .helped(reset: reset), state: before)
                follow(player, token: mine)
            case .failure(let again):
                log(trouble, retry: .failed(again, reset: reset), state: before)
                giveUp()
            }
        }
    }

    private func attempt(rate: Double, open: () throws -> AVAudioPlayer) -> Result<AVAudioPlayer, VoiceSampleTrouble> {
        takeSession()
        let player: AVAudioPlayer
        do {
            player = try open()
        } catch {
            return .failure(.unreadable(AudioDiag.error(error)))
        }
        player.enableRate = true
        player.rate = VoiceSamples.playbackRate(rate)
        let prepared: Bool = player.prepareToPlay()
        guard prepared, player.play() else { return .failure(.refused(prepared: prepared)) }
        return .success(player)
    }

    private func follow(_ player: AVAudioPlayer, token mine: Int) {
        self.player = player
        phase = .playing
        task = Task { [weak self] in
            var watch: VoiceSampleWatch? = VoiceSampleWatch(now: ProcessInfo.processInfo.systemUptime)
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 150_000_000)
                guard let self, self.token == mine else { return }
                guard let player = self.player, player.isPlaying else {
                    self.stop()
                    return
                }
                if watch?.stuck(at: player.currentTime, now: ProcessInfo.processInfo.systemUptime) == true {
                    watch = nil
                    self.report(.stuck(at: player.currentTime))
                }
            }
        }
    }

    private func takeSession() {
        guard !holdsSession else { return }
        if let use = AudioSession.use {
            sessionNote = "left to \(use)"
            return
        }
        do {
            try AudioSession.activate(.playback)
            holdsSession = true
            sessionNote = "active"
        } catch {
            sessionNote = AudioDiag.error(error)
        }
    }

    private func releaseSession() {
        sessionNote = "not asked"
        guard holdsSession else { return }
        holdsSession = false
        AudioSession.deactivate(.playback)
    }
}
