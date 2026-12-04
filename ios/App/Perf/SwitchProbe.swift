#if CREW_PERF
import Foundation
import QuartzCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
final class SwitchProbe: NSObject, UIGestureRecognizerDelegate {
    static let shared: SwitchProbe = SwitchProbe()
    static let span: CFTimeInterval = 1.5
    static let scrollSpan: CFTimeInterval = 3
    static let hitch: CFTimeInterval = 0.025
    static let shotOffsets: [CFTimeInterval] = [0.03, 0.1, 0.17, 0.24, 0.5]

    private struct Trial {
        var serial: Int
        var agentId: String
        var via: String
        var down: CFTimeInterval?
        var up: CFTimeInterval?
        var action: CFTimeInterval
        var appear: CFTimeInterval?
        var frame: CFTimeInterval?
        var move: CFTimeInterval?
        var pane: Int = 0
        var shoot: Bool = false
        var shots: Int = 0
        var ticks: [CFTimeInterval] = []
        var pings: [[CFTimeInterval]] = []
        var counts: [String: Int] = [:]
        var spent: [String: CFTimeInterval] = [:]
    }

    private weak var model: CrewModel?
    private var trial: Trial?
    private var serial: Int = 0
    private var panes: Int = 0
    private var link: CADisplayLink?
    private var pinger: DispatchSourceTimer?
    private var shown: String?
    private var down: CFTimeInterval?
    private var up: CFTimeInterval?
    private var watched: NSHashTable<UIWindow> = NSHashTable<UIWindow>.weakObjects()
    private var cycle: Task<Void, Never>?

