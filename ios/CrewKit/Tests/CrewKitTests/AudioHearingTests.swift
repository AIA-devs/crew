import Foundation
import XCTest
@testable import CrewKit

enum Speech {
    static let samples: [Int16] = {
        let data = try! Data(contentsOf: Fixture.url("speech.wav"))
        let pcm = Wav.parse(data)!.pcm
        return pcm.withUnsafeBytes { raw in (0..<raw.count / 2).map { Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) } }
    }()

    static let weights: Data = {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../App/Audio/SileroVAD.bin").standardizedFileURL
        return try! Data(contentsOf: file)
    }()

    static let phrase: [[Float]] = frames(samples.map { Float($0) / 32768 })
    static let word: [[Float]] = Array(phrase[88..<105])

    static func frames(_ samples: [Float]) -> [[Float]] {
        stride(from: 0, to: samples.count - SpeechAudio.frameSamples + 1, by: SpeechAudio.frameSamples).map { Array(samples[$0..<$0 + SpeechAudio.frameSamples]) }
    }

    static func model() -> ([Float]) -> Double {
        SileroModel(weights)!.process
    }
}

final class SileroModelTests: XCTestCase {
    func testTheSwiftModelAnswersLikeTheOriginalOne() throws {
        let expected = try JSONDecoder().decode([String: [Double]].self, from: Data(contentsOf: Fixture.url("speech-silero.json")))
        var state = 1
        let noisy = Speech.samples.map { sample -> Float in
            state = (state * 1103515245 + 12345) % 2147483648
            return Float(Int(sample) / 8 + (state >> 16) % 801 - 400) / 32768
        }
        for (name, frames) in [("clean", Speech.phrase), ("noisy", Speech.frames(noisy))] {
            let original = try XCTUnwrap(expected[name])
            let model = try XCTUnwrap(SileroModel(Speech.weights))
            XCTAssertEqual(frames.count, original.count)
            for (index, frame) in frames.enumerated() {
                XCTAssertEqual(model.process(frame), original[index], accuracy: 0.001, "\(name) frame \(index)")
            }
            model.reset()
            XCTAssertEqual(model.process(frames[0]), original[0], accuracy: 0.001, "a reset starts afresh")
        }
    }

    func testAFileOfTheWrongSizeIsNoModel() {
        XCTAssertNil(SileroModel(Data()))
        XCTAssertNil(SileroModel(Speech.weights.dropLast(4)))
    }
}

final class AudioHearingTests: XCTestCase {
    final class Place {
        let pipeline: SpeechPipeline
        private(set) var time: Int = 0
        private(set) var starts: [Int] = []
        private(set) var maybes: [Int] = []
        private(set) var ends: [Int] = []
        private(set) var sounds: [PhraseSound] = []
        private(set) var busy: Int = 0
        private(set) var reports: [String] = []
        private var sound: (Int) -> [Float]

        init(neural: Bool, sound: @escaping (Int) -> [Float]) {
            pipeline = SpeechPipeline(voice: neural ? Speech.model() : nil)
            self.sound = sound
        }

        func hear(_ frames: [[Float]], db: Double = 0, echo: EchoGuard = .none) {
            let gain = Float(pow(10, db / 20))
            for frame in frames { push(zip(frame, sound(time)).map { max(-1, min(1, $0 * gain + $1)) }, echo) }
        }

        func wait(_ frames: Int, echo: EchoGuard = .none) {
            for _ in 0..<frames { push(sound(time), echo) }
        }

        func change(_ sound: @escaping (Int) -> [Float]) {
            self.sound = sound
        }

        private func push(_ frame: [Float], _ echo: EchoGuard) {
            for event in pipeline.feed(frame, guard: echo) {
                switch event {
                case .speechMaybe: maybes.append(time)
                case .speechStart: starts.append(time)
                case .utterance:
                    ends.append(time)
                    if let sound = pipeline.phraseSound { sounds.append(sound) }
                case .diag("hearing", let detail): reports.append(detail)
                default: break
                }
            }
            if pipeline.inSpeech { busy += 1 }
            time += 1
        }
    }

