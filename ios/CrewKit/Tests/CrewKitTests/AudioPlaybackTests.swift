import Foundation
import XCTest
@testable import CrewKit

final class AudioWavTests: XCTestCase {
    func testEncodesA16kHzMono16BitWav() throws {
        let data = Wav.encode([0, 1, -1, 0.5, 2, -2])
        XCTAssertEqual(data.count, 44 + 12)
        XCTAssertEqual(String(decoding: data.prefix(4), as: UTF8.self), "RIFF")
        let parsed = try XCTUnwrap(Wav.parse(data))
        XCTAssertEqual(parsed.format, Wav.Format(formatTag: 1, channels: 1, sampleRate: 16000, bitsPerSample: 16))
        let bytes = [UInt8](parsed.pcm)
        let values: [Int16] = stride(from: 0, to: bytes.count, by: 2).map { Int16(bitPattern: UInt16(bytes[$0]) | (UInt16(bytes[$0 + 1]) << 8)) }
        XCTAssertEqual(values, [0, 32767, -32768, 16383, 32767, -32768])
        let header = [UInt8](data.prefix(44))
        XCTAssertEqual(UInt32(header[24]) | UInt32(header[25]) << 8 | UInt32(header[26]) << 16, 16000)
        XCTAssertEqual(UInt32(header[28]) | UInt32(header[29]) << 8 | UInt32(header[30]) << 16, 32000)
    }

    func testStreamedAudioIsBare16BitLittleEndianPcm() {
        XCTAssertEqual([UInt8](Wav.pcm16([0, 1, -1, 0.5, 2, -2])), [0, 0, 0xff, 0x7f, 0x00, 0x80, 0xff, 0x3f, 0xff, 0x7f, 0x00, 0x80])
        XCTAssertEqual(Wav.encode([0.25, -0.25]).suffix(4), Wav.pcm16([0.25, -0.25]))
        XCTAssertEqual(Wav.pcm16([]), Data())
    }

    func testDecodesAServerChunkOf24kHzPcm() throws {
        let samples: [Float] = (0..<2400).map { Float(sin(Double($0) * 0.1) * 0.5) }
        let audio = try XCTUnwrap(Wav.decode(Wav.encode(samples, sampleRate: 24000)))
        XCTAssertEqual(audio.sampleRate, 24000)
        XCTAssertEqual(audio.samples.count, 2400)
        XCTAssertEqual(audio.duration, 0.1, accuracy: 1e-9)
        for (index, sample) in samples.enumerated() {
            XCTAssertEqual(audio.samples[index], sample, accuracy: 1.0 / 16000)
        }
    }

    func testRefusesWhatIsNotPcmWav() {
        XCTAssertNil(Wav.decode(Data("ID3\u{3}not a wav file at all, just some bytes".utf8)))
        XCTAssertNil(Wav.decode(Data()))
    }

    func testJoinsPhrasesWithAGap() throws {
        let one = Wav.encode([Float](repeating: 0.5, count: 1600))
        let two = Wav.encode([Float](repeating: -0.5, count: 800))
        XCTAssertEqual(Wav.join([one]), one)
        let joined = try XCTUnwrap(Wav.join([one, two]))
        let audio = try XCTUnwrap(Wav.decode(joined))
        XCTAssertEqual(audio.samples.count, 1600 + 6400 + 800)
        XCTAssertEqual(audio.samples[0], 0.5, accuracy: 0.001)
        XCTAssertEqual(audio.samples[1600 + 100], 0)
        XCTAssertEqual(audio.samples.last ?? 0, -0.5, accuracy: 0.001)
        XCTAssertNil(Wav.join([Data("junk".utf8), Data("more".utf8)]))
    }
}

