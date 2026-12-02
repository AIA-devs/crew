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

    public static let ringbackSeconds: Double = 1.0
    public static let ringbackPauseSeconds: Double = 2.0
    public static let pickupAt: Double = 1.15
    public static let ringbackHz: Double = 425
    public static let clickSeconds: Double = 0.06

    public static func ringbackCycle(sampleRate: Int = 24000) -> [Float] {
        let rate = Double(sampleRate)
        let volume = 0.12
        let fadeIn = 0.03
        let fadeOut = 0.04
        var out = [Float](repeating: 0, count: Int(((ringbackSeconds + ringbackPauseSeconds) * rate).rounded()))
        let toneCount = Int(ringbackSeconds * rate)
        for index in 0..<toneCount {
            let t = Double(index) / rate
            let envelope: Double
            if t < fadeIn {
                envelope = exponential(from: 0.0001, to: volume, progress: t / fadeIn)
            } else if t < ringbackSeconds - fadeOut {
                envelope = volume
            } else {
                envelope = exponential(from: volume, to: 0.0001, progress: (t - (ringbackSeconds - fadeOut)) / fadeOut)
            }
            let wave: Double = sin(2 * Double.pi * ringbackHz * t)
            out[index] = Float(wave * envelope)
        }
        return out
    }

    public static func pickUpClick(sampleRate: Int = 24000) -> [Float] {
        let rate = Double(sampleRate)
        let clickCount = Int((clickSeconds * rate).rounded())
        var out = [Float](repeating: 0, count: clickCount)
        var seed: UInt32 = 0x2545_F491
        for index in 0..<clickCount {
            let t = Double(index) / rate
            let decay: Double = exp(-t * 90)
            seed = seed &* 1_664_525 &+ 1_013_904_223
            let noise: Double = Double(seed) / Double(UInt32.max) * 2 - 1
            let ping: Double = sin(2 * Double.pi * 1400 * t)
            let value: Double = (noise * 0.35 + ping * 0.15) * decay
            out[index] = Float(value)
        }
        return out
    }

    public static func cue(_ cue: ThinkingCue, sampleRate: Int = 24000) -> [Float] {
        let rate = Double(sampleRate)
        let attack = 0.008
        var out = [Float](repeating: 0, count: Int((cue.seconds * rate).rounded()))
        for note in cue.notes {
            let first = Int((note.at * rate).rounded())
            let count = Int((note.seconds * rate).rounded())
            for offset in 0..<count where first + offset < out.count {
                let t = Double(offset) / rate
                let envelope: Double
                if t < attack {
                    envelope = exponential(from: 0.0001, to: note.level, progress: t / attack)
                } else {
                    envelope = exponential(from: note.level, to: 0.0001, progress: (t - attack) / (note.seconds - attack))
                }
                out[first + offset] += Float(sin(2 * Double.pi * note.hz * t) * envelope)
            }
        }
        return out
    }

    private static func exponential(from start: Double, to end: Double, progress: Double) -> Double {
        start * pow(end / start, min(1, max(0, progress)))
    }
}