    func quiet() -> (Int) -> [Float] {
        let state = NoiseState(3)
        return { _ in Signal.noise(-70, state) }
    }

    func clatter(_ db: Double) -> (Int) -> [Float] {
        let state = NoiseState(3)
        return { time in Signal.noise(time % 40 < 14 ? db : -58, state) }
    }

    func voices(_ db: Double, pause: Int = 0, noise: Double = -65) -> (Int) -> [Float] {
        let gain = Float(pow(10, db / 20))
        let state = NoiseState(3)
        let spoken = Array(Speech.phrase[0..<78]) + [[Float]](repeating: Signal.silence(), count: pause)
        return { time in zip(spoken[time % spoken.count], Signal.noise(noise, state)).map { $0 * gain + $1 } }
    }

    func testClatterStartsNoSpeechAndHisPhraseIsStillHeardInIt() {
        let before = Place(neural: false, sound: clatter(-38))
        let now = Place(neural: true, sound: clatter(-38))
        for place in [before, now] {
            place.wait(500)
            XCTAssertEqual(place.time, 500)
        }
        XCTAssertGreaterThan(before.starts.count, 5, "loudness alone takes every clatter for speech")
        XCTAssertEqual(now.starts, [])
        XCTAssertLessThanOrEqual(now.maybes.count, 2, "at most the first ones, before the place is known")
        now.hear(Speech.phrase)
        now.wait(100)
        XCTAssertEqual(now.starts.count, 1)
        XCTAssertEqual(now.ends.count, 1)
        XCTAssertLessThan(now.ends.first ?? 999, 500 + Speech.phrase.count + 30, "the clatter after his words does not keep the phrase open")
    }

    func testVoicesFartherAwayAreNotTakenForHis() {
        let before = Place(neural: false, sound: quiet())
        let now = Place(neural: true, sound: quiet())
        for place in [before, now] {
            place.hear(Speech.phrase)
            place.wait(40)
            place.change(voices(-22))
            place.wait(320)
        }
        let settled = (before: before.busy, now: now.busy)
        before.wait(400)
        now.wait(400)
        XCTAssertGreaterThan(before.busy - settled.before, 300, "loudness alone hears one endless phrase")
        XCTAssertLessThan(now.busy - settled.now, 40)
        let starts = now.starts.count
        let said = now.time
        now.hear(Speech.phrase)
        now.wait(60)
        XCTAssertEqual(now.starts.count, starts + 1)
        XCTAssertLessThan((now.starts.last ?? 999) - said, 16)
        XCTAssertFalse(now.pipeline.inSpeech, "the voices do not keep his phrase open")
    }

    func testAQuietVoiceAndAShortWordCountInAQuietPlace() {
        let place = Place(neural: true, sound: quiet())
        place.hear(Speech.phrase)
        place.wait(100)
        XCTAssertEqual(place.starts.count, 1)
        place.hear(Speech.phrase, db: -20)
        place.wait(100)
        XCTAssertEqual(place.starts.count, 2, "a quiet phrase")
        place.hear(Speech.word)
        place.wait(100)
        XCTAssertEqual(place.starts.count, 3, "a short word")
        place.hear(Speech.word, db: -14)
        place.wait(100)
        XCTAssertEqual(place.starts.count, 4, "a short quiet word")
        XCTAssertEqual(place.ends.count, 4)
        guard place.sounds.count == 4, let level = place.sounds[0].level, let quiet = place.sounds[1].level else { return XCTFail("every phrase comes with its figures") }
        XCTAssertEqual(quiet, level - 20, accuracy: 2)
        XCTAssertNil(place.sounds[1].usual, "one phrase is not enough to know him by")
        XCTAssertEqual(place.sounds[2].usual ?? 0, level, accuracy: 0.01)
        XCTAssertTrue(place.sounds.allSatisfy(\.voiced))
        XCTAssertLessThan(place.sounds[3].background, -48)
    }

