import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

public struct AppDiagEvent: Codable, Hashable, Sendable {
    public var app: String
    public var build: String
    public var launch: String
    public var seq: Int
    public var at: Double
    public var event: String
    public var detail: String

    public init(app: String, build: String, launch: String, seq: Int, at: Double, event: String, detail: String) {
        self.app = app
        self.build = build
        self.launch = launch
        self.seq = seq
        self.at = at
        self.event = event
        self.detail = detail
    }
}

public final class AppDiagOutbox: @unchecked Sendable {
    public static let queueLimit: Int = 400
    public static let detailLimit: Int = 7000
    public static let launchLimit: Int = 600
    public static let defaultCap: Int = 60
    public static let caps: [String: Int] = ["win": 240, "pane": 120, "hang": 30, "hang-sample": 40, "hang-end": 30, "memory": 8, "memory-pressure": 12]

    public let app: String
    public let build: String
    public let launch: String
    private let file: URL?
    private let now: @Sendable () -> Date
    private let lock: NSLock = NSLock()
    private let saving: NSLock = NSLock()
    private var queue: [AppDiagEvent] = []
    private var counts: [String: Int] = [:]
    private var total: Int = 0
    private var nextSeq: Int = 0
    private var last: [String: String] = [:]
    private var dirty: Bool = false

    public init(app: String, build: String, launch: String, file: URL? = nil, now: @escaping @Sendable () -> Date = { Date() }) {
        self.app = app
        self.build = build
        self.launch = launch
        self.file = file
        self.now = now
        if let file, let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([AppDiagEvent].self, from: data) {
            queue = Array(saved.suffix(AppDiagOutbox.queueLimit))
        }
    }

    @discardableResult
    public func add(_ event: String, _ detail: String, dedupe: Bool = false) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if dedupe, last[event] == detail { return false }
        guard total < AppDiagOutbox.launchLimit else { return false }
        let cap: Int = AppDiagOutbox.caps[event] ?? AppDiagOutbox.defaultCap
        let count: Int = counts[event, default: 0]
        guard count <= cap else { return false }
        counts[event] = count + 1
        if count == cap {
            append("limit", "no more \(event) events this launch: \(cap) logged")
            return false
        }
        last[event] = detail
        append(event, detail)
        return true
    }

    private func append(_ event: String, _ detail: String) {
        let text: String = detail.count > AppDiagOutbox.detailLimit ? String(detail.prefix(AppDiagOutbox.detailLimit - 1)) + "…" : detail
        let at: Double = (now().timeIntervalSince1970 * 1000).rounded()
        queue.append(AppDiagEvent(app: app, build: build, launch: launch, seq: nextSeq, at: at, event: event, detail: text))
        nextSeq += 1
        total += 1
        if queue.count > AppDiagOutbox.queueLimit {
            queue.removeFirst(queue.count - AppDiagOutbox.queueLimit)
        }
        dirty = true
    }

    public var first: AppDiagEvent? {
        lock.lock()
        defer { lock.unlock() }
        return queue.first
    }

    public var pending: [AppDiagEvent] {
        lock.lock()
        defer { lock.unlock() }
        return queue
    }

    public func sent(_ event: AppDiagEvent) {
        lock.lock()
        defer { lock.unlock() }
        guard let index = queue.firstIndex(where: { $0.launch == event.launch && $0.seq == event.seq }) else { return }
        queue.remove(at: index)
        dirty = true
    }

    public func save() {
        guard let file else { return }
        saving.lock()
        defer { saving.unlock() }
        lock.lock()
        let changed: Bool = dirty
        let snapshot: [AppDiagEvent] = queue
        dirty = false
        lock.unlock()
        guard changed else { return }
        if snapshot.isEmpty {
            try? FileManager.default.removeItem(at: file)
            return
        }
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        try? data.write(to: file, options: .atomic)
    }
}

