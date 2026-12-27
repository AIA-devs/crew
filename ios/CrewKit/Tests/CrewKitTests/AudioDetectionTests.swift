import Foundation
import XCTest
@testable import CrewKit

final class NoiseState {
    var value: Double
    init(_ value: Double = 12345) { self.value = value }
}

enum Signal {
    static func tone(_ db: Double, seed: Int = 1) -> [Float] {
        let amplitude = 2.0.squareRoot() * pow(10, db / 20)
        return (0..<SpeechAudio.frameSamples).map { index in Float(amplitude * sin(Double(index + seed * 7) * 0.31)) }
    }

    static func noise(_ db: Double, _ state: NoiseState = NoiseState()) -> [Float] {
        let amplitude = 3.0.squareRoot() * pow(10, db / 20)
        return (0..<SpeechAudio.frameSamples).map { _ in
            state.value = (state.value * 1103515245 + 12345).truncatingRemainder(dividingBy: 2147483648)
            return Float(amplitude * (2 * (state.value / 2147483648) - 1))
        }
    }

    static func silence() -> [Float] {
        [Float](repeating: 0, count: SpeechAudio.frameSamples)
    }
}

final class AudioSegmenterTests: XCTestCase {
    let options = SegmenterOptions(positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, redemptionMs: 1100)

    func run(_ segmenter: Segmenter, _ probabilities: [Double]) -> (events: [SegmentEvent], at: [Int]) {
        var events: [SegmentEvent] = []
        var at: [Int] = []
        for (index, probability) in probabilities.enumerated() {
            let frame = [Float](repeating: Float(index), count: SpeechAudio.frameSamples)
            for event in segmenter.push(frame, probability: probability) {
                events.append(event)
                at.append(index)
            }
        }
        return (events, at)
    }

    func repeated(_ value: Double, _ count: Int) -> [Double] {
        [Double](repeating: value, count: count)
    }

    func testSpeechBecomesStartRealStartAndOneUtteranceWithThePreSpeechPad() throws {
        let segmenter = Segmenter(options)
        let (events, at) = run(segmenter, repeated(0, 20) + repeated(0.9, 30) + repeated(0, 40))
        XCTAssertEqual(events.map(\.name), ["start", "real-start", "end"])
        XCTAssertEqual(Array(at.prefix(2)), [20, 26])
        guard case .end(let audio) = events[2] else { return XCTFail("no end") }
        XCTAssertEqual(audio.count / SpeechAudio.frameSamples, 12 + 30 + 34)
        XCTAssertEqual(audio[0], 8)
        XCTAssertFalse(segmenter.speaking)
    }

    func testAShortBurstIsAMisfireNotAnUtterance() {
        let (events, _) = run(Segmenter(options), repeated(0, 5) + [0.9, 0.9, 0.9] + repeated(0, 40))
        XCTAssertEqual(events.map(\.name), ["start", "misfire"])
    }

    func testFramesBetweenTheThresholdsNeitherEndTheSegmentNorCountAsSpeech() throws {
        let (events, _) = run(Segmenter(options), repeated(0.9, 10) + repeated(0.4, 60) + repeated(0, 40))
        let end = events.compactMap { event -> [Float]? in
            if case .end(let audio) = event { return audio }
            return nil
        }.first
        let audio = try XCTUnwrap(end)
        XCTAssertEqual(audio.count / SpeechAudio.frameSamples, 10 + 60 + 34)
    }

    func testASegmentLongerThanMaxSpeechIsCutIntoAnUtterance() {
        var cut = options
        cut.maxSpeechMs = 3200
        let (events, _) = run(Segmenter(cut), repeated(0.9, 250))
        let ends = events.compactMap { event -> [Float]? in
            if case .end(let audio) = event { return audio }
            return nil
        }
        XCTAssertEqual(ends.count, 2)
        XCTAssertEqual(ends[0].count / SpeechAudio.frameSamples, 100)
    }

    func testRaisedThresholdsWhileTheAgentPlaysIgnoreWhatNormalOnesAccept() {
        let segmenter = Segmenter(options)
        var raised = options
        raised.positiveSpeechThreshold = 0.8
        raised.minSpeechMs = 250
        segmenter.setOptions(raised)
        XCTAssertEqual(run(segmenter, repeated(0.7, 30) + repeated(0, 40)).events, [])
        XCTAssertEqual(run(segmenter, repeated(0.9, 30) + repeated(0, 40)).events.map(\.name), ["start", "real-start", "end"])
        raised.redemptionMs = 600
        XCTAssertEqual(SegmenterOptions.whilePlaying, raised)
    }