final class AudioPlaybackQueueTests: XCTestCase {
    func testChunksPlayBackToBackInSeqOrder() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        let c = try XCTUnwrap(queue.enqueue(seq: 3, greeting: false))
        XCTAssertTrue(queue.busy)
        XCTAssertTrue(queue.loud)
        let first = queue.decoded(token: a, duration: 0.1, now: 10)
        XCTAssertEqual(first.map(\.seq), [1])
        XCTAssertEqual(first[0].at, 10.02, accuracy: 1e-9)
        XCTAssertEqual(queue.decoded(token: c, duration: 0.25, now: 10.01), [])
        let rest = queue.decoded(token: b, duration: 0.25, now: 10.02)
        XCTAssertEqual(rest.map(\.seq), [2, 3])
        XCTAssertEqual(rest[0].at, 10.12, accuracy: 1e-9)
        XCTAssertEqual(rest[1].at, 10.37, accuracy: 1e-9)
    }

    func testAFrameThatArrivesOutOfOrderIsPlacedBySeq() throws {
        var queue = PlaybackQueue()
        let late = try XCTUnwrap(queue.enqueue(seq: 5, greeting: false))
        let early = try XCTUnwrap(queue.enqueue(seq: 4, greeting: false))
        XCTAssertEqual(queue.decoded(token: late, duration: 0.2, now: 0), [])
        XCTAssertEqual(queue.decoded(token: early, duration: 0.2, now: 0).map(\.seq), [4, 5])
        XCTAssertNil(queue.enqueue(seq: 3, greeting: false))
        XCTAssertNotNil(queue.enqueue(seq: 5, greeting: false))
    }

    func testAChunkThatFailsToDecodeIsSkippedWithoutStallingTheRest() throws {
        var queue = PlaybackQueue()
        let bad = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        let good = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        XCTAssertEqual(queue.decoded(token: good, duration: 0.3, now: 0), [])
        XCTAssertEqual(queue.decoded(token: bad, duration: nil, now: 0).map(\.seq), [2])
    }

    func testAGapBetweenAnswersStartsTheNextOneNow() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        _ = queue.decoded(token: a, duration: 0.5, now: 0)
        queue.ended(token: a)
        XCTAssertFalse(queue.busy)
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        XCTAssertEqual(queue.decoded(token: b, duration: 0.5, now: 3).first?.at ?? 0, 3.02, accuracy: 1e-9)
    }

    func testStopAllDropsQueuedAndPlayingChunksAndLateDecodes() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        _ = queue.decoded(token: a, duration: 1, now: 0)
        XCTAssertEqual(queue.stopAll(), [a])
        XCTAssertFalse(queue.busy)
        XCTAssertEqual(queue.decoded(token: b, duration: 1, now: 0.1), [])
        let c = try XCTUnwrap(queue.enqueue(seq: 3, greeting: false))
        XCTAssertEqual(queue.decoded(token: c, duration: 1, now: 0.2).first?.at ?? 0, 0.22, accuracy: 1e-9)
    }

    func testTheGreetingSoundsButIsNotLoud() throws {
        var queue = PlaybackQueue()
        let greeting = try XCTUnwrap(queue.enqueue(seq: 0, greeting: true))
        XCTAssertTrue(queue.busy)
        XCTAssertFalse(queue.loud)
        _ = queue.decoded(token: greeting, duration: 1, now: 0)
        XCTAssertFalse(queue.loud)
        let answer = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        XCTAssertTrue(queue.loud)
        queue.ended(token: greeting)
        _ = queue.decoded(token: answer, duration: 1, now: 1)
        XCTAssertTrue(queue.loud)
        queue.ended(token: answer)
        XCTAssertFalse(queue.busy)
    }

    func testAtASpeechRateEachChunkTakesThatMuchLessTime() throws {
        var queue = PlaybackQueue()
        queue.rate = 1.5
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        let first = queue.decoded(token: a, duration: 0.3, now: 10)
        XCTAssertEqual(first[0].duration, 0.2, accuracy: 1e-9)
        let second = queue.decoded(token: b, duration: 0.6, now: 10)
        XCTAssertEqual(second[0].at, 10.22, accuracy: 1e-9)
        XCTAssertEqual(second[0].duration, 0.4, accuracy: 1e-9)
        queue.rate = 7
        let c = try XCTUnwrap(queue.enqueue(seq: 3, greeting: false))
        XCTAssertEqual(queue.decoded(token: c, duration: 1, now: 10).first?.duration ?? 0, 0.5, accuracy: 1e-9)
    }

    func testAHoldKeepsTheGreetingBackUntilItsEnd() throws {
        var queue = PlaybackQueue()
        queue.hold(until: 5 + 1.35)
        XCTAssertTrue(queue.isHeld(now: 5.5))
        let greeting = try XCTUnwrap(queue.enqueue(seq: 0, greeting: true))
        let start = try XCTUnwrap(queue.decoded(token: greeting, duration: 1, now: 5.1).first)
        XCTAssertEqual(start.at, 6.35, accuracy: 1e-9)
        XCTAssertTrue(queue.busy)
        XCTAssertFalse(queue.isHeld(now: 6.36))
        let next = try XCTUnwrap(queue.enqueue(seq: 1, greeting: true))
        XCTAssertEqual(queue.decoded(token: next, duration: 1, now: 5.2).first?.at ?? 0, 7.35, accuracy: 1e-9)
    }

    func testStoppingPlaybackCancelsTheHold() throws {
        var queue = PlaybackQueue()
        queue.hold(until: 1.35)
        queue.stopAll()
        XCTAssertFalse(queue.isHeld(now: 0.1))
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        XCTAssertEqual(queue.decoded(token: a, duration: 1, now: 0.1).first?.at ?? 0, 0.12, accuracy: 1e-9)
    }

    func testDuckingLowersTheAgentTo15PercentAndStoppingBringsItBack() {
        var queue = PlaybackQueue()
        XCTAssertEqual(queue.gain, 1)
        queue.duck(true)
        XCTAssertEqual(queue.gain, 0.15)
        queue.duck(false)
        XCTAssertEqual(queue.gain, 1)
        queue.duck(true)
        queue.stopAll()
        XCTAssertFalse(queue.ducked)
        XCTAssertEqual(queue.gain, 1)
    }

    func testAnEngineRestartKeepsEveryClipNotHeardYetAndResumesTheCutOneWhereItWas() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        let c = try XCTUnwrap(queue.enqueue(seq: 3, greeting: false))
        let late = try XCTUnwrap(queue.enqueue(seq: 5, greeting: false))
        XCTAssertEqual(queue.decoded(token: a, duration: 1, now: 10).count, 1)
        XCTAssertEqual(queue.decoded(token: b, duration: 1, now: 10).count, 1)
        XCTAssertEqual(queue.decoded(token: c, duration: 2, now: 10).count, 1)
        queue.scheduled(token: a, now: 10)
        queue.scheduled(token: b, now: 10.1)
        let resumes = queue.rearm(now: 11.75)
        XCTAssertEqual(resumes.map(\.from), [b, c])
        XCTAssertEqual(resumes.map(\.skip), [0.5, 0])
        XCTAssertEqual(Set(resumes.map(\.token)).intersection([a, b, c, late]), [])
        XCTAssertEqual(queue.playingTokens, resumes.map(\.token))
        XCTAssertTrue(queue.busy)
        XCTAssertTrue(queue.loud)
        XCTAssertEqual(queue.waiting, 1)
        queue.ended(token: b)
        XCTAssertEqual(queue.playingTokens, resumes.map(\.token))
        for resume in resumes {
            queue.scheduled(token: resume.token, now: 20)
        }
        let again = queue.rearm(now: 20.25 + 0.25)
        XCTAssertEqual(again.map(\.from), resumes.map(\.token))
        XCTAssertEqual(again.map(\.skip), [0.5, 0])
    }

    func testAClipThatWasHeardToItsEndIsNotPlayedAgainAndTheHoldSurvivesARestart() throws {
        var queue = PlaybackQueue()
        queue.rate = 2
        queue.hold(until: 30)
        let a = try XCTUnwrap(queue.enqueue(seq: 1, greeting: true))
        _ = queue.decoded(token: a, duration: 1, now: 10)
        queue.scheduled(token: a, now: 10)
        XCTAssertEqual(queue.rearm(now: 10.75), [])
        XCTAssertFalse(queue.busy)
        XCTAssertTrue(queue.isHeld(now: 29))
        let b = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        _ = queue.decoded(token: b, duration: 1, now: 11)
        let unscheduled = queue.rearm(now: 50)
        XCTAssertEqual(unscheduled.map(\.from), [b])
        XCTAssertEqual(unscheduled.map(\.skip), [0])
    }

    func testAResumedClipStartsWithAShortFadeIn() {
        let samples = [Float](repeating: 0.5, count: 2400)
        let whole = PlaybackQueue.Resume(token: 2, from: 1, skip: 0)
        XCTAssertEqual(whole.remainder(of: samples, sampleRate: 24000), samples)
        let half = PlaybackQueue.Resume(token: 2, from: 1, skip: 0.5)
        let rest = half.remainder(of: samples, sampleRate: 24000)
        XCTAssertEqual(rest.count, 1200)
        XCTAssertEqual(rest[0], 0)
        XCTAssertEqual(rest[120], 0.25, accuracy: 1e-6)
        XCTAssertEqual(rest[240], 0.5)
        XCTAssertEqual(rest.last, 0.5)
        XCTAssertEqual(PlaybackQueue.Resume(token: 2, from: 1, skip: 1).remainder(of: samples, sampleRate: 24000), [])
    }

    func testANewCallStartsItsSeqAgain() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 40, greeting: false))
        _ = queue.decoded(token: a, duration: 1, now: 0)
        queue.reset()
        XCTAssertNotNil(queue.enqueue(seq: 0, greeting: true))
    }

    func testTheNextLegOfATransferredCallStartsItsSeqAgainAfterWhatIsStillQueued() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 40, greeting: false))
        let b = try XCTUnwrap(queue.enqueue(seq: 41, greeting: false))
        _ = queue.decoded(token: a, duration: 1, now: 0)
        XCTAssertNil(queue.enqueue(seq: 1, greeting: false))
        queue.nextLeg()
        XCTAssertEqual(queue.playingTokens, [a])
        XCTAssertEqual(queue.waiting, 1)
        let c = try XCTUnwrap(queue.enqueue(seq: 2, greeting: false))
        let d = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        XCTAssertEqual(queue.decoded(token: c, duration: 0.5, now: 0.1), [])
        XCTAssertEqual(queue.decoded(token: d, duration: 0.5, now: 0.1), [])
        let rest = queue.decoded(token: b, duration: 1, now: 0.2)
        XCTAssertEqual(rest.map(\.token), [b, d, c])
        XCTAssertEqual(rest.map(\.seq), [41, 1, 2])
        XCTAssertEqual(rest[0].at, 1.02, accuracy: 1e-9)
        XCTAssertEqual(rest[1].at, 2.02, accuracy: 1e-9)
        XCTAssertEqual(rest[2].at, 2.52, accuracy: 1e-9)
        XCTAssertNil(queue.enqueue(seq: 1, greeting: false))
        XCTAssertNotNil(queue.enqueue(seq: 3, greeting: false))
    }

    func testALateChunkOfTheOldLegDoesNotHoldBackTheNewOne() throws {
        var queue = PlaybackQueue()
        let a = try XCTUnwrap(queue.enqueue(seq: 40, greeting: false))
        queue.nextLeg()
        let b = try XCTUnwrap(queue.enqueue(seq: 1, greeting: false))
        XCTAssertEqual(queue.decoded(token: a, duration: 1, now: 0).map(\.seq), [40])
        XCTAssertNotNil(queue.enqueue(seq: 2, greeting: false))
        XCTAssertEqual(queue.decoded(token: b, duration: 1, now: 0).map(\.seq), [1])
    }
}