public struct RunRecord: Codable, Equatable, Sendable {
    public var launch: String
    public var build: String
    public var startedAt: Double
    public var beatAt: Double
    public var phase: String
    public var clean: Bool = false
    public var hangSince: Double? = nil
    public var hangLast: Double? = nil
    public var hangStack: String? = nil
    public var memoryMB: Int? = nil
    public var crumbs: [String] = []
    public var lastWin: String? = nil
    public var bootTime: Double? = nil
    public var imageBase: UInt64? = nil
    public var imageSize: UInt64? = nil
    public var imageUUID: String? = nil

    public static let crumbLimit: Int = 10

    public init(launch: String, build: String, startedAt: Double, phase: String = "launching") {
        self.launch = launch
        self.build = build
        self.startedAt = startedAt
        self.beatAt = startedAt
        self.phase = phase
    }

    public mutating func crumb(_ text: String) {
        crumbs.append(text)
        if crumbs.count > RunRecord.crumbLimit {
            crumbs.removeFirst(crumbs.count - RunRecord.crumbLimit)
        }
    }

    public static func load(_ url: URL) -> RunRecord? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(RunRecord.self, from: data)
    }

    public func save(_ url: URL) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

public struct CrashMark: Equatable, Sendable {
    public static let magic: UInt64 = 0x4352_4557_4352_5348
    public static let frameLimit: Int = 256

    public var signal: Int32
    public var frames: [UInt64]

    public init(signal: Int32, frames: [UInt64]) {
        self.signal = signal
        self.frames = frames
    }

    public static func parse(_ data: Data) -> CrashMark? {
        guard data.count >= 24 else { return nil }
        let words: [UInt64] = stride(from: 0, to: data.count - data.count % 8, by: 8).map { (offset: Int) -> UInt64 in
            var value: UInt64 = 0
            for index in 0..<8 {
                value |= UInt64(data[data.startIndex + offset + index]) << (8 * UInt64(index))
            }
            return value
        }
        guard words[0] == magic, words[1] > 0, words[1] < 64 else { return nil }
        let count: Int = Int(min(words[2], UInt64(frameLimit)))
        let frames: [UInt64] = Array(words.dropFirst(3).prefix(count))
        return CrashMark(signal: Int32(words[1]), frames: frames)
    }

    public static func encode(signal: Int32, frames: [UInt64]) -> Data {
        var data: Data = Data()
        for word in [magic, UInt64(signal), UInt64(frames.count)] + frames {
            for index in 0..<8 {
                data.append(UInt8((word >> (8 * UInt64(index))) & 0xff))
            }
        }
        return data
    }

    public static func name(_ signal: Int32) -> String {
        switch signal {
        case 4: return "SIGILL"
        case 5: return "SIGTRAP"
        case 6: return "SIGABRT"
        case 8: return "SIGFPE"
        case 10: return "SIGBUS"
        case 11: return "SIGSEGV"
        case 12: return "SIGSYS"
        case 15: return "SIGTERM"
        default: return "signal \(signal)"
        }
    }

    public static func meaning(_ signal: Int32) -> String {
        switch signal {
        case 4: return "illegal instruction"
        case 5: return "a Swift runtime trap: force unwrap of nil, array index out of range, fatalError or similar"
        case 6: return "abort: an uncaught exception or a failed assertion"
        case 8: return "arithmetic error"
        case 10: return "bad memory access"
        case 11: return "bad memory access"
        case 12: return "bad system call"
        case 15: return "asked to terminate"
        default: return "unknown"
        }
    }
}

public enum AppDiagText {
    public static func duration(_ seconds: Double) -> String {
        let value: Double = max(0, seconds)
        if value < 1 { return "\(Int((value * 1000).rounded())) ms" }
        if value < 10 { return String(format: "%.1f s", value) }
        if value < 90 { return "\(Int(value.rounded())) s" }
        let whole: Int = Int(value.rounded())
        if whole < 3600 { return String(format: "%dm %02ds", whole / 60, whole % 60) }
        if whole < 86400 { return String(format: "%dh %02dm", whole / 3600, (whole % 3600) / 60) }
        return "\(whole / 86400)d \((whole % 86400) / 3600)h"
    }

