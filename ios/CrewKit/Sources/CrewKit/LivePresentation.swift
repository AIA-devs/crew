import Foundation
import Observation

public enum PresentationAction: String, Sendable {
    case sync, pause, resume, stop
}

public struct PresentationRoute: Hashable, Sendable {
    public let callId: String
    public let presenter: RoomSeat
    public let floorVersion: Int
    var roomId: String?
    var socket: URL?
    var online = true

    func sameFloor(as other: Self) -> Bool {
        floorVersion == other.floorVersion && presenter.agentId == other.presenter.agentId &&
            presenter.environment?.name == other.presenter.environment?.name
    }

    func control(_ action: PresentationAction, id: String? = nil) -> ClientFrame {
        .callPresent(callId: callId, floorVersion: floorVersion, id: id, action: action)
    }
}

extension CallMachine {
    public var presentationRoute: PresentationRoute? {
        guard let session, !session.moving,
              let id = session.callId, let call = calls[id], call.status == .active else { return nil }
        let speaker = call.floor?.activeSpeaker ?? call.room?.first(where: { $0.state == .here && $0.agentId == call.agentId })
            ?? RoomSeat(agentId: call.agentId, name: names[call.agentId] ?? call.agentId, state: .here)
        return PresentationRoute(callId: id, presenter: speaker, floorVersion: call.floor?.floorVersion ?? 0,
                                 roomId: call.floor?.roomId, socket: socket, online: connected && !awaitingSnapshot)
    }
}

public struct LivePresentation: Identifiable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case drawing, demo
    }

    public let id: String
    public let route: PresentationRoute
    public let kind: Kind
    public let title: String
    public var presenter: RoomSeat { route.presenter }
    public fileprivate(set) var frozen = false
}

public struct PresentationFrame: Decodable, Hashable, Sendable {
    enum Event: String, Decodable, Sendable {
        case start, update, snapshot, end
    }

    public struct Layer: Codable, Hashable, Sendable {
        public let id: String
        public let svg: String
        public let at: Double?

        var valid: Bool { !id.isEmpty && id.utf8.count <= 32 && !svg.isEmpty && svg.utf8.count <= 16 * 1024 }
    }

    public struct Sheet: Codable, Hashable, Sendable {
        public let kind: LivePresentation.Kind
        public var title: String?
        public var layers: [Layer]
        public var focus: String?

        var valid: Bool {
            kind == .drawing && layers.count <= 120 && layers.allSatisfy(\.valid) &&
                Set(layers.map(\.id)).count == layers.count && withinBudget
        }

        private var withinBudget: Bool { layers.reduce(0) { $0 + $1.svg.utf8.count } <= 512 * 1024 }

        mutating func apply(_ change: Operation) -> Bool {
            switch change.kind {
            case .add:
                guard let layer = change.layer, layer.valid, layers.count < 120, !layers.contains(where: { $0.id == layer.id }) else { return false }
                layers.append(layer)
                focus = nil
                return withinBudget
            case .replace:
                guard let layer = change.layer, layer.valid, let index = layers.firstIndex(where: { $0.id == layer.id }) else { return false }
                layers[index] = layer
                return withinBudget
            case .erase:
                guard let ids = change.ids else { return false }
                let erased = Set(ids)
                layers.removeAll { erased.contains($0.id) }
                if let focus, erased.contains(focus) { self.focus = nil }
            case .clear:
                layers.removeAll()
                focus = nil
            case .title:
                title = change.title
            case .focus:
                if let id = change.id, !layers.contains(where: { $0.id == id }) { return false }
                focus = change.id
            }
            return true
        }
    }

    public struct Operation: Codable, Hashable, Sendable {
        public enum Kind: String, Codable, Sendable {
            case add, replace, erase, clear, title, focus
        }

        public let kind: Kind
        public let layer: Layer?
        public let ids: [String]?
        public let title: String?
        public let id: String?
    }

    public struct Cursor: Decodable, Hashable, Sendable {
        public let x: Double
        public let y: Double
        public let click: Int
    }

    public struct Demo: Decodable, Hashable, Sendable {
        public let jpeg: String
        public let cursor: Cursor?
        public let paused: Bool
        public let action: String
    }

    let callId: String
    let agentId: String
    let floorVersion: Int
    let id: String
    let rev: Int
    let title: String
    let kind: LivePresentation.Kind
    let event: Event
    let sheet: Sheet?
    let op: Operation?
    let demo: Demo?
}

public struct LiveDrawing: Sendable {
    public private(set) var sheet: PresentationFrame.Sheet
    public private(set) var rev: Int
    private let started: Date?
    public var animate: Bool { started.map { Date().timeIntervalSince($0) < 1 } ?? false }
    private var recent: [PresentationFrame.Operation] = []

    init(sheet: PresentationFrame.Sheet, rev: Int, animate: Bool) {
        self.sheet = sheet
        self.rev = rev
        self.started = animate ? Date() : nil
    }

    mutating func apply(_ change: PresentationFrame.Operation) -> Bool {
        guard sheet.apply(change) else { return false }
        rev += 1
        recent.append(change)
        if recent.count > 24 { recent.removeFirst() }
        return true
    }

