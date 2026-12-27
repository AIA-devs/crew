import Foundation

struct HearingReport {
    static let seconds: Int = 15
    static let frames: Int = 469
    static let soundFrames: Int = 8
    static let gapFrames: Int = 10

    private struct Sound {
        var frames: Int = 0
        var db: Double = 0
        var probability: Double = 0
        var gap: Int = 0
    }

    private var frames: Int = 0
    private var noisyFrames: Int = 0
    private var held: Int = 0
    private var heldFrames: Int = 0
    private var loudest: Sound?
    private var sound = Sound()
    private var before: [Int] = [0, 0, 0]

    mutating func note(db: Double, probability: Double, heldBack: Bool, noisy: Bool) {
        frames += 1
        if noisy { noisyFrames += 1 }
        guard heldBack else {
            sound.gap += 1
            if sound.gap > HearingReport.gapFrames { closeSound() }
            return
        }
        sound.gap = 0
        sound.frames += 1
        sound.db += db
        sound.probability += probability
    }

    mutating func take(starts: Int, utterances: Int, misfires: Int) -> String? {
        guard frames >= HearingReport.frames else { return nil }
        closeSound()
        let now = [starts, utterances, misfires]
        let news = zip(now, before).map { $0 - $1 }
        let quiet = held == 0 && news.allSatisfy { $0 == 0 }
        var parts = ["seconds=\(HearingReport.seconds)", "starts=\(news[0])", "utterances=\(news[1])", "misfires=\(news[2])", "held=\(held)"]
        if let loudest {
            parts.append(String(format: "heldSeconds=%.1f heldDb=%.0f heldSpeech=%.2f", Double(heldFrames) * SpeechAudio.frameMs / 1000, loudest.db / Double(loudest.frames), loudest.probability / Double(loudest.frames)))
        }
        parts.append(String(format: "noisy=%.2f", Double(noisyFrames) / Double(frames)))
        before = now
        frames = 0
        noisyFrames = 0
        held = 0
        heldFrames = 0
        loudest = nil
        return quiet ? nil : parts.joined(separator: " ")
    }

    private mutating func closeSound() {
        if sound.frames >= HearingReport.soundFrames {
            held += 1
            heldFrames += sound.frames
            if loudest.map({ sound.db / Double(sound.frames) > $0.db / Double($0.frames) }) ?? true { loudest = sound }
        }
        sound = Sound()
    }
}