    public static func megabytes(_ bytes: UInt64) -> String {
        let mb: Double = Double(bytes) / 1_048_576
        if mb >= 1024 { return String(format: "%.1f GB", mb / 1024) }
        return "\(Int(mb.rounded())) MB"
    }

    public static func frame(_ index: Int, image: String, offset: UInt64, symbol: String? = nil, delta: UInt64 = 0) -> String {
        var line: String = "\(index) \(image) +0x\(String(offset, radix: 16))"
        if let symbol, !symbol.isEmpty {
            let name: String = symbol.count > 160 ? String(symbol.prefix(159)) + "…" : symbol
            line += " \(name) + \(delta)"
        }
        return line
    }

    public static func parts(_ lines: [String], limit: Int = AppDiagOutbox.detailLimit - 100) -> [String] {
        var parts: [String] = []
        var current: [String] = []
        var size: Int = 0
        for line in lines {
            if !current.isEmpty && size + line.count + 1 > limit {
                parts.append(current.joined(separator: "\n"))
                current = []
                size = 0
            }
            current.append(line)
            size += line.count + 1
        }
        if !current.isEmpty {
            parts.append(current.joined(separator: "\n"))
        }
        guard parts.count > 1 else { return parts }
        return parts.enumerated().map { (index: Int, part: String) -> String in
            index == 0 ? part : "part \(index + 1) of \(parts.count)\n\(part)"
        }
    }
}

public enum PreviousRun {
    public enum Outcome: String, Equatable, Sendable {
        case quit
        case crash
        case terminated
        case hung
        case background
        case vanished
    }

    public struct Verdict: Equatable, Sendable {
        public var outcome: Outcome
        public var summary: String
        public var report: Bool
        public var lines: [String]
    }

    public static func judge(_ record: RunRecord, crash: CrashMark?, exception: String?, platform: String, now: Date, bootTime: Double?, crashAt: Double? = nil) -> Verdict {
        let ran: String = AppDiagText.duration((record.beatAt - record.startedAt) / 1000)
        let silent: String = AppDiagText.duration(now.timeIntervalSince1970 - record.beatAt / 1000)
        let device: String = platform == "mac" ? "Mac" : "iPhone"
        let restarted: Bool = {
            guard let before = record.bootTime, let current = bootTime else { return false }
            return abs(before - current) > 5
        }()
        var context: [String] = []
        if let exception, !exception.isEmpty { context.append("exception: \(exception)") }
        context.append("phase: \(record.phase) · build \(record.build) · launch \(record.launch)")
        if let memory = record.memoryMB { context.append("memory at the last heartbeat: \(memory) MB") }
        if !record.crumbs.isEmpty { context.append("last steps: \(record.crumbs.joined(separator: " → "))") }
        if let win = record.lastWin { context.append("last window: \(win)") }
        if restarted { context.append("the \(device) restarted since") }
        if let crash {
            let name: String = CrashMark.name(crash.signal)
            let end: Double = crashAt.flatMap { (at: Double) -> Double? in at >= record.beatAt && at <= now.timeIntervalSince1970 * 1000 ? at : nil } ?? record.beatAt
            let ran: String = AppDiagText.duration((end - record.startedAt) / 1000)
            if crash.signal == 15 {
                let quiet: Bool = platform != "mac" && record.phase == "background"
                return Verdict(outcome: .terminated, summary: "terminated by \(name) after running \(ran), while \(record.phase)", report: !quiet, lines: context)
            }
            return Verdict(outcome: .crash, summary: "crashed: \(name) (\(CrashMark.meaning(crash.signal))) after running \(ran), while \(record.phase)", report: true, lines: context)
        }
        if let since = record.hangSince {
            let last: Double = max(record.hangLast ?? record.beatAt, since)
            var lines: [String] = context
            if let stack = record.hangStack, !stack.isEmpty { lines.append(stack) }
            return Verdict(outcome: .hung, summary: "ended while the main thread was hung for at least \(AppDiagText.duration((last - since) / 1000)) (force quit or killed), after running \(ran)", report: true, lines: lines)
        }
        if record.clean {
            return Verdict(outcome: .quit, summary: "quit normally after running \(ran)", report: false, lines: [])
        }
        if platform != "mac", record.phase == "background" {
            return Verdict(outcome: .background, summary: "ended in the background after running \(ran) (iOS reclaims apps; normal)", report: false, lines: [])
        }
        let how: String = platform == "mac" ? "force quit, killed, a crash the app could not catch, logout or power loss" : "swiped away, killed by iOS, or a crash the app could not catch"
        return Verdict(outcome: .vanished, summary: "ended without quitting while \(record.phase) (\(how)); last sign of life \(silent) before this launch, after running \(ran)", report: true, lines: context)
    }
}