    func testDrainHandsBackTheHeldFramesAndResetsTheState() {
        let segmenter = Segmenter(options)
        _ = run(segmenter, repeated(0, 20) + repeated(0.9, 5))
        XCTAssertTrue(segmenter.speaking)
        let held = segmenter.drain()
        XCTAssertEqual(held.count, 12 + 5)
        XCTAssertEqual(held.map(\.probability), repeated(0, 12) + repeated(0.9, 5))
        XCTAssertEqual(held[0].frame[0], 8)
        XCTAssertFalse(segmenter.speaking)
        XCTAssertEqual(run(segmenter, repeated(0, 40)).events, [])
    }

    func testASegmentThatMayNotInterruptIsNeitherAnnouncedNorStartedNorKeptForLong() {
        let segmenter = Segmenter(options)
        func push(_ count: Int, _ allowed: Bool) -> [String] {
            (0..<count).flatMap { _ in segmenter.push([Float](repeating: 0, count: SpeechAudio.frameSamples), probability: 0.9, allowed: allowed).map(\.name) }
        }
        XCTAssertEqual(push(20, false), [])
        XCTAssertEqual(push(1, true), ["start", "real-start"], "the speech so far counts as soon as it may")
        segmenter.reset()
        XCTAssertEqual(push(200, false), [])
        XCTAssertLessThanOrEqual(segmenter.heldCount, 60, "what others said long before is not sent with his words")
        XCTAssertEqual(push(1, true).first, "start")
    }

    func testTheWebRulesInFrames() {
        XCTAssertEqual(SpeechAudio.frameMs, 32)
        XCTAssertEqual(SpeechAudio.frames(ms: SegmenterOptions.normal.minSpeechMs), 7)
        XCTAssertEqual(SpeechAudio.frames(ms: SegmenterOptions.normal.redemptionMs), 18)
        XCTAssertEqual(SegmenterOptions.normal.redemptionMs, 600)
        XCTAssertEqual(SegmenterOptions.whilePlaying.redemptionMs, 600)
        XCTAssertEqual(SpeechAudio.frames(ms: SegmenterOptions.normal.preSpeechPadMs), 12)
        XCTAssertEqual(SpeechAudio.frames(ms: SegmenterOptions.normal.maxSpeechMs), 1875)
        XCTAssertEqual(SpeechAudio.frames(ms: SegmenterOptions.whilePlaying.minSpeechMs), 7)
        XCTAssertEqual(SegmenterOptions.normal.negativeSpeechThreshold, 0.35)
        XCTAssertEqual(SegmenterOptions.whilePlaying.positiveSpeechThreshold, 0.8)
    }
}

final class AudioEnergyTests: XCTestCase {
    func held(_ detector: EnergyDetector, _ frame: () -> [Float], playing: Bool, frames: Int = 5) -> Double {
        var probability: Double = 0
        for _ in 0..<frames { probability = detector.process(frame(), playing: playing) }
        return probability
    }

    func testSpeechWellAboveAQuietFloorScoresHighTheFloorItselfScoresZero() {
        let state = NoiseState(7)
        func quiet() -> EnergyDetector {
            let detector = EnergyDetector()
            XCTAssertEqual(held(detector, { Signal.noise(-70, state) }, playing: false, frames: 60), 0)
            return detector
        }
        XCTAssertGreaterThan(held(quiet(), { Signal.tone(-30) }, playing: false), 0.9)
        XCTAssertGreaterThanOrEqual(held(quiet(), { Signal.tone(-47) }, playing: false), 0.5)
        XCTAssertLessThan(held(quiet(), { Signal.tone(-52) }, playing: false), 0.35)
    }

    func testASingleLoudFrameIsNotSpeechAHeldSyllableIs() {
        let detector = EnergyDetector()
        _ = held(detector, { Signal.noise(-75) }, playing: false, frames: 60)
        XCTAssertLessThan(detector.process(Signal.tone(-10), playing: false), 0.35)
        XCTAssertLessThan(held(detector, { Signal.noise(-75) }, playing: false), 0.35)
        XCTAssertGreaterThanOrEqual(held(detector, { Signal.tone(-25) }, playing: false, frames: 4), 0.5)
    }