final class AudioToneTests: XCTestCase {
    func testTheRingtoneIsTwoPairsOfNotesPerCycle() {
        let samples = Tones.ringtone(sampleRate: 24000)
        XCTAssertEqual(samples.count, 62400)
        let peak = samples.map { abs($0) }.max() ?? 0
        XCTAssertGreaterThan(peak, 0.1)
        XCTAssertLessThan(peak, 0.5)
        XCTAssertEqual(AudioLevel.rms(Array(samples[Int(1.5 * 24000)..<Int(2.5 * 24000)])), 0, accuracy: 1e-9)
        XCTAssertGreaterThan(AudioLevel.rms(Array(samples[240..<2400])), 0.01)
        XCTAssertGreaterThan(AudioLevel.rms(Array(samples[Int(0.56 * 24000)..<Int(0.6 * 24000)])), 0.01)
    }

    func testTheRingbackIsASecondOf425HzThenTwoSecondsOfSilence() {
        let rate = 24000
        let samples = Tones.ringbackCycle(sampleRate: rate)
        XCTAssertEqual(samples.count, 3 * 24000)
        XCTAssertEqual(Double(samples.count) / Double(rate), Ringback.cycleSeconds, accuracy: 1e-9)
        XCTAssertLessThanOrEqual(samples.map { abs($0) }.max() ?? 1, 0.5)
        XCTAssertLessThan(abs(samples[0]), 0.001)
        let tone = Array(samples[Int(0.1 * 24000)..<Int(0.9 * 24000)])
        XCTAssertEqual(AudioLevel.rms(tone), 0.12 / 2.0.squareRoot(), accuracy: 0.005)
        var crossings = 0
        for index in 1..<tone.count where (tone[index - 1] < 0) != (tone[index] < 0) {
            crossings += 1
        }
        XCTAssertEqual(Double(crossings) / 0.8 / 2, 425, accuracy: 5)
        XCTAssertLessThan(AudioLevel.rms(Array(samples[Int(0.99 * 24000)..<Int(1.0 * 24000)])), 0.01)
        XCTAssertEqual(AudioLevel.rms(Array(samples[Int(1.0 * 24000)..<samples.count])), 0, accuracy: 1e-9)
        XCTAssertEqual(Tones.ringbackCycle(sampleRate: rate), samples)
    }

