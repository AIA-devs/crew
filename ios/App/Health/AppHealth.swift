import Foundation
import UIKit
import Darwin
import CrewKit

final class AppHealth: @unchecked Sendable {
    static let shared: AppHealth = AppHealth()

    let app: String
    let build: String
    let launch: String
    private let lock: NSLock = NSLock()
    private let saveQueue: DispatchQueue = DispatchQueue(label: "crew.health.save", qos: .utility)
    private var record: RunRecord
    private var wokeAt: Date?
    private var outbox: AppDiagOutbox?
    private var connection: CrewConnection?
    private var folder: URL?
    private var started: Bool = false
    private var saveScheduled: Bool = false
    private var watchdog: HangWatchdog?
    private var pressure: DispatchSourceMemoryPressure?
    private var observers: [NSObjectProtocol] = []

    private init() {
        #if targetEnvironment(macCatalyst)
        app = "mac"
        #else
        app = "iphone"
        #endif
        let version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let number: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        build = "\(version) (\(number))"
        launch = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased()
        record = RunRecord(launch: launch, build: build, startedAt: (Date().timeIntervalSince1970 * 1000).rounded())
    }

    private func file(_ name: String) -> URL? {
        folder?.appendingPathComponent(name)
    }

    @MainActor
    func start(connection: CrewConnection) {
        guard !started else { return }
        started = true
        self.connection = connection
        let manager: FileManager = FileManager.default
        if let support = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let folder: URL = support.appendingPathComponent("CrewHealth", isDirectory: true)
            try? manager.createDirectory(at: folder, withIntermediateDirectories: true)
            self.folder = folder
        }
        let runURL: URL? = file("run.json")
        let crashURL: URL? = file("crash.bin")
        let exceptionURL: URL? = file("exception.txt")
        let previous: RunRecord? = runURL.flatMap { RunRecord.load($0) }
        let crash: CrashMark? = crashURL.flatMap { try? Data(contentsOf: $0) }.flatMap { CrashMark.parse($0) }
        let crashAt: Double? = crash == nil ? nil : crashURL.flatMap { (url: URL) -> Double? in
            (try? manager.attributesOfItem(atPath: url.path)[.modificationDate] as? Date).map { ($0.timeIntervalSince1970 * 1000).rounded() }
        }
        let exception: String? = exceptionURL.flatMap { try? String(contentsOf: $0, encoding: .utf8) }
        if let exceptionURL {
            try? manager.removeItem(at: exceptionURL)
        }
        let outbox: AppDiagOutbox = AppDiagOutbox(app: app, build: build, launch: launch, file: file("outbox.json"))
        self.outbox = outbox
        let image: MainImage? = StackSampler.codeImage
        let boot: Double? = StackSampler.bootTime()
        let phase: String = AppHealth.phaseName(UIApplication.shared.applicationState)
        lock.lock()
        record.bootTime = boot
        record.imageBase = image?.base
        record.imageSize = image?.size
        record.imageUUID = image?.uuid
        record.phase = phase
        record.crumb("launch \(phase)")
        lock.unlock()
        if let crashURL, let exceptionURL {
            CrashTrap.install(markPath: crashURL.path, exceptionPath: exceptionURL.path)
        }
        persist()
        let verdict: PreviousRun.Verdict? = previous.map { (before: RunRecord) -> PreviousRun.Verdict in
            PreviousRun.judge(before, crash: crash, exception: exception, platform: app, now: Date(), bootTime: boot, crashAt: crashAt)
        }
        log("launch", launchText(image: image, previous: verdict))
        if let previous, let verdict, verdict.report {
            var lines: [String] = [verdict.summary] + verdict.lines
            if let crash, !crash.frames.isEmpty {
                let sameBoot: Bool = previous.bootTime.map { (before: Double) -> Bool in abs(before - (boot ?? 0)) < 5 } ?? false
                let old: (base: UInt64, size: UInt64, uuid: String?)? = previous.imageBase.flatMap { (base: UInt64) -> (base: UInt64, size: UInt64, uuid: String?)? in
                    previous.imageSize.map { (size: UInt64) -> (base: UInt64, size: UInt64, uuid: String?) in (base, size, previous.imageUUID) }
                }
                lines.append("stack of the crashed thread\(sameBoot ? "" : " (system frames unresolved: the device restarted)"):")
                lines.append(contentsOf: StackSampler.describe(crash.frames, old: old, resolve: sameBoot))
            }
            log("previous-run", lines: lines)
        }
        Task.detached {
            await connection.attachAppDiags(outbox)
        }
        let watchdog: HangWatchdog = HangWatchdog(health: self, main: pthread_mach_thread_np(pthread_self()))
        self.watchdog = watchdog
        watchdog.setRelaxed(phase == "background" && app != "mac")
        watchdog.start()
        MetricsReporter.shared.start()
        watchPressure()
        observeLifecycle()
        #if DEBUG
        HealthTestHooks.arm()
        #endif
    }

    private func launchText(image: MainImage?, previous: PreviousRun.Verdict?) -> String {
        var parts: [String] = ["Crew \(build) \(app)"]
        parts.append(ProcessInfo.processInfo.operatingSystemVersionString)
        #if targetEnvironment(macCatalyst)
        parts.append(StackSampler.sysctlText("hw.model") ?? "?")
        #else
        parts.append(StackSampler.sysctlText("hw.machine") ?? "?")
        #endif
        #if arch(arm64)
        parts.append("arm64")
        #else
        parts.append(StackSampler.translated() ? "x86_64 under Rosetta" : "x86_64")
        #endif
        parts.append("\(AppDiagText.megabytes(ProcessInfo.processInfo.physicalMemory)) RAM")
        #if DEBUG
        parts.append("debug build")
        #endif
        parts.append("previous run: \(previous?.summary ?? "none recorded")")
        var text: String = parts.joined(separator: " · ")
        if let image {
            text += "\nbinary \(image.name) \(image.uuid) at 0x\(String(image.base, radix: 16))"
        }
        return text
    }

    func log(_ event: String, _ detail: String, dedupe: Bool = false) {
        guard let outbox, outbox.add(event, detail, dedupe: dedupe) else { return }
        flush()
    }

    func log(_ event: String, lines: [String]) {
        for (index, part) in AppDiagText.parts(lines).enumerated() {
            log(index == 0 ? event : "\(event)-stack", part)
        }
    }

    private func flush() {
        if let connection {
            Task.detached {
                await connection.flushAppDiags()
            }
        }
        lock.lock()
        let scheduled: Bool = saveScheduled
        saveScheduled = true
        lock.unlock()
        guard !scheduled else { return }
        saveQueue.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self else { return }
            self.lock.lock()
            self.saveScheduled = false
            self.lock.unlock()
            self.outbox?.save()
        }
    }

    func crumb(_ text: String) {
        lock.lock()
        record.crumb(text)
        lock.unlock()
    }

    func crumbs() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return record.crumbs
    }

    func setLastWin(_ text: String) {
        lock.lock()
        record.lastWin = text
        lock.unlock()
        persist()
    }

    func beat() {
        let memory: UInt64? = StackSampler.footprint()
        lock.lock()
        record.beatAt = (Date().timeIntervalSince1970 * 1000).rounded()
        if let memory {
            record.memoryMB = Int(memory >> 20)
        }
        lock.unlock()
        persist()
    }

    func hangStarted(since: Date, stack: String, cpu: String) {
        lock.lock()
        record.hangSince = (since.timeIntervalSince1970 * 1000).rounded()
        record.hangLast = (Date().timeIntervalSince1970 * 1000).rounded()
        record.hangStack = "\(cpu)\n\(stack)"
        lock.unlock()
        beat()
    }

    func hangBeat() {
        lock.lock()
        record.hangLast = (Date().timeIntervalSince1970 * 1000).rounded()
        lock.unlock()
        beat()
    }

    func hangEnded() {
        lock.lock()
        record.hangSince = nil
        record.hangLast = nil
        record.hangStack = nil
        lock.unlock()
        persist()
    }

    private func persist() {
        guard let url = file("run.json") else { return }
        lock.lock()
        let copy: RunRecord = record
        lock.unlock()
        saveQueue.async {
            copy.save(url)
        }
    }

    func woke() {
        lock.lock()
        wokeAt = Date()
        lock.unlock()
    }

    var age: String {
        lock.lock()
        let started: Date = Date(timeIntervalSince1970: record.startedAt / 1000)
        let woke: Date? = wokeAt
        lock.unlock()
        let now: Date = Date()
        let wake: String = woke.map { "\(AppDiagText.duration(now.timeIntervalSince($0))) ago" } ?? "none this launch"
        return "launched \(AppDiagText.duration(now.timeIntervalSince(started))) ago, last wake \(wake)"
    }

    private func setPhase(_ phase: String) {
        lock.lock()
        record.phase = phase
        record.crumb(phase)
        lock.unlock()
        if phase == "foreground", app != "mac" { woke() }
        watchdog?.setRelaxed(phase == "background" && app != "mac")
        persist()
    }

    private func terminating() {
        lock.lock()
        record.clean = true
        record.phase = "quitting"
        record.beatAt = (Date().timeIntervalSince1970 * 1000).rounded()
        let copy: RunRecord = record
        lock.unlock()
        saveQueue.sync {
            if let url = file("run.json") {
                copy.save(url)
            }
            outbox?.save()
        }
    }

    private static func phaseName(_ state: UIApplication.State) -> String {
        switch state {
        case .active: return "active"
        case .inactive: return "inactive"
        case .background: return "background"
        @unknown default: return "unknown"
        }
    }

    private func observeLifecycle() {
        let center: NotificationCenter = NotificationCenter.default
        let phases: [(Notification.Name, String)] = [
            (UIApplication.didBecomeActiveNotification, "active"),
            (UIApplication.willResignActiveNotification, "inactive"),
            (UIApplication.didEnterBackgroundNotification, "background"),
            (UIApplication.willEnterForegroundNotification, "foreground"),
        ]
        for (name, phase) in phases {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] (_: Notification) in
                self?.setPhase(phase)
            })
        }
        observers.append(center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] (_: Notification) in
            self?.terminating()
        })
        observers.append(center.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] (_: Notification) in
            guard let self else { return }
            let footprint: String = StackSampler.footprint().map { AppDiagText.megabytes($0) } ?? "?"
            self.log("memory-pressure", "memory warning from the system · footprint \(footprint)")
        })
    }

    private func watchPressure() {
        let source: DispatchSourceMemoryPressure = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: DispatchQueue.global(qos: .utility))
        source.setEventHandler { [weak self] in
            guard let self, let event = self.pressure?.data else { return }
            let level: String = event.contains(.critical) ? "critical" : event.contains(.warning) ? "warning" : "normal"
            let footprint: String = StackSampler.footprint().map { AppDiagText.megabytes($0) } ?? "?"
            self.log("memory-pressure", "system memory pressure \(level) · footprint \(footprint)")
        }
        source.resume()
        pressure = source
    }
}
