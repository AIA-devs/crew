import Foundation

public final class SileroModel {
    public static let frameSamples: Int = 512
    static let contextSamples: Int = 64
    static let windowSamples: Int = 256
    static let hopSamples: Int = 128
    static let bins: Int = 129
    static let steps: Int = 4
    static let hidden: Int = 128
    static let valueCount: Int = 309_633

    private struct Layer {
        let inputs: Int
        let outputs: Int
        let stride: Int
        let weights: [Float]
        let bias: [Float]
    }

    private let basis: [Float]
    private let layers: [Layer]
    private let gates: [Float]
    private let gatesBias: [Float]
    private let output: [Float]
    private let outputBias: Float
    private var context: [Float]
    private var h: [Float]
    private var c: [Float]

    public init?(_ data: Data) {
        guard data.count == SileroModel.valueCount * MemoryLayout<Float>.size else { return nil }
        let values: [Float] = data.withUnsafeBytes { raw in
            (0..<SileroModel.valueCount).map { index in
                Float(bitPattern: UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: index * 4, as: UInt32.self)))
            }
        }
        var at = 0
        func take(_ count: Int) -> [Float] {
            defer { at += count }
            return Array(values[at..<at + count])
        }
        func byInput(_ rows: Int, _ columns: Int) -> [Float] {
            let source = take(rows * columns)
            var out = [Float](repeating: 0, count: rows * columns)
            for row in 0..<rows {
                for column in 0..<columns { out[column * rows + row] = source[row * columns + column] }
            }
            return out
        }
        func layer(_ inputs: Int, _ outputs: Int, stride: Int) -> Layer {
            Layer(inputs: inputs, outputs: outputs, stride: stride, weights: byInput(outputs, inputs * 3), bias: take(outputs))
        }
        basis = byInput(SileroModel.bins * 2, SileroModel.windowSamples)
        layers = [layer(129, 128, stride: 1), layer(128, 64, stride: 2), layer(64, 64, stride: 2), layer(64, 128, stride: 1)]
        let fromInput = byInput(SileroModel.hidden * 4, SileroModel.hidden)
        let fromHidden = byInput(SileroModel.hidden * 4, SileroModel.hidden)
        gates = fromInput + fromHidden
        let inputBias = take(SileroModel.hidden * 4)
        let hiddenBias = take(SileroModel.hidden * 4)
        gatesBias = zip(inputBias, hiddenBias).map { $0 + $1 }
        output = take(SileroModel.hidden)
        outputBias = take(1)[0]
        context = [Float](repeating: 0, count: SileroModel.contextSamples)
        h = [Float](repeating: 0, count: SileroModel.hidden)
        c = [Float](repeating: 0, count: SileroModel.hidden)
    }

    public func reset() {
        context = [Float](repeating: 0, count: SileroModel.contextSamples)
        h = [Float](repeating: 0, count: SileroModel.hidden)
        c = [Float](repeating: 0, count: SileroModel.hidden)
    }

    public func process(_ frame: [Float]) -> Double {
        guard frame.count == SileroModel.frameSamples else { return 0 }
        var signal = context + frame
        context = Array(frame.suffix(SileroModel.contextSamples))
        let last = signal.count - 1
        for offset in 1...SileroModel.contextSamples { signal.append(signal[last - offset]) }
        var features = spectrum(signal)
        var steps = SileroModel.steps
        for layer in layers { (features, steps) = SileroModel.convolve(features, steps: steps, layer) }
        remember(features)
        var sum = outputBias
        for index in 0..<SileroModel.hidden where h[index] > 0 { sum += h[index] * output[index] }
        return Double(SileroModel.sigmoid(sum))
    }

    private func spectrum(_ signal: [Float]) -> [Float] {
        let bins = SileroModel.bins
        var out = [Float](repeating: 0, count: SileroModel.steps * bins)
        for step in 0..<SileroModel.steps {
            var parts = [Float](repeating: 0, count: bins * 2)
            for index in 0..<SileroModel.windowSamples {
                SileroModel.add(basis, at: index * bins * 2, times: signal[step * SileroModel.hopSamples + index], to: &parts)
            }
            for bin in 0..<bins {
                let real = parts[bin]
                let imaginary = parts[bin + bins]
                out[step * bins + bin] = (real * real + imaginary * imaginary).squareRoot()
            }
        }
        return out
    }

    private static func convolve(_ input: [Float], steps: Int, _ layer: Layer) -> ([Float], Int) {
        let count = (steps - 1) / layer.stride + 1
        var out: [Float] = []
        out.reserveCapacity(count * layer.outputs)
        for step in 0..<count {
            var sums = layer.bias
            for tap in 0..<3 {
                let from = step * layer.stride + tap - 1
                guard from >= 0, from < steps else { continue }
                for channel in 0..<layer.inputs {
                    let value = input[from * layer.inputs + channel]
                    if value != 0 { add(layer.weights, at: (channel * 3 + tap) * layer.outputs, times: value, to: &sums) }
                }
            }
            out.append(contentsOf: sums.map { max(0, $0) })
        }
        return (out, count)
    }

    private func remember(_ input: [Float]) {
        let size = SileroModel.hidden
        var sums = gatesBias
        for index in 0..<size {
            SileroModel.add(gates, at: index * size * 4, times: input[index], to: &sums)
            SileroModel.add(gates, at: (size + index) * size * 4, times: h[index], to: &sums)
        }
        for index in 0..<size {
            let keep = SileroModel.sigmoid(sums[size + index]) * c[index]
            c[index] = keep + SileroModel.sigmoid(sums[index]) * tanhf(sums[size * 2 + index])
            h[index] = SileroModel.sigmoid(sums[size * 3 + index]) * tanhf(c[index])
        }
    }

    private static func sigmoid(_ value: Float) -> Float {
        1 / (1 + expf(-value))
    }

    @inline(__always)
    private static func add(_ source: [Float], at start: Int, times factor: Float, to target: inout [Float]) {
        source.withUnsafeBufferPointer { from in
            target.withUnsafeMutableBufferPointer { to in
                let base = from.baseAddress! + start
                let sums = to.baseAddress!
                for index in 0..<to.count { sums[index] += factor * base[index] }
            }
        }
    }
}
