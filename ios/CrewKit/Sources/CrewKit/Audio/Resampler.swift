import Foundation

public enum Resampler {
    public static func linear(_ samples: [Float], from source: Int, to target: Int) -> [Float] {
        guard source > 0, target > 0, !samples.isEmpty else { return [] }
        if source == target { return samples }
        let count = Int((Double(samples.count) * Double(target) / Double(source)).rounded())
        let step = Double(source) / Double(target)
        let last = samples.count - 1
        var out = [Float](repeating: 0, count: count)
        for index in 0..<count {
            let position = Double(index) * step
            let base = min(Int(position), last)
            let fraction = Float(position - Double(base))
            let a = samples[base]
            let b = samples[min(base + 1, last)]
            out[index] = a + (b - a) * fraction
        }
        return out
    }
}
