import Foundation
import Observation

public enum PresentationAction: String, Sendable {
    case sync, pause, resume, stop
}

public struct DemoFieldRules: Decodable, Hashable, Sendable {
    public let maxLength: Int
    public let numeric: Bool
    public static let standard = DemoFieldRules(maxLength: 256, numeric: false)

    public func problem(for text: String) -> String? {
        guard !text.contains("\0") else { return "Remove the null character." }
        guard text.utf16.count <= maxLength else { return "Use at most \(maxLength) characters." }
        if numeric && !text.isEmpty && (Double(text)?.isFinite != true ||
            text.range(of: #"^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\z"#, options: .regularExpression) == nil) {
            return "Enter a valid number."
        }
        return nil
    }
}

public struct DemoDraft {
    private var value = SecretValue("")
    public var editing = false
    public var text: String {
        get { value.text }
        set { value = SecretValue(newValue) }
    }

    public init() {}

    public mutating func submit(using rules: DemoFieldRules, apply: (SecretValue) -> Bool) {
        guard editing, rules.problem(for: text) == nil else { return }
        if apply(value) { editing = false }
    }
}

public enum DemoInput: Hashable, Sendable {
    case click(x: Int, y: Int)
    case scroll(x: Int, y: Int, dy: Int)
    case fill(field: Int, value: SecretValue)
    case back, forward, take, release

    public static func pointer(at point: CGPoint, in size: CGSize, scroll: CGFloat? = nil) -> Self? {
        guard size.width.isFinite, size.height.isFinite, point.x >= 0, point.x < size.width,
              point.y >= 0, point.y < size.height else { return nil }
        let x = min(959, Int(point.x / size.width * 960))
        let y = min(599, Int(point.y / size.height * 600))
        guard let scroll else { return .click(x: x, y: y) }
        guard scroll.isFinite else { return nil }
        let dy = Int(max(-1200, min(1200, (scroll / size.height * 600).rounded())))
        return dy == 0 ? nil : .scroll(x: x, y: y, dy: dy)
    }

    func allowed(in demo: PresentationFrame.Demo) -> Bool {
        switch self {
        case .click(let x, let y): return (0..<960).contains(x) && (0..<600).contains(y)
        case .scroll(let x, let y, let dy):
            return (0..<960).contains(x) && (0..<600).contains(y) && dy != 0 && (-1200...1200).contains(dy)
        case .fill(let field, let value):
            return demo.caller == true && field == demo.field && (demo.fieldRules ?? .standard).problem(for: value.text) == nil
        case .take: return demo.caller == false
        case .release: return demo.caller == true
        case .back, .forward: return true
        }
    }

    func json(epoch: Int) -> JSONValue {
        var object: [String: JSONValue] = ["epoch": .number(Double(epoch))]
        switch self {
        case .click(let x, let y), .scroll(let x, let y, _):
            object["x"] = .number(Double(x))
            object["y"] = .number(Double(y))
            if case .scroll(_, _, let dy) = self {
                object["op"] = "scroll"
                object["dy"] = .number(Double(dy))
            } else {
                object["op"] = "click"
            }
        case .fill(let field, let value):
            object["op"] = "fill"
            object["field"] = .number(Double(field))
            object["value"] = .string(value.text)
        case .back: object["op"] = "back"
        case .forward: object["op"] = "forward"
        case .take: object["op"] = "take"
        case .release: object["op"] = "release"
        }
        return .object(object)
    }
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
    public var presentationSwitchPending: Bool {
        guard let id = session?.callId, let floor = calls[id]?.floor else { return true }
        return press != nil || floor.pendingSpeaker != nil || floor.pendingVersion != nil
    }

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
        public let local: Bool?
        public let jpeg: String
        public let cursor: Cursor?
        public let paused: Bool
        public let action: String
        public let epoch: Int?
        public let caller: Bool?
        public let field: Int?
        public let fieldRules: DemoFieldRules?

        public var localEpoch: Int? {
            guard local == true, jpeg.isEmpty, caller != nil, cursor == nil, field == nil, fieldRules == nil,
                  let epoch, epoch > 0, epoch < 9_007_199_254_740_992 else { return nil }
            return epoch
        }

        public var inputEpoch: Int? {
            guard local != true, !paused, !jpeg.isEmpty, let caller, let epoch, epoch > 0, epoch < 9_007_199_254_740_992 else { return nil }
            if let field, !caller || field <= 0 || field >= 9_007_199_254_740_992 { return nil }
            if let fieldRules, field == nil || !(0...256).contains(fieldRules.maxLength) { return nil }
            return epoch
        }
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
    public struct Selection: Encodable, Hashable, Sendable {
        public let layer: String
        public let object: Int
    }

    public fileprivate(set) var selection: Selection?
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
        if let layer = selection?.layer, change.kind == .clear ||
            (change.kind == .replace && change.layer?.id == layer) ||
            (change.kind == .erase && change.ids?.contains(layer) == true) {
            selection = nil
        }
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
    private var recovering = false
    private var switching = false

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