    func testAShortWordIsHeardInClatter() {
        let place = Place(neural: true, sound: clatter(-38))
        place.wait(80)
        for count in 1...3 {
            place.hear(Speech.word, db: -6)
            place.wait(90)
            XCTAssertEqual(place.starts.count, count)
        }
    }

    func testTheQuietEndOfAShortWordCountsInANoisyPlace() {
        func starts(end: Double) -> Int {
            var probability = 0.0
            let pipeline = SpeechPipeline(voice: { _ in probability })
            let state = NoiseState(3)
            func feed(_ frames: Int, _ db: Double, _ voice: Double) {
                probability = voice
                for index in 0..<frames { _ = pipeline.feed(voice > 0 ? Signal.tone(db, seed: index) : Signal.noise(db, state), guard: .none) }
            }
            for _ in 0..<4 {
                feed(12, -40, 0)
                feed(24, -62, 0)
            }
            feed(40, -20, 0.95)
            feed(60, -62, 0)
            XCTAssertTrue(pipeline.near.noisy)
            XCTAssertEqual(pipeline.speechStarts, 1)
            feed(4, -20, 0.95)
            feed(8, end, 0.9)
            feed(30, -62, 0)
            return pipeline.speechStarts - 1
        }
        XCTAssertEqual(starts(end: -42), 1)
        XCTAssertEqual(starts(end: -56), 0, "what lies far below the place is not his")
    }

    func testAPhoneMovedAwayFromTheMouthIsHeardFromTheFirstPhraseOn() {
        for sound in [quiet(), clatter(-44)] {
            let place = Place(neural: true, sound: sound)
            place.wait(80)
            for (count, db) in [0.0, 0, -14, -14].enumerated() {
                let from = place.time
                place.hear(Speech.phrase, db: db)
                place.wait(60)
                XCTAssertEqual(place.starts.count, count + 1)
                XCTAssertLessThan((place.starts.last ?? 999) - from, 16)
            }
        }
    }

    func testHeInterruptsTheAgentInClatterAsFastAsInAQuietPlace() {
        let playing = EchoGuard(loud: true, any: true)
        var after: [Int] = []
        for sound in [quiet(), clatter(-38)] {
            let place = Place(neural: true, sound: sound)
            place.hear(Speech.phrase)
            place.wait(300, echo: playing)
            XCTAssertEqual(place.starts.count, 1, "the agent is not interrupted by the place")
            let from = place.time
            place.hear(Speech.phrase, echo: playing)
            XCTAssertEqual(place.starts.count, 2)
            after.append((place.starts.last ?? 999) - from)
        }
        XCTAssertLessThanOrEqual(after[1], after[0] + 2)
        XCTAssertLessThan(after[0], 14)
    }

    func testClatterBetweenHisPhrasesIsLearnedAlthoughThePlaceBeganQuiet() {
        let place = Place(neural: true, sound: quiet())
        place.wait(80)
        place.change(clatter(-38))
        for _ in 0..<3 {
            place.wait(80)
            place.hear(Speech.phrase)
        }
        place.wait(120)
        let starts = place.starts.count
        place.wait(200)
        XCTAssertEqual(place.starts.count, starts)
        XCTAssertTrue(place.pipeline.near.noisy)
    }

    func testOverTheAgentsVoiceOnlyAVoiceAsLoudAsHisInterruptsAtOnceWhereOthersTalk() {
        let playing = EchoGuard(loud: true, any: true)
        let place = Place(neural: true, sound: voices(-11.5, pause: 20, noise: -55))
        place.wait(120)
        for _ in 0..<2 {
            place.hear(Speech.phrase)
            place.wait(60)
        }
        place.wait(120, echo: playing)
        let before = (starts: place.starts.count, maybes: place.maybes.count)
        place.wait(480, echo: playing)
        XCTAssertEqual(place.starts.count - before.starts, 0, "his neighbours do not stop the agent")
        XCTAssertLessThanOrEqual(place.maybes.count - before.maybes, 1, "nor turn it down at every word")
        let from = place.time
        let starts = place.starts.count
        place.hear(Speech.word, echo: playing)
        XCTAssertEqual(place.starts.count, starts + 1, "his own short word does")
        XCTAssertLessThan((place.starts.last ?? 999) - from, 16)
    }