    func testTheFloorFollowsALouderRoomWithinAFewSeconds() {
        let detector = EnergyDetector()
        let state = NoiseState(99)
        _ = held(detector, { Signal.noise(-75, state) }, playing: false, frames: 30)
        var scores: [Double] = []
        for _ in 0..<125 { scores.append(detector.process(Signal.noise(-40, state), playing: false)) }
        XCTAssertGreaterThanOrEqual(scores.prefix(20).max() ?? 0, 0.5)
        let settled = scores.indices.first { $0 > 20 && scores[$0] < 0.35 } ?? -1
        XCTAssertTrue(settled > 0 && settled * 32 < 3500, "settled after \(settled * 32) ms")
        XCTAssertTrue(scores[settled...].allSatisfy { $0 < 0.35 })
        XCTAssertGreaterThan(detector.floorDb, -52)
        XCTAssertGreaterThan(held(detector, { Signal.tone(-15) }, playing: false), 0.9)
    }

    func testADipBetweenWordsPullsTheFloorDownAtOnce() {
        let detector = EnergyDetector()
        for index in 0..<10 { _ = detector.process(Signal.tone(-25, seed: index), playing: false) }
        XCTAssertGreaterThan(detector.floorDb, -30)
        _ = detector.process(Signal.noise(-75), playing: false)
        XCTAssertEqual(detector.floorDb, -60)
        XCTAssertGreaterThan(held(detector, { Signal.tone(-25) }, playing: false), 0.9)
    }

    func testAllZeroFramesDoNotPullTheFloorDown() {
        let state = NoiseState(5)
        let fresh = EnergyDetector()
        _ = held(fresh, { Signal.silence() }, playing: false, frames: 3)
        var first: [Double] = []
        for _ in 0..<60 { first.append(fresh.process(Signal.noise(-40, state), playing: false)) }
        XCTAssertLessThan(first.max() ?? 1, 0.35)
        XCTAssertGreaterThan(fresh.floorDb, -42)
        _ = held(fresh, { Signal.silence() }, playing: false, frames: 40)
        XCTAssertGreaterThan(fresh.floorDb, -42)
        var after: [Double] = []
        for _ in 0..<60 { after.append(fresh.process(Signal.noise(-40, state), playing: false)) }
        XCTAssertLessThan(after.max() ?? 1, 0.35)
        XCTAssertGreaterThan(held(fresh, { Signal.tone(-15) }, playing: false), 0.9)
    }

    func testWhileTheAgentPlaysQuietEchoStaysBelowTheRaisedThreshold() {
        func silent() -> EnergyDetector {
            let detector = EnergyDetector()
            _ = held(detector, { Signal.noise(-75) }, playing: true, frames: 60)
            return detector
        }
        XCTAssertLessThan(held(silent(), { Signal.tone(-42) }, playing: true), 0.35)
        XCTAssertGreaterThanOrEqual(held(silent(), { Signal.tone(-41) }, playing: false), 0.8)
        XCTAssertGreaterThanOrEqual(held(silent(), { Signal.tone(-25) }, playing: true), 0.8)
    }

    func testFrameDbMeasuresTheRmsLevelInDbfs() {
        XCTAssertLessThan(abs(AudioLevel.frameDb(Signal.tone(-20)) + 20), 0.5)
        XCTAssertLessThan(AudioLevel.frameDb(Signal.silence()), -100)
    }
}

final class AudioDownsamplerTests: XCTestCase {
    func testInputRatesBecome16kHzFramesOf512Samples() {
        for rate in [44100.0, 48000, 16000, 24000] {
            let downsampler = Downsampler(inputRate: rate)
            var frames: [[Float]] = []
            let seconds = 2
            let input: [Float] = (0..<Int(rate) * seconds).map { Float(sin(2 * Double.pi * 440 * Double($0) / rate) * 0.5) }
            var at = 0
            while at < input.count {
                let end = min(input.count, at + 128)
                frames.append(contentsOf: downsampler.push(Array(input[at..<end])))
                at = end
            }
            XCTAssertEqual(frames.count, 16000 * seconds / SpeechAudio.frameSamples, "\(rate)")
            XCTAssertTrue(frames.allSatisfy { $0.count == SpeechAudio.frameSamples })
            XCTAssertNotEqual(frames[0], frames[1])
            let db = AudioLevel.frameDb(frames[10])
            XCTAssertTrue(db > -11 && db < -8, "level \(db) at \(rate)")
        }
    }

    func testANarrowbandHeadsetIsStretchedTo16kHz() {
        let downsampler = Downsampler(inputRate: 8000)
        let frames = downsampler.push([Float](repeating: 0.25, count: 8000))
        XCTAssertEqual(frames.count, 16000 / SpeechAudio.frameSamples)
        XCTAssertTrue(frames.allSatisfy { $0.allSatisfy { $0 == 0.25 } })
    }
}