    func testThePickUpClickIsA60msNoiseAndPing() {
        let samples = Tones.pickUpClick(sampleRate: 24000)
        XCTAssertEqual(samples.count, 1440)
        XCTAssertLessThanOrEqual(samples.map { abs($0) }.max() ?? 1, 0.5)
        XCTAssertGreaterThan(AudioLevel.rms(Array(samples[0..<480])), 0.05)
        XCTAssertLessThan(AudioLevel.rms(Array(samples[1200..<1440])), 0.01)
        XCTAssertEqual(Tones.pickUpClick(sampleRate: 24000), samples)
    }

    func testTheEndToneFallsThroughThreeNotes() {
        let samples = Tones.endTone(sampleRate: 24000)
        XCTAssertEqual(samples.count, Int(0.65 * 24000))
        XCTAssertLessThanOrEqual(samples.map { abs($0) }.max() ?? 1, 0.15)
        XCTAssertGreaterThan(AudioLevel.rms(Array(samples[Int(0.45 * 24000)..<Int(0.5 * 24000)])), 0.05)
    }
}

final class AudioCaptureTests: XCTestCase {
    func testFirstFrameLevelsAndOneUtteranceFromHardwareRateInput() throws {
        let capture = CallCapture(startedAt: 100)
        capture.captureStarted(inputRate: 48000, now: 100.1)
        var events: [CallCapture.Event] = []
        var now = 100.2
        let state = NoiseState(3)
        for (seconds, speech) in [(1.0, false), (1.5, true), (2.0, false)] {
            let count = Int(seconds * 48000 / 1024)
            for index in 0..<count {
                let block: [Float]
                if speech {
                    block = (0..<1024).map { (sample: Int) -> Float in
                        let phase: Double = Double(sample + index * 1024) * 0.0577
                        return Float(2.0.squareRoot() * 0.1 * sin(phase))
                    }
                } else {
                    let amplitude: Double = 3.0.squareRoot() * pow(10, -70.0 / 20)
                    block = (0..<1024).map { (_: Int) -> Float in
                        state.value = (state.value * 1103515245 + 12345).truncatingRemainder(dividingBy: 2147483648)
                        return Float(amplitude * (2 * (state.value / 2147483648) - 1))
                    }
                }
                events.append(contentsOf: capture.push(block, rate: 48000, guard: .none, now: now))
                now += 1024.0 / 48000
            }
        }
        XCTAssertEqual(events.filter { $0 == .firstFrame }.count, 1)
        XCTAssertEqual(events.filter { $0 == .speechMaybe }.count, 1)
        XCTAssertEqual(events.filter { $0 == .speechStart }.count, 1)
        XCTAssertLessThan(events.firstIndex(of: .speechMaybe) ?? 0, events.firstIndex(of: .speechStart) ?? 0)
        let wavs = events.compactMap { event -> Data? in
            if case .utterance(let wav) = event { return wav }
            return nil
        }
        XCTAssertEqual(wavs.count, 1)
        let audio = try XCTUnwrap(Wav.decode(wavs[0]))
        XCTAssertEqual(audio.sampleRate, 16000)
        let streamed = events.compactMap { event -> (samples: [Float], first: Bool)? in
            if case .speechFrames(let samples, let first) = event { return (samples, first) }
            return nil
        }
        XCTAssertEqual(streamed.first?.first, true)
        XCTAssertEqual(streamed.filter { $0.first }.count, 1)
        XCTAssertEqual(streamed.reduce(0) { $0 + $1.samples.count } + SpeechAudio.frameSamples, audio.samples.count)
        XCTAssertLessThan(events.firstIndex(of: .speechStart) ?? 99, events.firstIndex { if case .speechFrames = $0 { return true }; return false } ?? 0)
        XCTAssertGreaterThan(audio.duration, 1.5)
        XCTAssertLessThan(audio.duration, 3.5)
        let diags = events.compactMap { event -> String? in
            if case .diag(let name, let detail) = event { return "\(name) \(detail)" }
            return nil
        }
        XCTAssertTrue(diags.contains { $0.hasPrefix("first-frame ms=") && $0.contains("rate=48000") })
        XCTAssertTrue(diags.contains { $0.hasPrefix("speech-start n=1 detector=energy guarded=false ms=") })
        XCTAssertFalse(diags.contains { $0.hasPrefix("levels") })
        XCTAssertEqual(capture.push([Float](repeating: 0, count: 1024), rate: 48000, guard: .none, now: 108.1).filter { if case .diag("levels", _) = $0 { return true }; return false }.count, 0)
        let later = capture.push([Float](repeating: 0, count: 1024), rate: 48000, guard: .none, now: 108.3)
        XCTAssertTrue(later.contains { if case .diag("levels", let detail) = $0 { return detail.contains("utterances=1") }; return false })
        XCTAssertGreaterThan(capture.maxLevel, 0.3)
    }

