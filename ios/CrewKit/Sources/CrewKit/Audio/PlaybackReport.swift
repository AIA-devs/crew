import Foundation

public struct PlaybackReport: Hashable, Sendable {
    public static let quietSeconds: TimeInterval = 2
    public static let gapSeconds: TimeInterval = 0.03

    private struct Entry: Hashable, Sendable {
        var key: Int
        var item: Int?
        var chunks: Int = 0
        var audio: TimeInterval = 0
        var failed: Int = 0
        var firstArrival: TimeInterval
        var lastArrival: TimeInterval
        var maxArrivalGap: TimeInterval = 0
        var before: TimeInterval?
        var firstStart: TimeInterval?
        var lastEnd: TimeInterval?
        var maxWait: TimeInterval = 0
        var maxDecode: TimeInterval = 0
        var deferred: Set<Int> = []
        var gaps: Int = 0
        var gapTime: TimeInterval = 0
        var maxGap: TimeInterval = 0
        var ducks: Int = 0
        var duckTime: TimeInterval = 0
        var suspends: Int = 0
        var tokens: Set<Int> = []
        var arrivals: [Int: TimeInterval] = [:]
    }

    private struct Reported: Hashable, Sendable {
        var item: Int
        var starvedAt: TimeInterval
    }

    private var entries: [Entry] = []
    private var nextKey: Int = 0
    private var starvedAt: TimeInterval?
    private var soundKey: Int?
    private var duckedSince: TimeInterval?
    private var reported: Reported?

    public init() {}

    public var open: Int { entries.count }

    public mutating func arrived(item: Int?, token: Int, now: TimeInterval) -> [String] {
        let index: Int
        if let last = entries.indices.last, entries[last].item == item {
            index = last
            if let starvedAt, soundKey == entries[last].key { gap(index, now - starvedAt) }
        } else {
            nextKey += 1
            entries.append(Entry(key: nextKey, item: item, firstArrival: now, lastArrival: now))
            index = entries.count - 1
            if let starvedAt {
                if let reported, reported.item == item, reported.starvedAt == starvedAt {
                    gap(index, now - starvedAt)
                } else {
                    entries[index].before = now - starvedAt
                }
            }
            if duckedSince != nil { entries[index].ducks += 1 }
        }
        starvedAt = nil
        if entries[index].chunks > 0 {
            entries[index].maxArrivalGap = max(entries[index].maxArrivalGap, now - entries[index].lastArrival)
        }
        entries[index].chunks += 1
        entries[index].lastArrival = now
        entries[index].tokens.insert(token)
        entries[index].arrivals[token] = now
        return closeFinished(now: now)
    }

    public mutating func decoded(token: Int, duration: TimeInterval?, decodeSeconds: TimeInterval) {
        guard let index = owner(token) else { return }
        if let duration, duration > 0 {
            entries[index].audio += duration
        } else {
            entries[index].failed += 1
        }
        entries[index].maxDecode = max(entries[index].maxDecode, decodeSeconds)
    }

    public mutating func deferred(token: Int) {
        guard let index = owner(token) else { return }
        entries[index].deferred.insert(token)
    }

    public mutating func scheduled(token: Int, now: TimeInterval) {
        guard let index = owner(token) else { return }
        if entries[index].firstStart == nil { entries[index].firstStart = now }
        if let arrival = entries[index].arrivals.removeValue(forKey: token) {
            entries[index].maxWait = max(entries[index].maxWait, now - arrival)
        }
    }

    public mutating func ended(token: Int, now: TimeInterval, idle: Bool) -> [String] {
        if let index = owner(token) {
            entries[index].tokens.remove(token)
            entries[index].arrivals.removeValue(forKey: token)
            if entries[index].firstStart != nil { entries[index].lastEnd = now }
            soundKey = entries[index].key
        }
        if idle { starvedAt = now }
        return closeFinished(now: now)
    }

