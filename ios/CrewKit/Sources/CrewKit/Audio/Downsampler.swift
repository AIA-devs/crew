import Foundation

public enum SpeechAudio {
    public static let sampleRate: Int = 16000
    public static let frameSamples: Int = 512
    public static let frameMs: Double = Double(frameSamples) / Double(sampleRate) * 1000

    public static func frames(ms: Double) -> Int {
        Int((ms / frameMs).rounded(.down))
    }
}

public final class Downsampler {
    public let inputRate: Double
    private let ratio: Double
    private var position: Double = 0
    private var sum: Float = 0
    private var count: Int = 0
    private var last: Float = 0
    private var frame: [Float]
    private var filled: Int = 0

    public init(inputRate: Double) {
        self.inputRate = inputRate
        self.ratio = inputRate / Double(SpeechAudio.sampleRate)
        self.frame = [Float](repeating: 0, count: SpeechAudio.frameSamples)
    }

    public func push(_ input: [Float]) -> [[Float]] {
        input.withUnsafeBufferPointer { push($0) }
    }

    public func push(_ input: UnsafeBufferPointer<Float>) -> [[Float]] {
        var out: [[Float]] = []
        for sample in input {
            sum += sample
            count += 1
            position += 1
            while position >= ratio {
                if count > 0 {
                    last = sum / Float(count)
                    sum = 0
                    count = 0
                }
                position -= ratio
                frame[filled] = last
                filled += 1
                if filled == SpeechAudio.frameSamples {
                    out.append(frame)
                    filled = 0
                }
            }
        }
        return out
    }
}