    public func bind(_ next: PresentationRoute?, switching: Bool = false) -> ClientFrame? {
        if self.switching != switching { self.switching = switching }
        guard next != route else { return nil }
        if let route, let next, route.callId == next.callId, route.roomId == next.roomId, route.socket == next.socket {
            guard next.floorVersion >= route.floorVersion else { return nil }
            let switched = !route.sameFloor(as: next)
            if switched, let active { retired.insert(active.id) }
            if switched || !next.online {
                active?.frozen = true
                drawing?.selection = nil
            }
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
        guard !switching, active.kind == .demo, let demo else { return nil }
        if action == .pause && demo.paused || action == .resume && !demo.paused { return nil }
        return active.route.control(action, id: active.id)
    }

    public func selectDrawing(_ message: JSONValue, for presented: LivePresentation) -> ClientFrame? {
        guard !reviewing, !recovering, let route, route.online, presented.route.sameFloor(as: route),
              active == presented, !presented.frozen, presented.kind == .drawing, let drawing,
              message.objectValue?.count == 5, message["crewSheet"] == 1, message["type"] == "select",
              drawing.rev > 0, message["rev"]?.intValue == drawing.rev else { return nil }
        let selection: LiveDrawing.Selection?
        if message["layer"] == .null, message["object"] == .null {
            selection = nil
        } else {
            guard let layer = message["layer"]?.stringValue, layer.utf8.count <= 32,
                  layer.range(of: #"^[a-z0-9][a-z0-9-]*\z"#, options: .regularExpression) != nil,
                  drawing.sheet.layers.contains(where: { $0.id == layer }),
                  let object = message["object"]?.intValue, (0..<400).contains(object) else { return nil }
            selection = LiveDrawing.Selection(layer: layer, object: object)
        }
        self.drawing?.selection = selection
        return .callDrawingSelection(callId: route.callId, floorVersion: route.floorVersion,
                                     id: presented.id, rev: drawing.rev, selection: selection)
    }

    public func localEpoch(for presented: LivePresentation) -> Int? {
        guard !switching, !reviewing, !recovering, let route, route.online, presented.kind == .demo,
              !presented.frozen, presented == active, presented.route.callId == route.callId,
              presented.route.sameFloor(as: route), let demo, !demo.paused else { return nil }
        return demo.localEpoch
    }

    public func payload(_ message: LocalDemoMessage, for presented: LivePresentation) -> LocalDemoData? {
        guard message.callId == presented.route.callId, message.id == presented.id,
              message.floorVersion == presented.route.floorVersion, message.agentId == presented.presenter.agentId,
              message.data.epoch == localEpoch(for: presented) else { return nil }
        return message.data
    }

    public func localInput(_ message: JSONValue, epoch: Int, for presented: LivePresentation) -> ClientFrame? {
        guard localEpoch(for: presented) == epoch, var fields = message.objectValue else { return nil }
        if let sent = fields["epoch"], sent.intValue != epoch { return nil }
        fields["epoch"] = .number(Double(epoch))
        guard let data = LocalDemoData(.object(fields)) else { return nil }
        return .localDemo(callId: presented.route.callId, floorVersion: presented.route.floorVersion, id: presented.id, data: data)
    }

    public func localControl(_ action: LocalDemoControl, epoch: Int, for presented: LivePresentation) -> ClientFrame? {
        if action == .take && demo?.caller != false || action == .release && demo?.caller != true { return nil }
        return localInput(["op": .string(action.rawValue)], epoch: epoch, for: presented)
    }

    public func canSendDemoInput(for presented: LivePresentation) -> Bool {
        guard !switching, !reviewing, !recovering, let route, route.online else { return false }
        return active == presented && !presented.frozen && presented.kind == .demo &&
            presented.route.sameFloor(as: route) && demo?.inputEpoch != nil
    }

    public func input(_ input: DemoInput, epoch: Int, for presented: LivePresentation) -> ClientFrame? {
        guard canSendDemoInput(for: presented), let route,
              let demo, epoch == demo.inputEpoch, input.allowed(in: demo) else { return nil }
        return .demoInput(callId: route.callId, floorVersion: route.floorVersion, id: presented.id, epoch: epoch, input: input)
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
                var next = LiveDrawing(sheet: sheet, rev: frame.rev, animate: frame.event == .start)
                if current, let drawing, let selection = drawing.selection,
                   let layer = drawing.sheet.layers.first(where: { $0.id == selection.layer }),
                   sheet.layers.contains(layer) {
                    next.selection = selection
                }
                drawing = next
                demo = nil
            }
        case .demo:
            guard let image = frame.demo, image.jpeg.utf8.count <= 700_000 else { return recover() }
            guard image.local != true || image.localEpoch != nil else { return recover() }
            if current, let demo, (demo.local == true) != (image.local == true) { return recover() }
            if current, let old = demo?.localEpoch, let incoming = image.localEpoch, incoming < old { return nil }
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
        previousDrawing?.selection = nil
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