    func testMutedFramesReportZeroAndProduceNoSpeech() {
        let capture = CallCapture(startedAt: 0)
        capture.captureStarted(inputRate: 16000, now: 0)
        capture.setMuted(true)
        var events: [CallCapture.Event] = []
        for index in 0..<100 {
            events.append(contentsOf: capture.push(Signal.tone(-20, seed: index), rate: 16000, guard: .none, now: Double(index) * 0.032))
        }
        XCTAssertFalse(events.contains(.speechStart))
        XCTAssertTrue(events.allSatisfy { if case .level(let value) = $0 { return value == 0 }; return true })
    }

    func testNoFramesStallsThenFails() {
        let capture = CallCapture(startedAt: 0)
        XCTAssertEqual(capture.watch(now: 30), [])
        capture.captureStarted(inputRate: 48000, now: 1)
        XCTAssertEqual(capture.watch(now: 2), [])
        let stall = capture.watch(now: 3.6)
        XCTAssertTrue(stall.contains(.stall("No sound from the microphone. Check it isn’t muted. Waiting 6 s more.")))
        XCTAssertEqual(capture.watch(now: 4), [])
        XCTAssertTrue(capture.watch(now: 9.1).contains(.noAudio))
        XCTAssertEqual(capture.watch(now: 10), [])
    }