final class AudioEchoGuardTests: XCTestCase {
    func testTheGreetingCountsAsSoundForTheGuardButNotAsLoudPlayback() {
        var state = EchoGuardState()
        state.setSounding(true, now: 1.0)
        XCTAssertEqual(state.current(hold: 0.3, now: 1.1), EchoGuard(loud: false, any: true))
        state.setSounding(false, now: 2.0)
        XCTAssertEqual(state.current(hold: 0.3, now: 2.2), EchoGuard(loud: false, any: true))
        XCTAssertEqual(state.current(hold: 0.3, now: 2.4), EchoGuard(loud: false, any: false))
    }

    func testTheAgentsAudioGuardsAndKeepsGuardingFor300msAfterTheClipEnds() {
        var state = EchoGuardState()
        state.setPlaying(true, now: 10)
        state.setSounding(true, now: 10)
        XCTAssertEqual(state.current(hold: 0.3, now: 10.1), EchoGuard(loud: true, any: true))
        state.setPlaying(false, now: 11)
        state.setSounding(false, now: 11)
        XCTAssertEqual(state.current(hold: 0.3, now: 11.25), EchoGuard(loud: true, any: true))
        XCTAssertEqual(state.current(hold: 0.3, now: 11.35), EchoGuard(loud: false, any: false))
    }
}

final class AudioPipelineTests: XCTestCase {
    struct Seen {
        var starts = 0
        var maybe = 0
        var gone = 0
        var utterances: [[Float]] = []
        var diag: [String] = []
        var streamed: [[[Float]]] = []
        var firsts: [Bool] = []
        var sizes: [Int] = []
    }

    final class Harness {
        let pipeline = SpeechPipeline()
        var seen = Seen()
        var index = 0
        let state = NoiseState(3)

        func feed(_ count: Int, _ kind: String, _ echo: EchoGuard = .none) {
            for _ in 0..<count {
                let frame: [Float]
                switch kind {
                case "speech": frame = Signal.tone(-20, seed: index)
                case "echo": frame = Signal.tone(-42, seed: index)
                default: frame = Signal.noise(-70, state)
                }
                for event in pipeline.feed(frame, guard: echo) {
                    switch event {
                    case .speechStart: seen.starts += 1
                    case .speechFrames(let frames, let first):
                        if first { seen.streamed.append([]) }
                        if !seen.streamed.isEmpty { seen.streamed[seen.streamed.count - 1].append(contentsOf: frames) }
                        seen.firsts.append(first)
                        seen.sizes.append(frames.count)
                    case .speechMaybe: seen.maybe += 1
                    case .speechGone: seen.gone += 1
                    case .utterance(let audio): seen.utterances.append(audio)
                    case .diag(let name, let detail): seen.diag.append("\(name) \(detail)")
                    }
                }
                index += 1
            }
        }
    }

    func testTheFirstSpeechFrameAnnouncesPossibleSpeechAtOnceAndABlipIsCalledOff() {
        let harness = Harness()
        harness.feed(10, "quiet")
        harness.feed(3, "speech")
        XCTAssertEqual([harness.seen.maybe, harness.seen.starts], [1, 0], "possible speech is known within the first frames, before it is confirmed")
        harness.feed(60, "quiet")
        XCTAssertEqual([harness.seen.gone, harness.seen.starts, harness.seen.utterances.count], [1, 0, 0])
        harness.feed(40, "speech")
        harness.feed(60, "quiet")
        XCTAssertEqual([harness.seen.maybe, harness.seen.starts, harness.seen.gone, harness.seen.utterances.count], [2, 1, 1, 1])
    }

    func testOverTheAgentsOwnSpeechSpeechIsConfirmedAfter250msInsteadOf500() {
        XCTAssertEqual(SegmenterOptions.whilePlaying.minSpeechMs, 250)
        XCTAssertGreaterThan(SegmenterOptions.whilePlaying.positiveSpeechThreshold, SegmenterOptions.normal.positiveSpeechThreshold, "still a stricter threshold against echo")
    }

    func testOnTheEnergyDetectorAGreetingRaisesTheBar() {
        let greeting = EchoGuard(loud: false, any: true)
        let echo = Harness()
        echo.feed(40, "quiet", greeting)
        echo.feed(40, "echo", greeting)
        echo.feed(40, "quiet", greeting)
        XCTAssertEqual(echo.seen.starts, 0)
        XCTAssertEqual(echo.seen.utterances.count, 0)
        let unguarded = Harness()
        unguarded.feed(40, "quiet")
        unguarded.feed(40, "echo")
        XCTAssertEqual(unguarded.seen.starts, 1)
        let speech = Harness()
        speech.feed(40, "quiet", greeting)
        speech.feed(40, "speech", greeting)
        speech.feed(40, "quiet", greeting)
        XCTAssertEqual(speech.seen.starts, 1)
        XCTAssertEqual(speech.seen.utterances.count, 1)
        XCTAssertTrue(speech.seen.diag.contains { $0.hasPrefix("speech-start n=1 detector=energy guarded=true") }, speech.seen.diag.joined(separator: "\n"))
    }

