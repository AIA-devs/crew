import Foundation

public struct PlaybackLevels: Hashable, Sendable {
    public static let window: TimeInterval = 0.01
    public static let keep: TimeInterval = 1

    private struct Clip: Hashable, Sendable {
        var start: TimeInterval
        var end: TimeInterval
        var step: TimeInterval
        var levels: [Double]
    }

    public private(set) var end: TimeInterval = -.infinity
    private var clips: [Clip] = []

    public init() {}

    var clipCount: Int { clips.count }

    public mutating func add(_ samples: [Float], sampleRate: Double, rate: Double, now: TimeInterval) {
        clips.removeAll { $0.end <= now - PlaybackLevels.keep }
        guard !samples.isEmpty, sampleRate > 0 else { return }
        let speed: Double = SpeechRate.clamp(rate)
        let size: Int = max(1, Int((sampleRate * PlaybackLevels.window).rounded()))
        var levels: [Double] = []
        levels.reserveCapacity(samples.count / size + 1)
        var index: Int = 0
        while index < samples.count {
            let upper: Int = min(samples.count, index + size)
            levels.append(AudioLevel.playbackLevel(rms: AudioLevel.rms(Array(samples[index..<upper]))))
            index = upper
        }
        let start: TimeInterval = max(now, end)
        end = start + Double(samples.count) / sampleRate / speed
        clips.append(Clip(start: start, end: end, step: Double(size) / sampleRate / speed, levels: levels))
    }

    public func level(at time: TimeInterval) -> Double {
        guard let clip = clips.last(where: { time >= $0.start && time < $0.end }) else { return 0 }
        let index: Int = Int((time - clip.start) / clip.step)
        return clip.levels[min(clip.levels.count - 1, max(0, index))]
    }

    public mutating func reset() {
        clips = []
        end = -.infinity
    }
}