    public mutating func duck(_ on: Bool, now: TimeInterval) {
        if on {
            guard duckedSince == nil else { return }
            duckedSince = now
            if let last = entries.indices.last { entries[last].ducks += 1 }
        } else {
            guard let since = duckedSince else { return }
            duckedSince = nil
            if let last = entries.indices.last { entries[last].duckTime += now - since }
        }
    }

    public mutating func suspended(_ moves: [Int: Int]) {
        for index in entries.indices where !entries[index].tokens.isEmpty {
            var tokens: Set<Int> = []
            var arrivals: [Int: TimeInterval] = [:]
            for token in entries[index].tokens {
                guard let moved = moves[token] else { continue }
                tokens.insert(moved)
                if let at = entries[index].arrivals[token] { arrivals[moved] = at }
            }
            entries[index].suspends += 1
            entries[index].tokens = tokens
            entries[index].arrivals = arrivals
        }
    }

    public mutating func tick(now: TimeInterval) -> [String] {
        guard let starvedAt, now - starvedAt >= PlaybackReport.quietSeconds else { return [] }
        var lines: [String] = []
        while let first = entries.first, first.tokens.isEmpty {
            lines.append(close(now: now, cut: false))
        }
        return lines
    }

    public mutating func stopped(now: TimeInterval) -> [String] {
        var lines: [String] = []
        while let first = entries.first {
            lines.append(close(now: now, cut: !first.tokens.isEmpty))
        }
        starvedAt = nil
        soundKey = nil
        reported = nil
        return lines
    }

    private mutating func gap(_ index: Int, _ seconds: TimeInterval) {
        guard seconds > PlaybackReport.gapSeconds else { return }
        entries[index].gaps += 1
        entries[index].gapTime += seconds
        entries[index].maxGap = max(entries[index].maxGap, seconds)
    }

    private func owner(_ token: Int) -> Int? {
        entries.firstIndex { $0.tokens.contains(token) }
    }

    private mutating func closeFinished(now: TimeInterval) -> [String] {
        var lines: [String] = []
        while entries.count > 1, let first = entries.first, first.tokens.isEmpty {
            lines.append(close(now: now, cut: false))
        }
        return lines
    }

    private mutating func close(now: TimeInterval, cut: Bool) -> String {
        var entry = entries.removeFirst()
        if entries.isEmpty, let since = duckedSince {
            entry.duckTime += now - since
            duckedSince = now
        }
        if let item = entry.item, let starvedAt, !cut {
            reported = Reported(item: item, starvedAt: starvedAt)
        }
        return PlaybackReport.line(entry, cut: cut)
    }

    private static func line(_ entry: Entry, cut: Bool) -> String {
        let ms: (TimeInterval) -> String = { String(Int(($0 * 1000).rounded())) }
        let seconds: (TimeInterval) -> String = { String(format: "%.2f", $0) }
        var parts: [String] = [
            "item=\(entry.item.map(String.init) ?? "-")",
            "chunks=\(entry.chunks)",
            "audio=\(seconds(entry.audio))s",
            "arrive=\(seconds(entry.lastArrival - entry.firstArrival))s",
            "maxArriveGapMs=\(ms(entry.maxArrivalGap))",
            "gaps=\(entry.gaps)",
            "gapMs=\(ms(entry.gapTime))",
            "maxGapMs=\(ms(entry.maxGap))",
        ]
        if let before = entry.before { parts.append("beforeMs=\(ms(before))") }
        if let start = entry.firstStart, let end = entry.lastEnd { parts.append("played=\(seconds(end - start))s") }
        parts.append("waitMaxMs=\(ms(entry.maxWait))")
        parts.append("decodeMaxMs=\(ms(entry.maxDecode))")
        if !entry.deferred.isEmpty { parts.append("deferred=\(entry.deferred.count)") }
        if entry.failed > 0 { parts.append("failed=\(entry.failed)") }
        if entry.ducks > 0 { parts.append("ducks=\(entry.ducks) duckMs=\(ms(entry.duckTime))") }
        if entry.suspends > 0 { parts.append("suspends=\(entry.suspends)") }
        if cut { parts.append("cut=true") }
        return parts.joined(separator: " ")
    }
}
