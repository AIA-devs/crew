import Foundation

public struct PhraseSound: Hashable, Sendable {
    public var level: Double?
    public var usual: Double?
    public var background: Double
    public var voices: Double
    public var voiced: Bool

    public init(level: Double?, usual: Double?, background: Double, voices: Double, voiced: Bool) {
        self.level = level
        self.usual = usual
        self.background = background
        self.voices = voices
        self.voiced = voiced
    }
}

public final class NearVoice {
    static let noisyDb: Double = -48
    static let marginDb: Double = 3
    static let ownBelowDb: Double = 9
    static let doubtBelowDb: Double = 14
    static let unknownVoiceDb: Double = -38
    static let tailDb: Double = 6
    static let backgroundFrames: Int = 64
    static let backgroundShare: Double = 0.88
    static let backgroundFallDb: Double = 0.016
    static let fadingFrames: Int = 5
    static let ownBeforeFrames: Int = 8
    static let ownAfterFrames: Int = 32
    static let newSoundDb: Double = 9
    static let doubtFrames: Int = 190
    static let voicelessFrames: Int = 64
    static let voicelessSounds: Int = 3
    static let voiceShare: Double = 0.75
    static let voiceRise: Double = 0.25
    static let voiceFall: Double = 0.05
    static let distantFall: Double = 0.0015
    static let voiceFadeDb: Double = 0.0032
    static let chatterRate: Double = 0.005
    static let chatterShare: Double = 0.25
    static let unknownUsualDb: Double = -24
    static let usualPhrases: Int = 4
    static let knownPhrases: Int = 2
    static let usualBelowDb: Double = 5
    static let aboveChatterDb: Double = 11
    static let nearWindow: Int = 16
    static let nearFrames: Int = 3
    static let clearBelowDb: Double = 4
    static let clearFrames: Int = 7
    static let talkFrames: Int = 200
    static let lastingFrames: Double = 30
    static let quietDb: Double = -60
    static let lowestVoiceDb: Double = -45
    static let smoothFrames: Int = 5
    static let phraseFrames: Int = 60
    static let judgedFrames: Int = 8
    static let speechProbability: Double = 0.5
    static let heardProbability: Double = 0.3
    static let voicelessProbability: Double = 0.15
    static let fadingProbability: Double = 0.35

    private enum Source {
        case own
        case doubt
        case background
    }

    public private(set) var backgroundDb: Double = NearVoice.quietDb
    public private(set) var voiceDb: Double? = nil
    private var background: [Double] = []
    private var waiting: [Double] = []
    private var powers: [Double] = []
    private var phrase: [Double] = []
    private var phraseFrames: Int = 0
    private var phraseHadOwn: Bool = false
    private var phraseBeganQuiet: Bool = true
    private var phraseBackgroundDb: Double = NearVoice.quietDb
    private var phraseVoiced: Bool = false
    private var doubted: [Double] = []
    private var voiceless: Int = 0
    private var fading: Int = 0
    private var ownLeft: Int = 0
    private var near: [Double] = []
    private var talk: Int = 0
    private var lasting: Double = 0
    public private(set) var chatter: Double = 0
    private var phraseLevels: [Double] = []
    private var phraseTop: Double? = nil

    public init() {}

    public var noisy: Bool { backgroundDb > NearVoice.noisyDb }

    private var othersTalk: Bool { noisy && talk >= NearVoice.talkFrames }

    public var barDb: Double {
        guard let voiceDb else { return min(backgroundDb + NearVoice.marginDb, NearVoice.unknownVoiceDb) }
        return min(backgroundDb + NearVoice.marginDb, voiceDb - NearVoice.ownBelowDb)
    }

    public var phraseSound: PhraseSound {
        PhraseSound(level: phraseTop, usual: usualDb, background: backgroundDb, voices: chatter, voiced: phraseVoiced)
    }

    private var usualDb: Double? {
        phraseLevels.count >= NearVoice.knownPhrases ? phraseLevels.max() : nil
    }

    public func continues(db: Double, probability: Double) -> Bool {
        noisy && probability >= NearVoice.speechProbability && db >= barDb - NearVoice.tailDb
    }

    public func interrupts(db: Double, probability: Double) -> Bool {
        let voiced = probability >= NearVoice.heardProbability
        let usual = usualDb ?? NearVoice.unknownUsualDb
        let bar = min(usual - NearVoice.usualBelowDb, backgroundDb + NearVoice.aboveChatterDb)
        near.append(voiced ? db : -.infinity)
        if near.count > NearVoice.nearWindow { near.removeFirst() }
        let louder = voiced && db >= backgroundDb + NearVoice.marginDb
        lasting = louder ? min(NearVoice.lastingFrames, lasting + 1) : max(0, lasting - 0.5)
        let close = near.filter { $0 >= bar }.count >= NearVoice.nearFrames || near.filter { $0 >= bar - NearVoice.clearBelowDb }.count >= NearVoice.clearFrames
        return !othersTalk || close || lasting >= NearVoice.lastingFrames
    }

    public func reset() {
        near = []
        lasting = 0
        chatter = 0
        talk = 0
        phraseLevels = []
        backgroundDb = NearVoice.quietDb
        voiceDb = nil
        background = []
        waiting = []
        powers = []
        fading = 0
        ownLeft = 0
        voiceless = 0
        forgetPhrase()
    }

