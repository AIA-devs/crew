import Foundation
import Darwin
import CrewKit

final class HangWatchdog: @unchecked Sendable {
    static let threshold: Double = 1
    static let samples: [Double] = [5, 20]
    static let memoryMarks: [UInt64] = [1, 2, 4, 8, 16, 32].map { (gigabytes: UInt64) -> UInt64 in gigabytes << 30 }

    private let health: AppHealth
    private let main: thread_t
    private let lock: NSLock = NSLock()
    private let frames: UnsafeMutablePointer<UInt64> = UnsafeMutablePointer<UInt64>.allocate(capacity: StackSampler.capacity)
    private var asked: UInt64 = 0
    private var answered: UInt64 = 0
    private var askedAt: Double = 0
    private var answeredAt: Double = 0
    private var waiting: Bool = false
    private var hung: Bool = false
    private var sampled: Int = 0
    private var hungAtWall: Date = Date()
    private var cpuAtStart: Double? = nil
    private var firstTop: [UInt64] = []
    private var lastHangBeat: Double = 0
    private var nextMark: Int = 0
    private var relaxed: Bool = false

    init(health: AppHealth, main: thread_t) {
        self.health = health
        self.main = main
        frames.initialize(repeating: 0, count: StackSampler.capacity)
    }

    func start() {
        let thread: Thread = Thread { [self] in
            self.run()
        }
        thread.name = "crew.health.watchdog"
        thread.qualityOfService = .userInitiated
        thread.start()
    }

    func setRelaxed(_ value: Bool) {
        lock.lock()
        relaxed = value
        lock.unlock()
    }

    private func uptime() -> Double {
        ProcessInfo.processInfo.systemUptime
    }

    private func run() {
        var last: Double = uptime()
        var nextBeat: Double = last + 5
        var nextMemory: Double = last
        while true {
            lock.lock()
            let interval: Double = relaxed && !hung ? 2 : 0.25
            lock.unlock()
            Thread.sleep(forTimeInterval: interval)
            let now: Double = uptime()
            let gap: Double = now - last
            last = now
            if gap > interval + 3 {
                lock.lock()
                if !hung {
                    waiting = false
                }
                lock.unlock()
            }
            check(now)
            if now >= nextMemory {
                nextMemory = now + 2
                checkMemory()
            }
            if now >= nextBeat {
                nextBeat = now + 30
                health.beat()
            }
        }
    }

    private func ask(_ now: Double) {
        asked &+= 1
        let ticket: UInt64 = asked
        askedAt = now
        waiting = true
        DispatchQueue.main.async { [weak self] in
            self?.answer(ticket)
        }
    }

    private func answer(_ ticket: UInt64) {
        let now: Double = uptime()
        lock.lock()
        if ticket > answered {
            answered = ticket
            answeredAt = now
        }
        lock.unlock()
    }

    private func check(_ now: Double) {
        lock.lock()
        guard waiting else {
            ask(now)
            lock.unlock()
            return
        }
        if answered >= asked {
            let ended: Bool = hung
            let duration: Double = answeredAt - askedAt
            waiting = false
            hung = false
            sampled = 0
            ask(now)
            lock.unlock()
            if ended {
                hangEnded(duration)
            }
            return
        }
        let elapsed: Double = now - askedAt
        if !hung {
            guard elapsed >= HangWatchdog.threshold else {
                lock.unlock()
                return
            }
            hung = true
            sampled = 0
            lastHangBeat = now
            lock.unlock()
            hangBegan(elapsed)
            return
        }
        let index: Int = sampled
        let beat: Bool = now - lastHangBeat >= 5
        if beat {
            lastHangBeat = now
        }
        if index < HangWatchdog.samples.count && elapsed >= HangWatchdog.samples[index] {
            sampled += 1
            lock.unlock()
            hangContinues(elapsed)
            return
        }
        lock.unlock()
        if beat {
            health.hangBeat()
        }
    }

    private func stack() -> [UInt64] {
        let count: Int = StackSampler.sample(thread: main, into: frames, capacity: StackSampler.capacity)
        return Array(UnsafeBufferPointer<UInt64>(start: frames, count: count))
    }

    private func cpuText(_ usage: ThreadUsage?) -> String {
        guard let usage else { return "main thread state unknown" }
        return "main thread \(usage.state), cpu \(Int((usage.usage * 100).rounded()))%"
    }

    private func memoryText() -> String {
        guard let bytes = StackSampler.footprint() else { return "memory unknown" }
        return "memory \(AppDiagText.megabytes(bytes))"
    }

    private func hangBegan(_ elapsed: Double) {
        let usage: ThreadUsage? = StackSampler.usage(main)
        let addresses: [UInt64] = stack()
        cpuAtStart = usage?.time
        firstTop = Array(addresses.prefix(12))
        hungAtWall = Date(timeIntervalSinceNow: -elapsed)
        let lines: [String] = StackSampler.describe(addresses)
        var detail: [String] = ["main thread blocked for \(AppDiagText.duration(elapsed)) · \(cpuText(usage)) · \(memoryText())"]
        let crumbs: [String] = health.crumbs()
        if !crumbs.isEmpty {
            detail.append("last steps: \(crumbs.joined(separator: " → "))")
        }
        detail.append(contentsOf: lines)
        health.log("hang", detail.joined(separator: "\n"))
        health.hangStarted(since: hungAtWall, stack: lines.prefix(30).joined(separator: "\n"), cpu: cpuText(usage))
    }

    private func hangContinues(_ elapsed: Double) {
        let usage: ThreadUsage? = StackSampler.usage(main)
        let addresses: [UInt64] = stack()
        var detail: [String] = ["still blocked after \(AppDiagText.duration(elapsed)) · \(cpuText(usage)) · \(memoryText())"]
        if Array(addresses.prefix(12)) == firstTop && !addresses.isEmpty {
            detail.append("same top of the stack as when the hang began")
            detail.append(contentsOf: StackSampler.describe(Array(addresses.prefix(3))))
        } else {
            detail.append(contentsOf: StackSampler.describe(addresses))
        }
        health.log("hang-sample", detail.joined(separator: "\n"))
        health.hangBeat()
    }

    private func hangEnded(_ duration: Double) {
        var text: String = "main thread answered after \(AppDiagText.duration(duration))"
        if let start = cpuAtStart, let usage = StackSampler.usage(main) {
            text += " · it used \(AppDiagText.duration(max(0, usage.time - start))) of cpu since the hang was noticed"
        }
        text += " · \(memoryText())"
        health.log("hang-end", text)
        health.hangEnded()
    }

    private func checkMemory() {
        guard nextMark < HangWatchdog.memoryMarks.count, let bytes = StackSampler.footprint() else { return }
        var crossed: UInt64? = nil
        while nextMark < HangWatchdog.memoryMarks.count && bytes >= HangWatchdog.memoryMarks[nextMark] {
            crossed = HangWatchdog.memoryMarks[nextMark]
            nextMark += 1
        }
        guard let crossed else { return }
        var detail: String = "footprint \(AppDiagText.megabytes(bytes)), over \(AppDiagText.megabytes(crossed))"
        let crumbs: [String] = health.crumbs()
        if !crumbs.isEmpty {
            detail += "\nlast steps: \(crumbs.joined(separator: " → "))"
        }
        health.log("memory", detail)
    }
}
