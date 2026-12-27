import Foundation

public enum AudioLevel {
    public static func frameDb(_ frame: [Float]) -> Double {
        var sum: Double = 0
        for sample in frame {
            let value = Double(sample)
            sum += value * value
        }
        return 10 * log10(sum / Double(max(1, frame.count)) + 1e-12)
    }

    public static func rms(_ samples: [Float]) -> Double {
        var sum: Double = 0
        for sample in samples {
            let value = Double(sample)
            sum += value * value
        }
        return (sum / Double(max(1, samples.count))).squareRoot()
    }

    public static func micLevel(_ frame: [Float]) -> Double {
        min(1, (rms(frame) * 4).squareRoot())
    }

    public static func playbackLevel(rms: Double) -> Double {
        let db = 20 * log10(rms + 1e-9)
        return max(0, min(1, (db + 55) / 40))
    }
}

public final class EnergyDetector {
    static let windowFrames: Int = Int((1500 / SpeechAudio.frameMs).rounded())
    static let riseDbPerFrame: Double = 0.25
    static let quietFloorDb: Double = -60
    static let playingFloorDb: Double = -50
    static let offsetDb: Double = 2
    static let spanDb: Double = 20
    static let smoothFrames: Int = 5
    static let digitalSilenceDb: Double = -90
    static let startDb: Double = 12
    static let startWhilePlayingDb: Double = 18

    private var history: [Double] = [Double](repeating: 0, count: EnergyDetector.windowFrames)
    private var filled: Int = 0
    private var next: Int = 0
    private var floor: Double? = nil
    private var scores: [Double] = [Double](repeating: 0, count: EnergyDetector.smoothFrames)
    private var scored: Int = 0

    public init() {}

    public var floorDb: Double {
        floor ?? EnergyDetector.quietFloorDb
    }

    private func track(_ db: Double) {
        history[next] = db
        next = (next + 1) % EnergyDetector.windowFrames
        if filled < EnergyDetector.windowFrames { filled += 1 }
        var lowest = Double.infinity
        for index in 0..<filled {
            lowest = min(lowest, history[index])
        }
        if let current = floor, lowest >= current {
            floor = min(lowest, current + EnergyDetector.riseDbPerFrame)
        } else {
            floor = lowest
        }
        floor = max(floor ?? lowest, EnergyDetector.quietFloorDb)
    }

    static func aboveFloorDb(playing: Bool) -> Double {
        playing ? startWhilePlayingDb : startDb
    }

    public func speechDb(playing: Bool) -> Double {
        (playing ? max(floorDb, EnergyDetector.playingFloorDb) : floorDb) + EnergyDetector.aboveFloorDb(playing: playing)
    }

    public func process(_ frame: [Float], playing: Bool) -> Double {
        process(db: AudioLevel.frameDb(frame), playing: playing)
    }

    public func process(db: Double, playing: Bool, barDb: Double = -.infinity) -> Double {
        if db > EnergyDetector.digitalSilenceDb { track(db) }
        let floor = max(speechDb(playing: playing), barDb) - EnergyDetector.aboveFloorDb(playing: playing)
        scores[scored % EnergyDetector.smoothFrames] = min(1, max(0, (db - floor - EnergyDetector.offsetDb) / EnergyDetector.spanDb))
        scored += 1
        return scores.reduce(0, +) / Double(EnergyDetector.smoothFrames)
    }
}
