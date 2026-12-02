import Foundation

public struct PCMAudio: Hashable, Sendable {
    public var sampleRate: Int
    public var samples: [Float]

    public init(sampleRate: Int, samples: [Float]) {
        self.sampleRate = sampleRate
        self.samples = samples
    }

    public var duration: TimeInterval {
        sampleRate > 0 ? Double(samples.count) / Double(sampleRate) : 0
    }
}

public enum Wav {
    public static let mime = "audio/wav"

    public static func encode(_ samples: [Float], sampleRate: Int = SpeechAudio.sampleRate) -> Data {
        var data = Data(capacity: 44 + samples.count * 2)
        data.append(contentsOf: Array("RIFF".utf8))
        append32(&data, UInt32(36 + samples.count * 2))
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8))
        append32(&data, 16)
        append16(&data, 1)
        append16(&data, 1)
        append32(&data, UInt32(sampleRate))
        append32(&data, UInt32(sampleRate * 2))
        append16(&data, 2)
        append16(&data, 16)
        data.append(contentsOf: Array("data".utf8))
        append32(&data, UInt32(samples.count * 2))
        data.append(pcm16(samples))
        return data
    }

    public static func pcm16(_ samples: [Float]) -> Data {
        var pcm = [UInt8](repeating: 0, count: samples.count * 2)
        for (index, sample) in samples.enumerated() {
            let clamped = max(-1, min(1, sample))
            let value = Int16(clamped < 0 ? (clamped * 32768).rounded(.towardZero) : (clamped * 32767).rounded(.towardZero))
            let bits = UInt16(bitPattern: value)
            pcm[index * 2] = UInt8(bits & 0xff)
            pcm[index * 2 + 1] = UInt8(bits >> 8)
        }
        return Data(pcm)
    }

    public struct Format: Hashable, Sendable {
        public var formatTag: Int
        public var channels: Int
        public var sampleRate: Int
        public var bitsPerSample: Int
    }

    public static func parse(_ data: Data) -> (format: Format, pcm: Data)? {
        let bytes = [UInt8](data)
        guard bytes.count >= 12, tag(bytes, 0) == "RIFF", tag(bytes, 8) == "WAVE" else { return nil }
        var format: Format?
        var pcm: Data?
        var at = 12
        while at + 8 <= bytes.count {
            let id = tag(bytes, at)
            let size = Int(read32(bytes, at + 4))
            let body = at + 8
            if id == "fmt ", body + 16 <= bytes.count {
                format = Format(
                    formatTag: Int(read16(bytes, body)),
                    channels: Int(read16(bytes, body + 2)),
                    sampleRate: Int(read32(bytes, body + 4)),
                    bitsPerSample: Int(read16(bytes, body + 14))
                )
            } else if id == "data" {
                let end = min(bytes.count, body + size)
                pcm = Data(bytes[body..<max(body, end)])
            }
            at = body + size + (size % 2)
        }
        guard let format, let pcm else { return nil }
        return (format, pcm)
    }

    public static func decode(_ data: Data) -> PCMAudio? {
        guard let (format, pcm) = parse(data), format.formatTag == 1, format.bitsPerSample == 16, format.channels >= 1, format.sampleRate > 0 else { return nil }
        let bytes = [UInt8](pcm)
        let frameBytes = 2 * format.channels
        let count = bytes.count / frameBytes
        var samples = [Float](repeating: 0, count: count)
        for index in 0..<count {
            var sum: Float = 0
            for channel in 0..<format.channels {
                let at = index * frameBytes + channel * 2
                let value = Int16(bitPattern: UInt16(bytes[at]) | (UInt16(bytes[at + 1]) << 8))
                sum += Float(value) / 32768
            }
            samples[index] = sum / Float(format.channels)
        }
        return PCMAudio(sampleRate: format.sampleRate, samples: samples)
    }

    public static func join(_ wavs: [Data], gapMs: Double = 400) -> Data? {
        if wavs.count == 1 { return wavs[0] }
        let parsed = wavs.compactMap { parse($0) }
        guard let first = parsed.first else { return nil }
        let reference = first.format
        let parts = parsed.filter { $0.format.sampleRate == reference.sampleRate && $0.format.channels == reference.channels && $0.format.bitsPerSample == reference.bitsPerSample }
        let align = reference.channels * reference.bitsPerSample / 8
        let gap = Int((Double(reference.sampleRate) * gapMs / 1000).rounded()) * align
        let total = parts.reduce(0) { $0 + $1.pcm.count } + gap * (parts.count - 1)
        var data = Data(capacity: 44 + total)
        data.append(contentsOf: Array("RIFF".utf8))
        append32(&data, UInt32(36 + total))
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8))
        append32(&data, 16)
        append16(&data, 1)
        append16(&data, UInt16(reference.channels))
        append32(&data, UInt32(reference.sampleRate))
        append32(&data, UInt32(reference.sampleRate * align))
        append16(&data, UInt16(align))
        append16(&data, UInt16(reference.bitsPerSample))
        data.append(contentsOf: Array("data".utf8))
        append32(&data, UInt32(total))
        for (index, part) in parts.enumerated() {
            if index > 0 { data.append(Data(count: gap)) }
            data.append(part.pcm)
        }
        return data
    }

    private static func tag(_ bytes: [UInt8], _ at: Int) -> String {
        guard at + 4 <= bytes.count else { return "" }
        return String(decoding: bytes[at..<at + 4], as: UTF8.self)
    }

    private static func read16(_ bytes: [UInt8], _ at: Int) -> UInt16 {
        UInt16(bytes[at]) | (UInt16(bytes[at + 1]) << 8)
    }

    private static func read32(_ bytes: [UInt8], _ at: Int) -> UInt32 {
        guard at + 4 <= bytes.count else { return 0 }
        return UInt32(bytes[at]) | (UInt32(bytes[at + 1]) << 8) | (UInt32(bytes[at + 2]) << 16) | (UInt32(bytes[at + 3]) << 24)
    }

    private static func append16(_ data: inout Data, _ value: UInt16) {
        data.append(UInt8(value & 0xff))
        data.append(UInt8(value >> 8))
    }

    private static func append32(_ data: inout Data, _ value: UInt32) {
        for shift in stride(from: 0, to: 32, by: 8) {
            data.append(UInt8((value >> UInt32(shift)) & 0xff))
        }
    }
}