public enum MetricStack {
    public static func frames(json: Data, limit: Int = 40) -> [String] {
        guard let root = try? JSONSerialization.jsonObject(with: json) as? [String: Any], let stacks = root["callStacks"] as? [[String: Any]], !stacks.isEmpty else { return [] }
        let stack: [String: Any] = stacks.first(where: { ($0["threadAttributed"] as? Bool) == true }) ?? stacks[0]
        guard let roots = stack["callStackRootFrames"] as? [[String: Any]] else { return [] }
        var lines: [String] = []
        var frame: [String: Any]? = roots.first
        while let current = frame, lines.count < limit {
            let image: String = current["binaryName"] as? String ?? "?"
            let offset: UInt64 = (current["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value ?? 0
            lines.append(AppDiagText.frame(lines.count, image: image, offset: offset))
            frame = (current["subFrames"] as? [[String: Any]])?.first
        }
        return lines
    }
}

public struct WindowGeometry: Sendable {
    public static let catalystScale: Double = 0.77

    public var zoom: Double
    public var window: CGSize
    public var safeTop: Double
    public var rootFrame: CGRect
    public var rootBounds: CGSize
    public var rootScale: Double
    public var screen: CGSize
    public var screenScale: Double
    public var state: String
    public var nsFrame: CGRect?
    public var nsContent: CGSize?
    public var nsScreen: CGRect?
    public var nsVisible: CGRect?
    public var nsBacking: Double?
    public var fullScreen: Bool
    public var minimum: CGSize?
    public var windows: Int
    public var inside: CGRect?

    public init(zoom: Double, window: CGSize, safeTop: Double, rootFrame: CGRect, rootBounds: CGSize, rootScale: Double, screen: CGSize, screenScale: Double, state: String, nsFrame: CGRect? = nil, nsContent: CGSize? = nil, nsScreen: CGRect? = nil, nsVisible: CGRect? = nil, nsBacking: Double? = nil, fullScreen: Bool = false, minimum: CGSize? = nil, windows: Int = 1, inside: CGRect? = nil) {
        self.zoom = zoom
        self.window = window
        self.safeTop = safeTop
        self.rootFrame = rootFrame
        self.rootBounds = rootBounds
        self.rootScale = rootScale
        self.screen = screen
        self.screenScale = screenScale
        self.state = state
        self.nsFrame = nsFrame
        self.nsContent = nsContent
        self.nsScreen = nsScreen
        self.nsVisible = nsVisible
        self.nsBacking = nsBacking
        self.fullScreen = fullScreen
        self.minimum = minimum
        self.windows = windows
        self.inside = inside
    }

    public var problems: [String] {
        var found: [String] = []
        let tolerance: Double = 1
        let expected: CGRect = CGRect(origin: .zero, size: window)
        if !WindowGeometry.close(rootFrame, expected, tolerance) {
            found.append("root frame \(WindowGeometry.rect(rootFrame)) is not the window \(WindowGeometry.size(window))")
        }
        if abs(rootScale - zoom) > 0.001 {
            found.append("root scale \(WindowGeometry.number(rootScale)) is not the zoom \(WindowGeometry.number(zoom))")
        }
        if abs(rootBounds.width * zoom - window.width) > tolerance || abs(rootBounds.height * zoom - window.height) > tolerance {
            found.append("root bounds \(WindowGeometry.size(rootBounds)) × zoom is not the window \(WindowGeometry.size(window))")
        }
        if let inside, let beyond = WindowGeometry.beyond(inside, CGRect(origin: .zero, size: rootBounds), tolerance: 1.5) {
            found.append("the root's content \(WindowGeometry.rect(inside)) is past the root bounds \(WindowGeometry.size(rootBounds)) (\(beyond))")
        }
        if let ratio = ratios {
            if abs(ratio.width - ratio.height) > 0.01 || abs(ratio.width - WindowGeometry.catalystScale) > 0.02 {
                found.append("UIKit window \(WindowGeometry.size(window)) out of step with the AppKit window \(WindowGeometry.size(nsContent ?? .zero)) (ratio \(WindowGeometry.ratio(ratio.width))/\(WindowGeometry.ratio(ratio.height)), expected \(WindowGeometry.catalystScale))")
            }
        }
        if !fullScreen, let frame = nsFrame, let visible = nsVisible {
            if frame.width > visible.width + tolerance || frame.height > visible.height + tolerance {
                found.append("window \(WindowGeometry.size(frame.size)) larger than the screen's visible \(WindowGeometry.size(visible.size))")
            } else if frame.minX < visible.minX - tolerance || frame.minY < visible.minY - tolerance || frame.maxX > visible.maxX + tolerance || frame.maxY > visible.maxY + tolerance {
                found.append("window \(WindowGeometry.rect(frame)) partly off the screen's visible \(WindowGeometry.rect(visible))")
            }
        }
        return found
    }

    public var ratios: CGSize? {
        guard let content = nsContent, window.width > 0, window.height > 0, content.width > 0, content.height > 0 else { return nil }
        return CGSize(width: content.width / window.width, height: content.height / window.height)
    }

    public var line: String {
        var parts: [String] = []
        parts.append("zoom \(WindowGeometry.number(zoom))")
        parts.append("ui \(WindowGeometry.size(window))")
        parts.append("root \(WindowGeometry.rect(rootFrame)) bounds \(WindowGeometry.size(rootBounds)) ×\(WindowGeometry.number(rootScale))")
        if let inside { parts.append("inside \(WindowGeometry.rect(inside))") }
        parts.append("safe-top \(WindowGeometry.number(safeTop))")
        if let frame = nsFrame { parts.append("ns \(WindowGeometry.rect(frame))") }
        if let content = nsContent { parts.append("content \(WindowGeometry.size(content))") }
        if let ratio = ratios { parts.append("ratio \(WindowGeometry.ratio(ratio.width))/\(WindowGeometry.ratio(ratio.height))") }
        if let screen = nsScreen { parts.append("screen \(WindowGeometry.rect(screen))@\(WindowGeometry.number(nsBacking ?? screenScale))") } else { parts.append("screen \(WindowGeometry.size(screen))@\(WindowGeometry.number(screenScale))") }
        if let visible = nsVisible { parts.append("visible \(WindowGeometry.rect(visible))") }
        if let minimum { parts.append("min \(WindowGeometry.size(minimum))") }
        if fullScreen { parts.append("full-screen") }
        if windows != 1 { parts.append("windows \(windows)") }
        parts.append(state)
        return parts.joined(separator: " · ")
    }

    public var key: String {
        var copy: WindowGeometry = self
        if let frame = copy.nsFrame { copy.nsFrame = CGRect(origin: .zero, size: frame.size) }
        return copy.line
    }

    static func beyond(_ inner: CGRect, _ outer: CGRect, tolerance: Double) -> String? {
        let edges: [(String, Double)] = [
            ("left", Double(outer.minX - inner.minX)),
            ("top", Double(outer.minY - inner.minY)),
            ("right", Double(inner.maxX - outer.maxX)),
            ("bottom", Double(inner.maxY - outer.maxY)),
        ]
        let past: [String] = edges.filter { $0.1 > tolerance }.map { "\($0.0) by \(number($0.1))" }
        return past.isEmpty ? nil : past.joined(separator: ", ")
    }

    static func close(_ a: CGRect, _ b: CGRect, _ tolerance: Double) -> Bool {
        abs(a.minX - b.minX) <= tolerance && abs(a.minY - b.minY) <= tolerance && abs(a.width - b.width) <= tolerance && abs(a.height - b.height) <= tolerance
    }

    static func number(_ value: Double) -> String {
        let rounded: Double = (value * 100).rounded() / 100
        if rounded == rounded.rounded() { return String(Int(rounded)) }
        return String(rounded)
    }

    static func ratio(_ value: Double) -> String {
        String(format: "%.3f", value)
    }

    static func size(_ size: CGSize) -> String {
        "\(number(Double(size.width)))x\(number(Double(size.height)))"
    }

    static func rect(_ rect: CGRect) -> String {
        "\(number(Double(rect.minX))),\(number(Double(rect.minY))) \(size(rect.size))"
    }
}

public struct ChatPaneGeometry: Sendable, Equatable {
    public struct Part: Sendable, Equatable {
        public var name: String
        public var frame: CGRect

        public init(name: String, frame: CGRect) {
            self.name = name
            self.frame = frame
        }
    }

    public static let tolerance: Double = 1.5

    public var zoom: Double
    public var root: CGSize
    public var parts: [Part]
    public var listContent: Double?
    public var listWidth: Double?
    public var chain: [Part]

    public init(zoom: Double, root: CGSize, parts: [Part], listContent: Double? = nil, listWidth: Double? = nil, chain: [Part] = []) {
        self.zoom = zoom
        self.root = root
        self.parts = parts
        self.listContent = listContent
        self.listWidth = listWidth
        self.chain = chain
    }

    public var problems: [String] {
        var found: [String] = []
        let space: CGRect = CGRect(origin: .zero, size: root)
        for part in parts {
            if let beyond = WindowGeometry.beyond(part.frame, space, tolerance: ChatPaneGeometry.tolerance) {
                found.append("\(part.name) \(WindowGeometry.rect(part.frame)) is past the root \(WindowGeometry.size(root)) (\(beyond))")
            }
        }
        if let content = listContent, let width = listWidth, content > width + ChatPaneGeometry.tolerance {
            found.append("the list's content is \(WindowGeometry.number(content)) wide, wider than the list's \(WindowGeometry.number(width))")
        }
        if !found.isEmpty {
            let outside: [Part] = chain.filter { WindowGeometry.beyond($0.frame, space, tolerance: ChatPaneGeometry.tolerance) != nil }
            if !outside.isEmpty {
                found.append("past the root above the chat: " + outside.map { "\($0.name) \(WindowGeometry.rect($0.frame))" }.joined(separator: " < "))
            }
        }
        return found
    }

    public var line: String {
        var pieces: [String] = []
        pieces.append("zoom \(WindowGeometry.number(zoom))")
        pieces.append("root \(WindowGeometry.size(root))")
        for part in parts {
            pieces.append("\(part.name) \(WindowGeometry.rect(part.frame))")
        }
        if let content = listContent, let width = listWidth {
            pieces.append("list content \(WindowGeometry.number(content)) in \(WindowGeometry.number(width))")
        }
        return pieces.joined(separator: " · ")
    }
}