    func start(model: CrewModel) {
        guard self.model == nil else { return }
        self.model = model
        NotificationCenter.default.addObserver(self, selector: #selector(windowBecameKey(_:)), name: UIWindow.didBecomeKeyNotification, object: nil)
        watchWindows()
        #if targetEnvironment(macCatalyst)
        let platform: String = "mac"
        #else
        let platform: String = "iphone"
        #endif
        emit(["probe": "start", "platform": platform])
        cycle = Task { @MainActor [weak self] in
            await self?.run(model: model)
        }
    }

    func begin(_ agentId: String, via: String) {
        let now: CFTimeInterval = CACurrentMediaTime()
        guard agentId != shown || trial != nil else { return }
        finish()
        serial += 1
        var next = Trial(serial: serial, agentId: agentId, via: via, action: now)
        if let up, now - up < 1 {
            next.up = up
            next.down = down
        }
        trial = next
        startLink()
    }

    func pane(_ way: String) {
        finish()
        serial += 1
        panes += 1
        var next = Trial(serial: serial, agentId: way, via: "pane", action: CACurrentMediaTime())
        next.pane = panes
        next.shoot = SwitchProbe.shotPanes.contains(panes)
        if let up, next.action - up < 1 {
            next.up = up
            next.down = down
        }
        trial = next
        startLink()
        startPinger()
    }

    func scrolled() {
        guard trial?.via != "scroll" else { return }
        finish()
        serial += 1
        trial = Trial(serial: serial, agentId: shown ?? "", via: "scroll", action: CACurrentMediaTime())
        startLink()
        startPinger()
    }

    @objc private func wheel(_ pan: UIPanGestureRecognizer) {
        if pan.state == .began {
            scrolled()
        }
    }

    func moved() {
        guard var current = trial, current.via == "pane", current.move == nil else { return }
        current.move = CACurrentMediaTime()
        trial = current
    }

    func appeared(_ agentId: String) {
        shown = agentId
        guard var current = trial, current.via != "pane", current.agentId == agentId, current.appear == nil else { return }
        current.appear = CACurrentMediaTime()
        trial = current
    }

    func note(_ name: String) {
        guard trial != nil else { return }
        trial?.counts[name, default: 0] += 1
    }

    func spend(_ name: String, since start: CFTimeInterval) {
        guard trial != nil else { return }
        trial?.counts[name, default: 0] += 1
        trial?.spent[name, default: 0] += CACurrentMediaTime() - start
    }

    func touched(down at: CFTimeInterval) {
        down = at
    }

    func touched(up at: CFTimeInterval) {
        up = at
    }

    @objc private func windowBecameKey(_ note: Notification) {
        watchWindows()
    }

    private func watchWindows() {
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            for window in scene.windows where !watched.contains(window) {
                watched.add(window)
                let watcher = ProbeTouchWatcher()
                watcher.cancelsTouchesInView = false
                watcher.delaysTouchesBegan = false
                watcher.delaysTouchesEnded = false
                watcher.delegate = self
                window.addGestureRecognizer(watcher)
                let scroller = UIPanGestureRecognizer(target: self, action: #selector(wheel(_:)))
                scroller.allowedScrollTypesMask = .all
                scroller.allowedTouchTypes = []
                scroller.cancelsTouchesInView = false
                scroller.delaysTouchesBegan = false
                scroller.delaysTouchesEnded = false
                scroller.delegate = self
                window.addGestureRecognizer(scroller)
            }
        }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    private func startLink() {
        guard link == nil else { return }
        let next = CADisplayLink(target: self, selector: #selector(tick(_:)))
        next.add(to: .main, forMode: .common)
        link = next
    }

    private func stopLink() {
        link?.invalidate()
        link = nil
    }

    private func startPinger() {
        guard pinger == nil else { return }
        let next: DispatchSourceTimer = SwitchProbe.makePinger()
        next.resume()
        pinger = next
    }

    private func stopPinger() {
        pinger?.cancel()
        pinger = nil
    }

    nonisolated private static func makePinger() -> DispatchSourceTimer {
        let timer: DispatchSourceTimer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInteractive))
        timer.schedule(deadline: .now(), repeating: .milliseconds(4), leeway: .milliseconds(1))
        timer.setEventHandler {
            let sent: CFTimeInterval = CACurrentMediaTime()
            DispatchQueue.main.async {
                let received: CFTimeInterval = CACurrentMediaTime()
                MainActor.assumeIsolated {
                    SwitchProbe.shared.pinged(sent: sent, received: received)
                }
            }
        }
        return timer
    }

    private func pinged(sent: CFTimeInterval, received: CFTimeInterval) {
        guard trial != nil, received - sent > 0.008 else { return }
        trial?.pings.append([sent, received - sent])
    }

    @objc private func tick(_ sender: CADisplayLink) {
        let now: CFTimeInterval = CACurrentMediaTime()
        guard var current = trial else {
            stopLink()
            stopPinger()
            return
        }
        current.ticks.append(now)
        if current.frame == nil, let appear = current.appear, now > appear {
            current.frame = now
        } else if current.frame == nil, current.via == "pane" || current.via == "scroll" {
            current.frame = now
        }
        trial = current
        if current.shoot, let move = current.move, current.shots < SwitchProbe.shotOffsets.count, now - move >= SwitchProbe.shotOffsets[current.shots] {
            trial?.shots += 1
            shoot(pane: current.pane, way: current.agentId, after: now - move)
        }
        if now - current.action > (current.via == "scroll" ? SwitchProbe.scrollSpan : SwitchProbe.span) {
            finish()
        }
    }

    private static var shotPanes: Set<Int> {
        let list: String = UserDefaults.standard.string(forKey: "crewPerfShots") ?? ""
        return Set(list.split(separator: ",").compactMap { Int($0) })
    }

    private func shoot(pane: Int, way: String, after: CFTimeInterval) {
        let windows: [UIWindow] = watched.allObjects
        guard let window = windows.first(where: { $0.isKeyWindow }) ?? windows.first else { return }
        let started: CFTimeInterval = CACurrentMediaTime()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image: UIImage = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        let cost: Double = ((CACurrentMediaTime() - started) * 10_000).rounded() / 10
        let at: Int = Int((after * 1000).rounded())
        let name: String = "pane\(pane < 10 ? "0" : "")\(pane)-\(way)-\(at)ms.jpg"
        DispatchQueue.global(qos: .utility).async {
            guard let data: Data = image.jpegData(compressionQuality: 0.8) else { return }
            let line: Data = Data("CREWSHOT \(name) ".utf8) + data.base64EncodedData() + Data("\n".utf8)
            DispatchQueue.main.async {
                FileHandle.standardOutput.write(line)
            }
        }
        emit(["probe": "shot", "pane": pane, "way": way, "after": at, "cost": cost, "name": name])
    }

    private func finish() {
        guard let current = trial else { return }
        trial = nil
        stopLink()
        stopPinger()
        report(current)
    }

    private func report(_ trial: Trial) {
        let origin: CFTimeInterval = trial.up ?? trial.action
        func ms(_ value: CFTimeInterval?) -> Any {
            guard let value else { return NSNull() }
            return ((value - origin) * 10_000).rounded() / 10
        }
        var hitches: [[Double]] = []
        var busy: Double = 0
        var longest: Double = 0
        var settled: CFTimeInterval = trial.action
        var previous: CFTimeInterval = trial.action
        for tick in trial.ticks {
            let gap: CFTimeInterval = tick - previous
            if gap > SwitchProbe.hitch {
                let length: Double = (gap * 10_000).rounded() / 10
                hitches.append([((previous - origin) * 10_000).rounded() / 10, length])
                busy += length
                longest = max(longest, length)
                settled = tick
            }
            previous = tick
        }
        var spent: [String: Double] = [:]
        for (name, value) in trial.spent {
            spent[name] = (value * 10_000).rounded() / 10
        }
        var record: [String: Any] = [
            "probe": trial.via == "pane" || trial.via == "scroll" ? trial.via : "switch",
            "n": trial.serial,
            "agent": trial.agentId,
            "via": trial.via,
            "origin": trial.up ?? trial.action,
            "down": ms(trial.down),
            "up": ms(trial.up),
            "action": ms(trial.action),
            "appear": ms(trial.appear),
            "frame": ms(trial.frame),
            "settled": ms(settled),
            "busy": (busy * 10).rounded() / 10,
            "longest": longest,
            "hitches": Array(hitches.prefix(16)),
            "frames": trial.ticks.count,
            "counts": trial.counts,
            "spent": spent,
        ]
        if trial.via == "pane" || trial.via == "scroll" {
            record["move"] = ms(trial.move)
            record["ticks"] = trial.ticks.map { (tick: CFTimeInterval) -> Double in
                ((tick - origin) * 10_000).rounded() / 10
            }
            record["pings"] = trial.pings.map { (ping: [CFTimeInterval]) -> [Double] in
                [((ping[0] - origin) * 10_000).rounded() / 10, (ping[1] * 10_000).rounded() / 10]
            }
        }
        emit(record)
    }

    private func emit(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        var line = Data("CREWPERF ".utf8)
        line.append(data)
        line.append(Data("\n".utf8))
        FileHandle.standardOutput.write(line)
    }

    private func run(model: CrewModel) async {
        let defaults = UserDefaults.standard
        let deadline: Date = Date().addingTimeInterval(90)
        while !(model.state.ready && model.state.connection == .open) {
            if Date() > deadline {
                emit(["probe": "not-ready"])
                return
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        emit(["probe": "ready", "agents": model.state.agents.map(\.id)])
        guard let list = defaults.string(forKey: "crewPerfCycle"), !list.isEmpty else { return }
        let agents: [String] = list.split(separator: ",").map { String($0) }
        let count: Int = defaults.integer(forKey: "crewPerfCount") > 0 ? defaults.integer(forKey: "crewPerfCount") : 12
        let gap: Double = defaults.double(forKey: "crewPerfGap") > 0 ? defaults.double(forKey: "crewPerfGap") : 1.8
        let delay: Double = defaults.double(forKey: "crewPerfDelay") > 0 ? defaults.double(forKey: "crewPerfDelay") : 4
        try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
        emit(["probe": "cycle-start", "count": count])
        var index: Int = 0
        for _ in 0..<count {
            var agentId: String = agents[index % agents.count]
            index += 1
            if agentId == shown {
                agentId = agents[index % agents.count]
                index += 1
            }
            begin(agentId, via: "auto")
            model.calls.chatRequest = ChatRequest(agentId: agentId)
            try? await Task.sleep(nanoseconds: UInt64(gap * 1_000_000_000))
        }
        finish()
        emit(["probe": "cycle-done"])
    }
}

final class ProbeTouchWatcher: UIGestureRecognizer {
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let at: CFTimeInterval = touches.first?.timestamp ?? event.timestamp
        MainActor.assumeIsolated {
            SwitchProbe.shared.touched(down: at)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        let at: CFTimeInterval = touches.first?.timestamp ?? event.timestamp
        MainActor.assumeIsolated {
            SwitchProbe.shared.touched(up: at)
        }
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
    }
}
#endif