    public func operations(after previous: Int) -> [PresentationFrame.Operation]? {
        guard previous >= 0, previous <= rev, rev - previous <= recent.count else { return nil }
        return Array(recent.suffix(rev - previous))
    }
}

@MainActor
@Observable
public final class PresentationDisplay {
    public private(set) var active: LivePresentation?
    public private(set) var previous: LivePresentation?
    public private(set) var reviewing = false
    public private(set) var drawing: LiveDrawing?
    public private(set) var demo: PresentationFrame.Demo?
    @ObservationIgnored private var previousDrawing: LiveDrawing?
    @ObservationIgnored private var previousDemo: PresentationFrame.Demo?
    @ObservationIgnored private var route: PresentationRoute?
    @ObservationIgnored private var retired = Set<String>()
    @ObservationIgnored private var revision: Int = 0
    @ObservationIgnored private var recovering: Bool = false

    public init() {}

    public var main: LivePresentation? { reviewing ? previous : active }
    public var thumbnail: LivePresentation? { reviewing ? active : previous }

    public func swap() {
        if previous != nil { reviewing.toggle() }
    }

    public func drawing(for presentation: LivePresentation) -> LiveDrawing? {
        if presentation.id == active?.id { return drawing }
        return presentation.id == previous?.id ? previousDrawing : nil
    }

    public func demo(for presentation: LivePresentation) -> PresentationFrame.Demo? {
        if presentation.id == active?.id { return demo }
        return presentation.id == previous?.id ? previousDemo : nil
    }

    public func bind(_ next: PresentationRoute?) -> ClientFrame? {
        guard next != route else { return nil }
        if let route, let next, route.callId == next.callId, route.roomId == next.roomId, route.socket == next.socket {
            guard next.floorVersion >= route.floorVersion else { return nil }
            let switched = !route.sameFloor(as: next)
            if switched, let active { retired.insert(active.id) }
            if switched || !next.online { active?.frozen = true }
            if !switched, route.online == next.online {
                self.route = next
                return nil
            }
        } else {
            clear()
            retired.removeAll()
        }
        route = next
        recovering = false
        guard let next, next.online else { return nil }
        return next.control(.sync)
    }

    public func control(_ action: PresentationAction, for presented: LivePresentation) -> ClientFrame? {
        guard let active, !active.frozen, !presented.frozen, active.id == presented.id, active.route == presented.route else { return nil }
        if action == .sync { return active.route.control(.sync) }
        guard active.kind == .demo, let demo else { return nil }
        if action == .pause && demo.paused || action == .resume && !demo.paused { return nil }
        return active.route.control(action, id: active.id)
    }

    public func receive(_ frame: PresentationFrame) -> ClientFrame? {
        guard let route, route.online, route.callId == frame.callId, route.floorVersion == frame.floorVersion else { return nil }
        if frame.event == .end && frame.id.isEmpty && frame.agentId.isEmpty && frame.rev == 0 {
            recovering = false
            if let active, active.route.sameFloor(as: route) {
                retired.insert(active.id)
                clear(restorePrevious: true)
            }
            return nil
        }
        guard route.presenter.agentId == frame.agentId, !frame.id.isEmpty, !retired.contains(frame.id),
              frame.rev >= 0, frame.rev < 9_007_199_254_740_992 else { return nil }
        let current = active?.id == frame.id
        if frame.event == .end {
            if current && frame.rev < revision { return nil }
            retired.insert(frame.id)
            if current { clear(restorePrevious: true) }
            return nil
        }
        if current {
            let restored = frame.event == .snapshot && (active?.frozen == true || recovering) && frame.rev == revision
            guard active?.kind == frame.kind, frame.rev > revision || restored else { return nil }
        } else if frame.event == .update {
            return recover()
        }
        switch frame.kind {
        case .drawing:
            if frame.event == .update {
                guard frame.rev == revision + 1, let change = frame.op, var next = drawing, next.apply(change) else { return recover() }
                drawing = next
            } else {
                guard let sheet = frame.sheet, sheet.valid else { return recover() }
                if !current { remember() }
                drawing = LiveDrawing(sheet: sheet, rev: frame.rev, animate: frame.event == .start)
                demo = nil
            }
        case .demo:
            guard let image = frame.demo, image.jpeg.utf8.count <= 700_000 else { return recover() }
            if let point = image.cursor, !(0...960).contains(point.x) || !(0...600).contains(point.y) { return recover() }
            if !current {
                remember()
                drawing = nil
            }
            demo = image
        }
        if !current, let active { retired.insert(active.id) }
        let presentation = LivePresentation(id: frame.id, route: route, kind: frame.kind, title: frame.title)
        if active != presentation { active = presentation }
        revision = frame.rev
        recovering = false
        return nil
    }

    private func recover() -> ClientFrame? {
        guard !recovering else { return nil }
        recovering = true
        return route?.control(.sync)
    }

    private func remember() {
        reviewing = false
        guard var active else { return }
        active.frozen = true
        previous = active
        previousDrawing = drawing
        previousDemo = demo
    }

    private func clear(restorePrevious: Bool = false) {
        active = restorePrevious ? previous : nil
        drawing = restorePrevious ? previousDrawing : nil
        demo = restorePrevious ? previousDemo : nil
        previous = nil
        previousDrawing = nil
        previousDemo = nil
        reviewing = false
        revision = 0
        recovering = false
    }
}