    public func sign(_ probability: Double) -> VoiceSign {
        fading = probability >= NearVoice.fadingProbability ? NearVoice.fadingFrames : max(0, fading - 1)
        if !noisy { return .assumed }
        if probability >= NearVoice.heardProbability { return .heard }
        return fading > 0 ? .fading : .absent
    }

    public func learn(db: Double, probability: Double, loud: Bool, speaking: Bool, inPhrase: Bool, playing: Bool = false) {
        powers.append(pow(10, db / 10))
        if powers.count > NearVoice.smoothFrames { powers.removeFirst() }
        let level = 10 * log10(powers.reduce(0, +) / Double(powers.count) + 1e-12)
        if speaking {
            if phraseFrames == 0 {
                phraseBeganQuiet = !noisy
                phraseBackgroundDb = backgroundDb
            }
            phraseFrames += 1
            if probability >= NearVoice.voicelessProbability { phraseVoiced = true }
        } else if phraseFrames > 0 {
            endPhrase()
        }
        let speech = loud && probability >= NearVoice.speechProbability
        let source = judge(level, speech: speech)
        listen(db, source)
        if source != .own {
            let heard: Double = probability >= NearVoice.speechProbability && db > NearVoice.noisyDb ? 1 : 0
            chatter += NearVoice.chatterRate * (heard - chatter)
        }
        talk = chatter >= NearVoice.chatterShare ? talk + 1 : 0
        follow(level, speech: speech, source, inPhrase: inPhrase, playing: playing)
    }

    private func endPhrase() {
        if let phraseTop {
            phraseLevels.append(phraseTop)
            if phraseLevels.count > NearVoice.usualPhrases { phraseLevels.removeFirst() }
        }
        voiceless = phraseVoiced ? max(0, voiceless - 1) : voiceless + 1
        if voiceless >= NearVoice.voicelessSounds { doubted.forEach { keep($0) } }
        forgetPhrase()
    }

    private func forgetPhrase() {
        phrase = []
        phraseTop = nil
        phraseFrames = 0
        phraseHadOwn = false
        phraseBeganQuiet = true
        phraseVoiced = false
        doubted = []
    }

    private func judge(_ level: Double, speech: Bool) -> Source {
        let open = phraseFrames > 0 && !phraseHadOwn
        guard speech else { return open && phraseBeganQuiet && phraseFrames <= (phraseVoiced ? NearVoice.doubtFrames : NearVoice.voicelessFrames) ? .doubt : .background }
        guard let voiceDb else { return .own }
        if level >= voiceDb - NearVoice.ownBelowDb { return .own }
        let new = phraseBeganQuiet || level >= phraseBackgroundDb + NearVoice.newSoundDb
        return open && new && phraseFrames <= NearVoice.doubtFrames && level >= voiceDb - NearVoice.doubtBelowDb ? .doubt : .background
    }

    private func listen(_ db: Double, _ source: Source) {
        backgroundDb = max(NearVoice.quietDb, backgroundDb - NearVoice.backgroundFallDb)
        switch source {
        case .own:
            ownLeft = NearVoice.ownAfterFrames
            waiting = []
            return
        case .doubt:
            waiting = []
            if !phraseVoiced { doubted.append(db) }
            return
        case .background:
            if ownLeft > 0 {
                ownLeft -= 1
                return
            }
        }
        waiting.append(db)
        guard waiting.count > NearVoice.ownBeforeFrames else { return }
        keep(waiting.removeFirst())
    }

    private func keep(_ db: Double) {
        background.append(db)
        if background.count > NearVoice.backgroundFrames { background.removeFirst() }
        guard background.count >= NearVoice.backgroundFrames / 4 else { return }
        backgroundDb = max(backgroundDb, NearVoice.rank(background, share: NearVoice.backgroundShare))
    }

    private func follow(_ level: Double, speech: Bool, _ source: Source, inPhrase: Bool, playing: Bool) {
        if speech {
            phrase.append(level)
            if phrase.count > NearVoice.phraseFrames { phrase.removeFirst() }
        }
        if speech, inPhrase, phrase.count >= NearVoice.judgedFrames {
            let usual = NearVoice.rank(phrase, share: NearVoice.voiceShare)
            phraseTop = max(phraseTop ?? usual, usual)
        }
        if source == .own && inPhrase && voiceDb != nil { phraseHadOwn = true }
        guard let known = voiceDb else {
            if inPhrase, let top = phrase.max() { voiceDb = max(NearVoice.lowestVoiceDb, top) }
            return
        }
        if speech, source != .background, phrase.count >= NearVoice.judgedFrames {
            let usual = NearVoice.rank(phrase, share: NearVoice.voiceShare)
            let step = usual > known ? NearVoice.voiceRise : NearVoice.voiceFall
            voiceDb = max(NearVoice.lowestVoiceDb, known + step * (usual - known))
        } else if speech, source == .background {
            voiceDb = max(NearVoice.lowestVoiceDb, known + NearVoice.distantFall * (level - known))
        } else if phraseFrames == 0 && !(playing && othersTalk) {
            voiceDb = max(NearVoice.lowestVoiceDb, known - NearVoice.voiceFadeDb)
        }
    }

    private static func rank(_ values: [Double], share: Double) -> Double {
        let sorted = values.sorted()
        return sorted[min(sorted.count - 1, Int(Double(sorted.count) * share))]
    }
}
