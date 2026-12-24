import Foundation

public struct ChatScroll: Sendable {
    public struct Row: Hashable, Sendable {
        public var id: String
        public var estimate: Double

        public init(id: String, estimate: Double) {
            self.id = id
            self.estimate = estimate
        }
    }

    public enum Place: Hashable, Sendable {
        case bottom(Double)
        case row(String, Double)
    }

    private struct Slot: Sendable {
        var id: String
        var height: Double
        var known: Bool
    }

    public static let slack: Double = 80
    public static let near: Double = 100
    public static let topSpace: Double = 4
    public static let bottomSpace: Double = 10
    public static let travel: Double = 1.5
    public static let messagePace: Double = 24
    public static let keyboardPace: Double = 18

    public private(set) var place: Place = .bottom(0)
    public private(set) var slide: Double = 0
    public private(set) var height: Double = 0
    public private(set) var top: Double = 0
    public private(set) var bottom: Double = 0
    public private(set) var contentHeight: Double = ChatScroll.topSpace + ChatScroll.bottomSpace
    public private(set) var holding: Bool = false
    private var speed: Double = 0
    private var pace: Double = ChatScroll.messagePace
    private var overTop: Double = 0
    private var overBottom: Double = 0
    private var slots: [Slot] = []
    private var tops: [Double] = []
    private var indexes: [String: Int] = [:]

    public init() {}

    public var count: Int { slots.count }
    public var sliding: Bool { slide != 0 }

    public var following: Bool {
        if case .bottom = place { return true }
        return false
    }

    public var atBottom: Bool {
        following || holding && bottomOffset - offset <= ChatScroll.slack
    }

    public var topInset: Double {
        max(top, height - bottom - contentHeight)
    }

    public var topOffset: Double { -topInset }
    public var bottomOffset: Double { contentHeight + bottom - height }
    public var offset: Double { aim + slide }

    public var visibleHeight: Double {
        max(0, height - top - bottom)
    }

    public func index(of id: String) -> Int? {
        indexes[id]
    }

    public func id(at index: Int) -> String {
        slots[index].id
    }

    public func rowTop(_ index: Int) -> Double {
        tops[index]
    }

    public func rowHeight(_ index: Int) -> Double {
        slots[index].height
    }

    public func isKnown(_ index: Int) -> Bool {
        slots[index].known
    }

    public func isInView(_ id: String) -> Bool {
        guard let index = indexes[id], height > 0 else { return false }
        let from: Double = offset + top
        return tops[index] + slots[index].height > from && tops[index] < from + visibleHeight
    }

    public var sight: [Place] {
        guard height > 0, !slots.isEmpty else { return [] }
        let from: Double = offset + top
        let to: Double = from + visibleHeight
        var whole: [Place] = []
        var cut: [Place] = []
        for index in rows(from: from, to: to) where slots[index].known {
            let spot: Place = .row(slots[index].id, tops[index] - offset)
            if tops[index] >= from - 0.5 {
                whole.append(spot)
            } else {
                cut.append(spot)
            }
        }
        return whole + cut
    }

    public mutating func resize(height: Double, top: Double, bottom: Double) {
        self.height = height
        self.top = top
        self.bottom = bottom
    }

    public mutating func replace(_ rows: [Row], holding sight: [Place] = [], anchored: Bool = false) {
        var next: [Slot] = []
        next.reserveCapacity(rows.count)
        for row in rows {
            if let index = indexes[row.id] {
                next.append(slots[index])
            } else {
                next.append(Slot(id: row.id, height: max(1, row.estimate), known: false))
            }
        }
        slots = next
        indexes = [:]
        for (index, slot) in slots.enumerated() {
            indexes[slot.id] = index
        }
        stack()
        if !exists(place) || anchored && !sliding && !following {
            place = sight.first { exists($0) } ?? (exists(place) ? place : .bottom(0))
        }
        if holding, !sliding {
            overBottom = max(overBottom, min(raw(place) - bottomOffset, ChatScroll.near))
        }
    }

    public mutating func forget(_ id: String) {
        guard let index = indexes[id] else { return }
        slots[index].known = false
    }

    public mutating func forgetAll() {
        for index in slots.indices {
            slots[index].known = false
        }
    }

    public mutating func learn(_ id: String, height: Double) {
        guard let index = indexes[id] else { return }
        learn(index, height: height)
    }

    public mutating func open(at id: String?) {
        holding = false
        slide = 0
        speed = 0
        overTop = 0
        overBottom = 0
        if let id, indexes[id] != nil {
            place = .row(id, top)
        } else {
            place = .bottom(0)
        }
    }

    public mutating func follow(pace: Double = ChatScroll.messagePace) {
        holding = false
        place = .bottom(0)
        overTop = 0
        overBottom = 0
        self.pace = pace
    }

    public mutating func show(_ id: String, below y: Double = 0) {
        guard indexes[id] != nil else { return }
        place = .row(id, top + y)
        overTop = 0
        overBottom = 0
        pace = ChatScroll.messagePace
    }

    public mutating func hold() {
        guard !holding, !slots.isEmpty else { return }
        holding = true
        if following {
            place = spot(at: aim)
        }
    }

    public mutating func release() {
        holding = false
    }