    func testARouteChangeSwitchesTheRateWithoutLosingTheCall() {
        let capture = CallCapture(startedAt: 0)
        capture.captureStarted(inputRate: 48000, now: 0)
        _ = capture.push([Float](repeating: 0.01, count: 4800), rate: 48000, guard: .none, now: 0.1)
        XCTAssertEqual(capture.frames, 3)
        _ = capture.push([Float](repeating: 0.01, count: 1600), rate: 16000, guard: .none, now: 0.2)
        XCTAssertEqual(capture.inputRate, 16000)
        XCTAssertEqual(capture.frames, 6)
    }
}

final class AudioResamplerTests: XCTestCase {
    func testAnMp3RateBecomesThePlayerRateKeepingDurationAndPitch() {
        let input: [Float] = (0..<44100).map { Float(sin(2 * Double.pi * 300 * Double($0) / 44100) * 0.5) }
        let output = Resampler.linear(input, from: 44100, to: 24000)
        XCTAssertEqual(output.count, 24000)
        for index in stride(from: 0, to: 24000, by: 997) {
            XCTAssertEqual(output[index], Float(sin(2 * Double.pi * 300 * Double(index) / 24000) * 0.5), accuracy: 0.01)
        }
        XCTAssertEqual(Resampler.linear(input, from: 24000, to: 24000), input)
        XCTAssertEqual(Resampler.linear([], from: 44100, to: 24000), [])
        XCTAssertEqual(Resampler.linear([0, 1], from: 1, to: 4), [0, 0.25, 0.5, 0.75, 1, 1, 1, 1])
    }
}
