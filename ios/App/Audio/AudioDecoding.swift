import AVFoundation
import CrewKit
import Foundation

enum AudioDecoding {
    static let playbackFormat: AVAudioFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!

    static func buffer(_ data: Data, mime: String, format: AVAudioFormat = playbackFormat) -> AVAudioPCMBuffer? {
        if let pcm = Wav.decode(data) {
            return buffer(pcm, format: format)
        }
        return decodeFile(data, mime: mime, format: format)
    }

    static func buffer(_ pcm: PCMAudio, format: AVAudioFormat = playbackFormat) -> AVAudioPCMBuffer? {
        let target = Int(format.sampleRate)
        let samples = pcm.sampleRate == target ? pcm.samples : Resampler.linear(pcm.samples, from: pcm.sampleRate, to: target)
        return make(samples, format: format)
    }

    static func make(_ samples: [Float], format: AVAudioFormat = playbackFormat) -> AVAudioPCMBuffer? {
        guard !samples.isEmpty, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)), let channels = buffer.floatChannelData else { return nil }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        let channelCount = Int(format.channelCount)
        samples.withUnsafeBufferPointer { source in
            guard let base = source.baseAddress else { return }
            for channel in 0..<channelCount {
                channels[channel].update(from: base, count: samples.count)
            }
        }
        return buffer
    }

    static func decodeFile(_ data: Data, mime: String, format: AVAudioFormat = playbackFormat) -> AVAudioPCMBuffer? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("crew-\(UUID().uuidString).\(fileExtension(mime))")
        defer { try? FileManager.default.removeItem(at: url) }
        do {
            try data.write(to: url)
            let file = try AVAudioFile(forReading: url)
            let frames = AVAudioFrameCount(file.length)
            guard frames > 0, let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else { return nil }
            try file.read(into: input)
            guard input.frameLength > 0 else { return nil }
            return convert(input, to: format) ?? fallback(input, format: format)
        } catch {
            return nil
        }
    }

    static func fileExtension(_ mime: String) -> String {
        let base = mime.lowercased()
        if base.contains("wav") { return "wav" }
        if base.contains("mp4") || base.contains("m4a") || base.contains("aac") { return "m4a" }
        return "mp3"
    }

    private final class Feed {
        var done: Bool = false
    }

    static func convert(_ input: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        if input.format == format { return input }
        guard let converter = AVAudioConverter(from: input.format, to: format) else { return nil }
        let ratio = format.sampleRate / input.format.sampleRate
        let capacity = AVAudioFrameCount(Double(input.frameLength) * ratio) + 4096
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        let feed = Feed()
        var failure: NSError?
        let status = converter.convert(to: output, error: &failure) { _, inputStatus in
            if feed.done {
                inputStatus.pointee = .endOfStream
                return nil
            }
            feed.done = true
            inputStatus.pointee = .haveData
            return input
        }
        guard status != .error, failure == nil, output.frameLength > 0 else { return nil }
        return output
    }

    static func fallback(_ input: AVAudioPCMBuffer, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard let channels = input.floatChannelData else { return nil }
        let count = Int(input.frameLength)
        let samples = Array(UnsafeBufferPointer(start: UnsafePointer(channels[0]), count: count))
        return buffer(PCMAudio(sampleRate: Int(input.format.sampleRate), samples: samples), format: format)
    }
}