    func testOnePhraseIsOneUtteranceWithThePadAndTheTail() {
        let harness = Harness()
        harness.feed(30, "quiet")
        harness.feed(40, "speech")
        harness.feed(50, "quiet")
        XCTAssertEqual(harness.seen.starts, 1)
        XCTAssertEqual(harness.seen.utterances.count, 1)
        let frames = harness.seen.utterances[0].count / SpeechAudio.frameSamples
        XCTAssertGreaterThanOrEqual(frames, 40 + SpeechAudio.frames(ms: SegmenterOptions.normal.redemptionMs) - 1)
        XCTAssertLessThanOrEqual(frames, 12 + 40 + 40)
        XCTAssertTrue(harness.seen.diag.contains { $0.hasPrefix("utterance n=1 seconds=") })
        XCTAssertEqual(harness.pipeline.utterances, 1)
        XCTAssertGreaterThan(harness.pipeline.maxSpeech, 0.9)
    }

    func testAConfirmedPhraseIsInSpeechUntilItEndsOrIsReset() {
        let harness = Harness()
        harness.feed(20, "quiet")
        XCTAssertFalse(harness.pipeline.inSpeech)
        harness.feed(3, "speech")
        XCTAssertEqual(harness.seen.maybe, 1)
        XCTAssertFalse(harness.pipeline.inSpeech, "possible speech is not a confirmed phrase yet")
        harness.feed(37, "speech")
        XCTAssertEqual(harness.seen.starts, 1)
        XCTAssertTrue(harness.pipeline.inSpeech)
        harness.feed(60, "quiet")
        XCTAssertEqual(harness.seen.utterances.count, 1)
        XCTAssertFalse(harness.pipeline.inSpeech)
        harness.feed(40, "speech")
        XCTAssertTrue(harness.pipeline.inSpeech)
        harness.pipeline.reset()
        XCTAssertFalse(harness.pipeline.inSpeech)
    }

    func testFromTheConfirmedStartEveryFrameOfThePhraseIsHandedOnOnceAndInOrder() {
        let harness = Harness()
        harness.feed(30, "quiet")
        harness.feed(5, "speech")
        XCTAssertEqual(harness.seen.firsts, [], "nothing goes out before the speech is confirmed")
        harness.feed(35, "speech")
        XCTAssertEqual(harness.seen.starts, 1)
        XCTAssertEqual(harness.seen.firsts.first, true)
        XCTAssertEqual(harness.seen.firsts.filter { $0 }.count, 1)
        XCTAssertGreaterThan(harness.seen.sizes.first ?? 0, SpeechAudio.frames(ms: SegmenterOptions.normal.minSpeechMs), "the first hand-over carries the pre-speech pad and the frames so far")
        XCTAssertTrue(harness.seen.sizes.dropFirst().allSatisfy { $0 == 1 })
        harness.feed(60, "quiet")
        XCTAssertEqual(harness.seen.utterances.count, 1)
        XCTAssertEqual(harness.seen.streamed.count, 1)
        let streamed: [Float] = harness.seen.streamed[0].flatMap { $0 }
        let utterance: [Float] = harness.seen.utterances[0]
        XCTAssertEqual(utterance.count - streamed.count, SpeechAudio.frameSamples)
        XCTAssertEqual(streamed, Array(utterance.prefix(streamed.count)))
        let afterPhrase = harness.seen.firsts.count
        harness.feed(20, "quiet")
        XCTAssertEqual(harness.seen.firsts.count, afterPhrase)
        harness.feed(40, "speech")
        XCTAssertEqual(harness.seen.firsts.filter { $0 }.count, 2)
        harness.pipeline.reset()
        harness.feed(40, "speech")
        XCTAssertEqual(harness.seen.firsts.filter { $0 }.count, 3, "after a reset the next phrase starts a new stream")
    }

    func testResetDropsAnOpenPhrase() {
        let harness = Harness()
        harness.feed(20, "quiet")
        harness.feed(20, "speech")
        XCTAssertTrue(harness.pipeline.speaking)
        harness.pipeline.reset()
        harness.feed(50, "quiet")
        XCTAssertEqual(harness.seen.utterances.count, 0)
    }
}