    func testHisClearWordInterruptsAlsoWithFewPeaksAndWhenOthersAreNoticedInTheMiddleOfIt() throws {
        func others(_ frames: Int) -> NearVoice {
            let near = NearVoice()
            for _ in 0..<frames { near.learn(db: -40, probability: 0.9, loud: false, speaking: false, inPhrase: false) }
            return near
        }
        func says(_ levels: [Double], _ near: NearVoice) -> Bool {
            var allowed = false
            for db in levels {
                allowed = near.interrupts(db: db, probability: 0.9)
                near.learn(db: db, probability: 0.9, loud: true, speaking: true, inPhrase: true, playing: true)
            }
            return allowed
        }
        XCTAssertTrue(others(100).interrupts(db: -40, probability: 0.9), "a few seconds of quiet speech are not yet others talking")
        let first = try XCTUnwrap((1...600).first { !others($0).interrupts(db: -40, probability: 0.9) })
        XCTAssertTrue(says([-20, -20, -20, -20, -34, -34], others(first - 3)), "what he said before that counts")
        XCTAssertFalse(says([-34, -34, -34, -34, -34, -34], others(first - 3)))
        XCTAssertTrue(says([-28, -31, -32, -31, -28, -32, -31], others(first)), "two peaks and a clear voice around them")
        XCTAssertFalse(says([-35, -35, -35, -35, -35, -35, -35], others(first)))
    }

    func testUntilHisVoiceIsKnownALoudPlaceDoesNotShutHimOut() {
        let near = NearVoice()
        for _ in 0..<400 { near.learn(db: -25, probability: 0.02, loud: false, speaking: false, inPhrase: false) }
        XCTAssertTrue(near.noisy)
        XCTAssertNil(near.voiceDb)
        XCTAssertLessThanOrEqual(near.barDb, -38)
    }

    func testAnotherMicrophoneStartsWithoutTheLevelsOfTheLastOne() {
        let capture = CallCapture(startedAt: 0, voice: Speech.model())
        capture.setRoute("in=headset")
        let state = NoiseState(3)
        var now: TimeInterval = 0
        func push(_ frames: [[Float]]) {
            for frame in frames {
                now += 0.032
                _ = capture.push(zip(frame, Signal.noise(-34, state)).map { $0 + $1 }, rate: 16000, guard: .none, now: now)
            }
        }
        push(Speech.phrase)
        push([[Float]](repeating: Signal.silence(), count: 120))
        let near = capture.pipeline.near
        XCTAssertNotNil(near.voiceDb)
        XCTAssertTrue(near.noisy)
        capture.setRoute("in=headset")
        XCTAssertNotNil(near.voiceDb, "the same microphone keeps them")
        XCTAssertTrue(near.noisy)
        capture.setRoute("in=phone")
        XCTAssertNil(near.voiceDb)
        XCTAssertFalse(near.noisy)
    }

    func testTheLogTellsWhatWasHeardAndWhatWasHeldBack() throws {
        let place = Place(neural: true, sound: quiet())
        place.wait(480)
        XCTAssertEqual(place.reports, [], "nothing happened, nothing to tell")
        place.change(clatter(-38))
        place.wait(300)
        place.hear(Speech.phrase)
        place.wait(60)
        let report = try XCTUnwrap(place.reports.first)
        for part in ["seconds=15 starts=", " heldSeconds=", " heldDb=-38 heldSpeech=0.0", " noisy=0.", " background=", " voice=-", " bar=-", " detector=silero"] {
            XCTAssertTrue(report.contains(part), "\(part) in \(report)")
        }
        XCTAssertFalse(report.contains(" held=0"), report)
        XCTAssertTrue(CallCapture(startedAt: 0, voice: Speech.model()).levels(0).contains(" voice=unknown bar="))
        XCTAssertTrue(CallCapture(startedAt: 0).levels(0).contains("floor=-60.0dB detector=energy"))
    }
}
