import Foundation

public enum Tones {
    public static let ringtoneCycleSeconds: Double = 2.6

    public static func ringtone(sampleRate: Int = 24000) -> [Float] {
        let notes: [(hz: Double, at: Double)] = [(659.25, 0), (830.61, 0.2), (659.25, 0.55), (830.61, 0.75)]
        let noteSeconds = 0.32
        let volume = 0.18
        var out = [Float](repeating: 0, count: Int(ringtoneCycleSeconds * Double(sampleRate)))
        for note in notes {
            let first = Int(note.at * Double(sampleRate))
            let count = Int((noteSeconds + 0.05) * Double(sampleRate))
            for offset in 0..<count where first + offset < out.count {
                let t = Double(offset) / Double(sampleRate)
                let envelope: Double
                if t < 0.02 {
                    envelope = exponential(from: 0.0001, to: volume, progress: t / 0.02)
                } else if t < noteSeconds {
                    envelope = exponential(from: volume, to: 0.0001, progress: (t - 0.02) / (noteSeconds - 0.02))
                } else {
                    envelope = 0
                }
                let phase = 2 * Double.pi * note.hz * t
                let value = (sin(phase) + 0.25 * sin(2 * phase)) * envelope
                out[first + offset] += Float(value)
            }
        }
        return out
    }

    public static func endTone(sampleRate: Int = 24000) -> [Float] {
        let tones: [(hz: Double, at: Double)] = [(660, 0), (440, 0.2), (330, 0.4)]
        let level = 0.14
        var out = [Float](repeating: 0, count: Int(0.65 * Double(sampleRate)))
        for tone in tones {
            let first = Int(tone.at * Double(sampleRate))
            let count = Int(0.2 * Double(sampleRate))
            for offset in 0..<count where first + offset < out.count {
                let t = Double(offset) / Double(sampleRate)
                let envelope: Double
                if t < 0.02 {
                    envelope = level * t / 0.02
                } else if t < 0.14 {
                    envelope = level
                } else if t < 0.19 {
                    envelope = exponential(from: level, to: 0.0001, progress: (t - 0.14) / 0.05)
                } else {
                    envelope = 0
                }
                out[first + offset] += Float(sin(2 * Double.pi * tone.hz * t) * envelope)
            }
        }
        return out
    }

    private static func exponential(from start: Double, to end: Double, progress: Double) -> Double {
        start * pow(end / start, min(1, max(0, progress)))
    }
}