    public func shows(_ id: String, _ part: ClosedRange<Double>, margin: Double) -> Bool {
        guard let index = indexes[id], height > 0 else { return false }
        let from: Double = offset + top
        let room: Double = min(margin, max(0, (visibleHeight - (part.upperBound - part.lowerBound)) / 2))
        return tops[index] + part.lowerBound >= from + room - 0.5 && tops[index] + part.upperBound <= from + visibleHeight - room + 0.5
    }

    public mutating func reveal(_ id: String, _ part: ClosedRange<Double>) {
        guard indexes[id] != nil else { return }
        stop()
        holding = true
        show(id, below: max(0, (visibleHeight - (part.upperBound - part.lowerBound)) / 2) - part.lowerBound)
    }

    public mutating func center(_ id: String, measure: (Int) -> Double) {
        guard let index = indexes[id] else { return }
        if !slots[index].known {
            learn(index, height: measure(index))
        }
        show(id, below: max(0, (visibleHeight - slots[index].height) / 2))
    }

    public mutating func scrolled(to offset: Double) {
        slide = 0
        speed = 0
        overTop = max(0, topOffset - offset)
        overBottom = max(0, offset - bottomOffset)
        place = spot(at: offset)
    }

    public mutating func stop() {
        slide = 0
        speed = 0
    }

    @discardableResult
    public mutating func tick(_ seconds: Double) -> Bool {
        guard slide != 0 else { return false }
        let push: Double = speed + pace * slide
        let left: Double = slide + push * seconds
        let fade: Double = exp(-pace * seconds)
        slide = left * fade
        speed = (push - pace * left) * fade
        if abs(slide) < 0.5 && abs(speed) < 20 {
            stop()
        }
        return slide != 0
    }

    @discardableResult
    public mutating func settle(margin: Double = ChatScroll.near, spare: Int = 0, from sight: [Place] = [], measure: (Int) -> Double) -> Range<Int> {
        guard height > 0, !slots.isEmpty else {
            stop()
            return 0..<0
        }
        let seen: Place? = sight.first { exists($0) }
        while true {
            let target: Double = aim
            if let seen {
                let limit: Double = ChatScroll.travel * height
                let spare: Double = visibleHeight / 2
                slide = min(max(raw(seen) - target, -limit, topOffset - overTop - spare - target), limit, bottomOffset + overBottom + spare - target)
            }
            let room: Double = max(margin, ChatScroll.near)
            var range: Range<Int> = rows(from: min(target, target + slide) - room, to: max(target, target + slide) + height + room)
            range = max(0, range.lowerBound - spare)..<min(slots.count, range.upperBound + spare)
            guard let next = unknown(in: range) else {
                finish(target)
                return range
            }
            learn(next, height: measure(next))
        }
    }

    private mutating func finish(_ target: Double) {
        if abs(slide) < 0.5 {
            stop()
        }
        guard case .row = place else { return }
        let left: Double = bottomOffset - target
        if left <= ChatScroll.slack, !holding {
            place = .bottom(left)
        } else if raw(place) != target {
            place = spot(at: target)
        }
    }

    private func spot(at offset: Double) -> Place {
        let left: Double = bottomOffset - offset
        guard holding || left > ChatScroll.slack, !slots.isEmpty else { return .bottom(left) }
        let from: Double = offset + top
        let range: Range<Int> = rows(from: from, to: from + visibleHeight)
        let index: Int = range.first { slots[$0].known && tops[$0] >= from - 0.5 } ?? range.first ?? 0
        return .row(slots[index].id, tops[index] - offset)
    }

    private var aim: Double {
        min(max(raw(place), topOffset - overTop), bottomOffset + overBottom)
    }

    private func raw(_ place: Place) -> Double {
        switch place {
        case .bottom(let left):
            return bottomOffset - left
        case .row(let id, let y):
            guard let index = indexes[id] else { return bottomOffset }
            return tops[index] - y
        }
    }

    private func exists(_ place: Place) -> Bool {
        guard case .row(let id, _) = place else { return true }
        return indexes[id] != nil
    }

    private func rows(from: Double, to: Double) -> Range<Int> {
        guard to > from, !slots.isEmpty else { return 0..<0 }
        var low: Int = 0
        var high: Int = slots.count
        while low < high {
            let middle: Int = (low + high) / 2
            if tops[middle] + slots[middle].height <= from {
                low = middle + 1
            } else {
                high = middle
            }
        }
        var end: Int = low
        while end < slots.count, tops[end] < to {
            end += 1
        }
        return low..<end
    }

    private func unknown(in range: Range<Int>) -> Int? {
        let start: Int
        switch place {
        case .bottom:
            start = slots.count - 1
        case .row(let id, _):
            start = indexes[id] ?? slots.count - 1
        }
        var best: Int? = nil
        for index in range where !slots[index].known {
            if let current = best, abs(current - start) <= abs(index - start) { continue }
            best = index
        }
        return best
    }

    private mutating func learn(_ index: Int, height: Double) {
        let next: Double = max(0, height)
        slots[index].known = true
        guard slots[index].height != next else { return }
        slots[index].height = next
        stack()
    }

    private mutating func stack() {
        var y: Double = ChatScroll.topSpace
        tops.removeAll(keepingCapacity: true)
        for slot in slots {
            tops.append(y)
            y += slot.height
        }
        contentHeight = y + ChatScroll.bottomSpace
    }
}
