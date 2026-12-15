import Foundation

public struct FlockKind: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let bird = FlockKind(rawValue: "bird")
    public static let sub = FlockKind(rawValue: "sub")
    public static let bg = FlockKind(rawValue: "bg")
    public static let linked = FlockKind(rawValue: "linked")
    public static let delegate = FlockKind(rawValue: "delegate")
    public static let helper = FlockKind(rawValue: "helper")
    public static let task = FlockKind(rawValue: "task")
    public static let outside = FlockKind(rawValue: "outside")
}

public enum FlockStatus: String, Codable, Hashable, Sendable, CaseIterable {
    case running
    case waiting
    case queued
    case idle
    case done
    case failed
    case stopped

    public init(lenient raw: String?) {
        self = raw.flatMap(FlockStatus.init(rawValue:)) ?? .idle
    }

    public var isFinished: Bool { self == .done || self == .failed || self == .stopped }
}

public struct FlockNode: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var parent: String?
    public var agentId: String
    public var kind: FlockKind
    public var title: String
    public var status: FlockStatus
    public var background: Bool
    public var activity: String?
    public var link: String?
    public var startedAt: String?
    public var endedAt: String?
    public var more: Int

    public init(id: String, parent: String? = nil, agentId: String, kind: FlockKind, title: String, status: FlockStatus = .idle, background: Bool = false, activity: String? = nil, link: String? = nil, startedAt: String? = nil, endedAt: String? = nil, more: Int = 0) {
        self.id = id
        self.parent = parent
        self.agentId = agentId
        self.kind = kind
        self.title = title
        self.status = status
        self.background = background
        self.activity = activity
        self.link = link
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.more = more
    }

    public static func birdId(_ agentId: String) -> String { "agent:\(agentId)" }

    public var isBird: Bool { kind == .bird }
    public var linkURL: URL? { FlockNode.safeURL(link) }

    public static func safeURL(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host?.isEmpty == false else { return nil }
        return url
    }

    enum CodingKeys: String, CodingKey {
        case id, parent, agentId, kind, title, status, background, activity, link, startedAt, endedAt, more
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = FlockNode.line(c.lenient(String.self, .id)) ?? ""
        guard !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "a node without id")
        }
        let kind = FlockKind(rawValue: c.lenient(String.self, .kind) ?? "")
        var agentId = FlockNode.line(c.lenient(String.self, .agentId)) ?? ""
        if agentId.isEmpty, kind == .bird, id.hasPrefix("agent:") { agentId = String(id.dropFirst(6)) }
        guard !agentId.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .agentId, in: c, debugDescription: "a node without agentId")
        }
        self.id = id
        self.agentId = agentId
        self.kind = kind
        parent = FlockNode.line(c.lenient(String.self, .parent))
        title = FlockNode.line(c.lenient(String.self, .title)) ?? ""
        status = FlockStatus(lenient: c.lenient(String.self, .status))
        background = c.lenient(Bool.self, .background) ?? false
        activity = FlockNode.line(c.lenient(String.self, .activity))
        link = FlockNode.line(c.lenient(String.self, .link))
        startedAt = FlockNode.line(c.lenient(String.self, .startedAt))
        endedAt = FlockNode.line(c.lenient(String.self, .endedAt))
        more = max(0, c.lenient(Int.self, .more) ?? 0)
    }

    static func line(_ text: String?) -> String? {
        guard let text else { return nil }
        let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return flat.isEmpty ? nil : flat
    }
}

public struct FlockLink: Codable, Hashable, Sendable {
    public var from: String
    public var to: String
    public var kind: String
    public var count: Int
    public var lastAt: String

    public static let peer: String = "peer"
    public static let thread: String = "thread"

    public init(from: String, to: String, kind: String = FlockLink.thread, count: Int = 1, lastAt: String = "") {
        self.from = from
        self.to = to
        self.kind = kind
        self.count = count
        self.lastAt = lastAt
    }

    enum CodingKeys: String, CodingKey {
        case from, to, kind, count, lastAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let from = FlockNode.line(c.lenient(String.self, .from)), let to = FlockNode.line(c.lenient(String.self, .to)), from != to else {
            throw DecodingError.dataCorruptedError(forKey: .from, in: c, debugDescription: "a link without both ends")
        }
        self.from = from
        self.to = to
        kind = c.lenient(String.self, .kind) ?? FlockLink.thread
        count = max(1, c.lenient(Int.self, .count) ?? 1)
        lastAt = c.lenient(String.self, .lastAt) ?? ""
    }
}

public struct FlockTree: Codable, Hashable, Sendable {
    public var at: String
    public var nodes: [FlockNode]
    public var links: [FlockLink]

    public init(at: String = "", nodes: [FlockNode] = [], links: [FlockLink] = []) {
        self.at = at
        self.nodes = nodes
        self.links = links
    }

    enum CodingKeys: String, CodingKey {
        case at, nodes, links
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let nodes = c.lenient([Lossy<FlockNode>].self, .nodes) else {
            throw DecodingError.dataCorruptedError(forKey: .nodes, in: c, debugDescription: "a tree without nodes")
        }
        at = c.lenient(String.self, .at) ?? ""
        self.nodes = nodes.compactMap(\.value)
        links = (c.lenient([Lossy<FlockLink>].self, .links) ?? []).compactMap(\.value)
    }
}

public struct FlockCounts: Hashable, Sendable {
    public var birds: Int = 0
    public var running: Int = 0
    public var background: Int = 0
    public var waiting: Int = 0
    public var helpers: Int = 0

    public init(birds: Int = 0, running: Int = 0, background: Int = 0, waiting: Int = 0, helpers: Int = 0) {
        self.birds = birds
        self.running = running
        self.background = background
        self.waiting = waiting
        self.helpers = helpers
    }
}

public struct FlockForest: Hashable, Sendable {
    public let birds: [FlockNode]
    public let nodes: [String: FlockNode]
    private let kids: [String: [String]]

    public init(_ tree: FlockTree) {
        var nodes: [String: FlockNode] = [:]
        var order: [String] = []
        for node in tree.nodes where nodes[node.id] == nil {
            nodes[node.id] = node
            order.append(node.id)
        }
        var birds: [FlockNode] = []
        var kids: [String: [String]] = [:]
        for id in order {
            guard var node = nodes[id] else { continue }
            if node.isBird {
                node.parent = nil
                nodes[id] = node
                birds.append(node)
                continue
            }
            let birdId = FlockNode.birdId(node.agentId)
            var parent = node.parent.flatMap { nodes[$0] != nil && $0 != id ? $0 : nil } ?? birdId
            if nodes[parent] == nil {
                nodes[id] = nil
                continue
            }
            if parent != birdId, FlockForest.loops(from: parent, to: id, nodes: nodes) { parent = birdId }
            node.parent = parent
            nodes[id] = node
            kids[parent, default: []].append(id)
        }
        self.birds = birds
        self.nodes = nodes
        self.kids = kids
    }

    private static func loops(from start: String, to id: String, nodes: [String: FlockNode]) -> Bool {
        var seen: Set<String> = []
        var current: String? = start
        while let at = current, !seen.contains(at) {
            if at == id { return true }
            seen.insert(at)
            current = nodes[at]?.parent
        }
        return current != nil
    }

    public func children(of id: String) -> [FlockNode] {
        (kids[id] ?? []).compactMap { nodes[$0] }
    }

    public func node(_ id: String) -> FlockNode? { nodes[id] }

    public func descendants(of id: String) -> [(node: FlockNode, depth: Int)] {
        var out: [(node: FlockNode, depth: Int)] = []
        var seen: Set<String> = [id]
        func walk(_ parent: String, _ depth: Int) {
            for child in children(of: parent) where !seen.contains(child.id) {
                seen.insert(child.id)
                out.append((child, depth))
                walk(child.id, depth + 1)
            }
        }
        walk(id, 1)
        return out
    }

    public func strongest(under id: String) -> FlockBranchStyle {
        var best: FlockBranchStyle = .finished
        for (node, _) in descendants(of: id) {
            let style = FlockBranchStyle.of(node)
            if style.rank > best.rank { best = style }
        }
        return best
    }

    public var counts: FlockCounts {
        var counts = FlockCounts(birds: birds.count)
        for node in nodes.values where !node.isBird {
            if node.status == .waiting { counts.waiting += 1 }
            if node.status == .running {
                if node.background { counts.background += 1 } else { counts.running += 1 }
            }
            if node.kind == .helper || node.kind == .delegate, !node.status.isFinished { counts.helpers += 1 }
        }
        for bird in birds where bird.status == .waiting { counts.waiting += 1 }
        for bird in birds where bird.status == .running { counts.running += 1 }
        return counts
    }
}

public enum FlockBranchStyle: String, Hashable, Sendable {
    case live
    case waiting
    case background
    case quiet
    case finished

    public var rank: Int {
        switch self {
        case .live: return 5
        case .waiting: return 4
        case .background: return 3
        case .quiet: return 2
        case .finished: return 1
        }
    }

    public var flows: Bool { self == .live || self == .background }

    public static func of(_ node: FlockNode) -> FlockBranchStyle {
        switch node.status {
        case .running: return node.background ? .background : .live
        case .waiting: return .waiting
        case .queued: return .background
        case .idle: return .quiet
        case .done, .failed, .stopped: return .finished
        }
    }

    public static func strongest(_ a: FlockBranchStyle, _ b: FlockBranchStyle) -> FlockBranchStyle {
        a.rank >= b.rank ? a : b
    }
}

public enum FlockTone: String, Hashable, Sendable {
    case work
    case background
    case wait
    case quiet
    case error

    public static func of(_ node: FlockNode) -> FlockTone {
        switch node.status {
        case .running: return node.background ? .background : .work
        case .queued: return .background
        case .waiting: return .wait
        case .failed: return .error
        case .idle, .done, .stopped: return .quiet
        }
    }
}

public enum FlockText {
    public static let title: String = "Flock"
    public static func hint(desk: Bool) -> String {
        desk ? "Click a circle to open its thread in T3, right-click it for details. Drag or scroll to move around; pinch or hold ⌘ and scroll to zoom." : "Tap a circle to open its thread in T3, touch and hold it for details. Drag to move around, pinch to zoom, double-tap to zoom in."
    }

    public static let loading: String = "Looking for the birds…"
    public static let empty: String = "No sub-agents right now"
    public static let fresh: TimeInterval = 10 * 60

    public static func kind(_ kind: FlockKind) -> String {
        switch kind {
        case .bird: return "Super agent"
        case .sub: return "Sub-agent"
        case .bg: return "Background job"
        case .linked: return "Linked thread"
        case .delegate: return "Delegated task"
        case .helper: return "Claude sub-agent"
        case .task: return "Background shell"
        case .outside: return "Thread outside Crew"
        default: return "Thread"
        }
    }

    public static func status(_ node: FlockNode) -> String {
        switch node.status {
        case .running: return node.background ? "In the background" : "Running"
        case .waiting: return "Needs you"
        case .queued: return "Starting"
        case .idle: return "Idle"
        case .done: return "Done"
        case .failed: return "Failed"
        case .stopped: return "Stopped"
        }
    }

    public static func age(_ seconds: TimeInterval) -> String {
        let s = max(0, seconds)
        if s < 60 { return "now" }
        if s < 3600 { return "\(Int(s / 60)) min" }
        if s < 86400 { return "\(Int(s / 3600)) h" }
        return "\(Int(s / 86400)) d"
    }

    public static func since(_ iso: String?, now: Date) -> String? {
        guard let iso, let date = CrewDate.parse(iso) else { return nil }
        return age(now.timeIntervalSince(date))
    }

    public static func state(_ node: FlockNode, now: Date) -> String {
        let label = status(node)
        if node.status.isFinished {
            guard let ago = since(node.endedAt, now: now) else { return label }
            return ago == "now" ? "\(label) just now" : "\(label) \(ago) ago"
        }
        if node.status == .running, let running = since(node.startedAt, now: now), running != "now" {
            return "\(label) · \(running)"
        }
        return label
    }

    public static func more(_ count: Int) -> String {
        count == 1 ? "+1 finished" : "+\(count) finished"
    }

    public static func messages(_ count: Int) -> String {
        count == 1 ? "1 message" : "\(count) messages"
    }

    public static func link(_ link: FlockLink, now: Date) -> String {
        guard let ago = since(link.lastAt, now: now) else { return messages(link.count) }
        return "\(messages(link.count)) · \(ago == "now" ? "just now" : "\(ago) ago")"
    }

    public static func isFresh(_ link: FlockLink, now: Date) -> Bool {
        guard let date = CrewDate.parse(link.lastAt) else { return false }
        return now.timeIntervalSince(date) < fresh
    }

    public static func summary(_ counts: FlockCounts) -> String {
        var parts: [String] = [counts.birds == 1 ? "1 bird" : "\(counts.birds) birds"]
        if counts.running > 0 { parts.append("\(counts.running) running") }
        if counts.background > 0 { parts.append("\(counts.background) in the background") }
        if counts.waiting > 0 { parts.append(counts.waiting == 1 ? "1 needs you" : "\(counts.waiting) need you") }
        if counts.running == 0 && counts.background == 0 && counts.waiting == 0 { parts.append("all quiet") }
        return parts.joined(separator: " · ")
    }

    public static func accessibility(_ node: FlockNode, now: Date) -> String {
        var parts: [String] = [node.title.isEmpty ? kind(node.kind) : node.title, kind(node.kind), state(node, now: now)]
        if let activity = node.activity { parts.append(activity) }
        if node.more > 0 { parts.append(more(node.more)) }
        return parts.joined(separator: ". ")
    }

    public static func wrap(_ text: String, width: Int, lines: Int) -> [String] {
        guard width > 1, lines > 0 else { return [] }
        var words: [Substring] = text.split(whereSeparator: { $0 == " " || $0.isNewline })
        var out: [String] = []
        var current: String = ""
        var cut: Bool = false
        while !words.isEmpty {
            let word = words.removeFirst()
            let joined = current.isEmpty ? String(word) : current + " " + word
            if joined.count <= width {
                current = joined
                continue
            }
            if current.isEmpty {
                current = String(word.prefix(width))
                words.insert(word.dropFirst(width), at: 0)
            } else {
                words.insert(word, at: 0)
            }
            out.append(current)
            current = ""
            if out.count == lines {
                cut = !words.isEmpty
                break
            }
        }
        if !current.isEmpty { out.append(current) }
        if cut, let last = out.last {
            var room: Substring = Substring(last)
            if room.count >= width {
                room = room.prefix(width - 1)
                if let space = room.lastIndex(of: " ") { room = room[..<space] }
            }
            out[out.count - 1] = room.trimmingCharacters(in: .whitespaces) + "…"
        }
        return out
    }
}

public enum FlockTint {
    public static let fallback: [UInt32] = [0x5B5BD6, 0x1E9E57, 0xD98200, 0x0A78BD, 0xB13D78, 0x0F8C8C, 0xC2410C, 0x7C3AED]

    public static func rgb(agent: AgentView?, agentId: String, catalog: LookCatalog?) -> UInt32 {
        if let look = agent?.look ?? agent?.baseLook, let color = catalog?.color(look.color), let rgb = color.baseRGB {
            return rgb
        }
        var hash: UInt32 = 5381
        for byte in agentId.utf8 { hash = (hash &* 33) &+ UInt32(byte) }
        return fallback[Int(hash % UInt32(fallback.count))]
    }
}

public struct FlockPoint: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    public static let zero: FlockPoint = FlockPoint(x: 0, y: 0)

    public static func polar(_ radius: Double, _ angle: Double) -> FlockPoint {
        FlockPoint(x: radius * cos(angle), y: radius * sin(angle))
    }

    public static func + (a: FlockPoint, b: FlockPoint) -> FlockPoint { FlockPoint(x: a.x + b.x, y: a.y + b.y) }
    public static func - (a: FlockPoint, b: FlockPoint) -> FlockPoint { FlockPoint(x: a.x - b.x, y: a.y - b.y) }
    public static func * (a: FlockPoint, k: Double) -> FlockPoint { FlockPoint(x: a.x * k, y: a.y * k) }

    public var length: Double { hypot(x, y) }

    public var unit: FlockPoint {
        let length = self.length
        return length > 0 ? FlockPoint(x: x / length, y: y / length) : .zero
    }

    public func distance(to other: FlockPoint) -> Double { (self - other).length }
}

public struct FlockSize: Hashable, Sendable {
    public var width: Double
    public var height: Double

    public init(width: Double, height: Double) {
        self.width = width
        self.height = height
    }
}

public struct FlockRect: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public init(center: FlockPoint, radius: Double) {
        self.init(x: center.x - radius, y: center.y - radius, width: 2 * radius, height: 2 * radius)
    }

    public var maxX: Double { x + width }
    public var maxY: Double { y + height }
    public var midX: Double { x + width / 2 }
    public var midY: Double { y + height / 2 }
    public var center: FlockPoint { FlockPoint(x: midX, y: midY) }

    public func union(_ other: FlockRect) -> FlockRect {
        let left = min(x, other.x)
        let top = min(y, other.y)
        return FlockRect(x: left, y: top, width: max(maxX, other.maxX) - left, height: max(maxY, other.maxY) - top)
    }

    public func insetBy(_ d: Double) -> FlockRect {
        FlockRect(x: x + d, y: y + d, width: max(0, width - 2 * d), height: max(0, height - 2 * d))
    }

    public func intersects(_ other: FlockRect) -> Bool {
        x < other.maxX && other.x < maxX && y < other.maxY && other.y < maxY
    }

    public func contains(_ p: FlockPoint) -> Bool {
        p.x >= x && p.x <= maxX && p.y >= y && p.y <= maxY
    }
}

public struct FlockGeometry: Hashable, Sendable {
    public var birdRadius: Double = 34
    public var nodeRadius: Double = 22
    public var smallRadius: Double = 15
    public var spacing: Double = 140
    public var step: Double = 165
    public var birdGap: Double = 190
    public var firstRing: Double = 150
    public var labelWidth: Double = 136
    public var labelGap: Double = 6
    public var titleChars: Int = 19
    public var birdLabel: Double = 38
    public var nodeLabel: Double = 46

    public init() {}

    public static let standard: FlockGeometry = FlockGeometry()

    public func radius(_ node: FlockNode) -> Double {
        switch node.kind {
        case .bird: return birdRadius
        case .task: return smallRadius
        default: return nodeRadius
        }
    }
}

public struct FlockSpot: Hashable, Sendable, Identifiable {
    public var node: FlockNode
    public var depth: Int
    public var center: FlockPoint
    public var radius: Double
    public var style: FlockBranchStyle
    public var labelAbove: Bool

    public var id: String { node.id }

    public var circle: FlockRect { FlockRect(center: center, radius: radius) }

    public func label(_ geometry: FlockGeometry) -> FlockRect {
        let height = node.isBird ? geometry.birdLabel : geometry.nodeLabel
        let y = labelAbove ? center.y - radius - geometry.labelGap - height : center.y + radius + geometry.labelGap
        return FlockRect(x: center.x - geometry.labelWidth / 2, y: y, width: geometry.labelWidth, height: height)
    }
}

public struct FlockChip: Hashable, Sendable, Identifiable {
    public var parentId: String
    public var count: Int
    public var center: FlockPoint
    public var radius: Double

    public var id: String { FlockChip.id(parentId) }

    public static func id(_ parentId: String) -> String { "more:\(parentId)" }
}

public struct FlockCurve: Hashable, Sendable {
    public var start: FlockPoint
    public var control1: FlockPoint
    public var control2: FlockPoint
    public var end: FlockPoint

    public init(start: FlockPoint, control1: FlockPoint, control2: FlockPoint, end: FlockPoint) {
        self.start = start
        self.control1 = control1
        self.control2 = control2
        self.end = end
    }

    public func point(at t: Double) -> FlockPoint {
        let t = min(1, max(0, t))
        let u = 1 - t
        let a = u * u * u
        let b = 3 * u * u * t
        let c = 3 * u * t * t
        let d = t * t * t
        return FlockPoint(x: a * start.x + b * control1.x + c * control2.x + d * end.x, y: a * start.y + b * control1.y + c * control2.y + d * end.y)
    }

    public func direction(at t: Double) -> FlockPoint {
        let t = min(1, max(0, t))
        let u = 1 - t
        let first = (control1 - start) * (3 * u * u)
        let second = (control2 - control1) * (6 * u * t)
        let third = (end - control2) * (3 * t * t)
        let tangent = (first + second + third).unit
        return tangent == .zero ? (end - start).unit : tangent
    }

    public var bounds: FlockRect {
        let xs = [start.x, control1.x, control2.x, end.x]
        let ys = [start.y, control1.y, control2.y, end.y]
        let left = xs.min() ?? 0
        let top = ys.min() ?? 0
        return FlockRect(x: left, y: top, width: (xs.max() ?? 0) - left, height: (ys.max() ?? 0) - top)
    }
}

public struct FlockEdge: Hashable, Sendable, Identifiable {
    public var from: String
    public var to: String
    public var curve: FlockCurve
    public var style: FlockBranchStyle
    public var dotted: Bool

    public var id: String { to }
}

public struct FlockArrow: Hashable, Sendable, Identifiable {
    public var from: String
    public var to: String
    public var kind: String
    public var count: Int
    public var lastAt: String
    public var curve: FlockCurve

    public var id: String { "\(from)>\(to)" }
    public var link: FlockLink { FlockLink(from: from, to: to, kind: kind, count: count, lastAt: lastAt) }
    public var badge: FlockPoint { curve.point(at: 0.5) }
}

public struct FlockCamera: Hashable, Sendable {
    public var center: FlockPoint
    public var zoom: Double

    public static let zooms: ClosedRange<Double> = 0.12...3
    public static let titles: Double = 0.5
    public static let states: Double = 0.7
    public static let details: Double = 1.3

    public init(center: FlockPoint = .zero, zoom: Double = 1) {
        self.center = center
        self.zoom = FlockCamera.clamp(zoom)
    }

    public static func clamp(_ zoom: Double) -> Double {
        guard zoom.isFinite else { return 1 }
        return min(zooms.upperBound, max(zooms.lowerBound, zoom))
    }

    public var showsTitles: Bool { zoom >= FlockCamera.titles }
    public var showsStates: Bool { zoom >= FlockCamera.states }
    public var showsDetails: Bool { zoom >= FlockCamera.details }

    public func screen(_ p: FlockPoint, in size: FlockSize) -> FlockPoint {
        FlockPoint(x: (p.x - center.x) * zoom + size.width / 2, y: (p.y - center.y) * zoom + size.height / 2)
    }

    public func world(_ p: FlockPoint, in size: FlockSize) -> FlockPoint {
        FlockPoint(x: (p.x - size.width / 2) / zoom + center.x, y: (p.y - size.height / 2) / zoom + center.y)
    }

    public func visible(in size: FlockSize) -> FlockRect {
        let corner = world(.zero, in: size)
        return FlockRect(x: corner.x, y: corner.y, width: size.width / zoom, height: size.height / zoom)
    }

    public func panned(x: Double, y: Double) -> FlockCamera {
        FlockCamera(center: FlockPoint(x: center.x - x / zoom, y: center.y - y / zoom), zoom: zoom)
    }

    public func zoomed(by factor: Double, at anchor: FlockPoint, in size: FlockSize) -> FlockCamera {
        let target = FlockCamera.clamp(zoom * (factor.isFinite && factor > 0 ? factor : 1))
        let fixed = world(anchor, in: size)
        return FlockCamera(center: FlockPoint(x: fixed.x - (anchor.x - size.width / 2) / target, y: fixed.y - (anchor.y - size.height / 2) / target), zoom: target)
    }

    public static func fit(_ rect: FlockRect, in size: FlockSize, margin: Double = 24, zooms: ClosedRange<Double> = 0.12...1) -> FlockCamera {
        let width = max(1, size.width - 2 * margin)
        let height = max(1, size.height - 2 * margin)
        let zoom = min(width / max(1, rect.width), height / max(1, rect.height))
        return FlockCamera(center: rect.center, zoom: min(zooms.upperBound, max(zooms.lowerBound, zoom)))
    }
}

public struct FlockLayout: Hashable, Sendable {
    public var spots: [FlockSpot]
    public var chips: [FlockChip]
    public var edges: [FlockEdge]
    public var arrows: [FlockArrow]
    public var bounds: FlockRect
    public var birds: FlockRect
    public var counts: FlockCounts
    public var geometry: FlockGeometry
    private var index: [String: Int]

    public func spot(_ id: String) -> FlockSpot? {
        index[id].map { spots[$0] }
    }

    public var positions: [String: FlockPoint] {
        var out: [String: FlockPoint] = [:]
        for spot in spots { out[spot.id] = spot.center }
        for chip in chips { out[chip.id] = chip.center }
        return out
    }

    public func animated(now: Date) -> Bool {
        spots.contains { $0.node.status == .running || $0.node.status == .waiting || $0.node.status == .queued }
            || edges.contains { $0.style.flows || $0.style == .waiting }
            || arrows.contains { FlockText.isFresh($0.link, now: now) }
    }

    public static func make(tree: FlockTree, order: [String] = [], geometry: FlockGeometry = .standard, keeping previous: FlockLayout? = nil) -> FlockLayout {
        let forest = FlockForest(tree)
        let birds = ordered(forest.birds, by: order)
        var plan = Plan(forest: forest, geometry: geometry)
        plan.lay(birds)
        let centers = plan.merge(previous?.positions ?? [:])
        var spots: [FlockSpot] = []
        var chips: [FlockChip] = []
        var index: [String: Int] = [:]
        for id in plan.order {
            guard let center = centers[id] else { continue }
            if let parentId = plan.chipOf[id], let parent = forest.node(parentId) {
                chips.append(FlockChip(parentId: parentId, count: parent.more, center: center, radius: geometry.smallRadius))
                continue
            }
            guard let node = forest.node(id) else { continue }
            let style = FlockBranchStyle.strongest(FlockBranchStyle.of(node), forest.strongest(under: id))
            index[id] = spots.count
            spots.append(FlockSpot(node: node, depth: plan.depth[id] ?? 0, center: center, radius: geometry.radius(node), style: style, labelAbove: plan.labelAbove(id, at: center)))
        }
        var edges: [FlockEdge] = []
        for spot in spots where !spot.node.isBird {
            guard let parentId = plan.parent[spot.id], let parent = index[parentId].map({ spots[$0] }) else { continue }
            edges.append(FlockEdge(from: parentId, to: spot.id, curve: branch(from: parent.center, parent.radius, to: spot.center, spot.radius), style: spot.style, dotted: spot.node.background || spot.node.kind == .outside))
        }
        for chip in chips {
            guard let parent = index[chip.parentId].map({ spots[$0] }) else { continue }
            edges.append(FlockEdge(from: chip.parentId, to: chip.id, curve: branch(from: parent.center, parent.radius, to: chip.center, chip.radius), style: .finished, dotted: true))
        }
        let arrows = arrows(tree.links, spots: spots, index: index, parent: plan.parent)
        var bounds: FlockRect?
        var ring: FlockRect?
        for spot in spots {
            let box = spot.circle.union(spot.label(geometry))
            bounds = bounds.map { $0.union(box) } ?? box
            if spot.node.isBird { ring = ring.map { $0.union(box) } ?? box }
        }
        for chip in chips {
            let box = FlockRect(center: chip.center, radius: chip.radius)
            bounds = bounds.map { $0.union(box) } ?? box
        }
        for arrow in arrows {
            let box = FlockRect(center: arrow.badge, radius: 14)
            bounds = bounds.map { $0.union(box) } ?? box
        }
        let empty = FlockRect(x: -120, y: -120, width: 240, height: 240)
        return FlockLayout(spots: spots, chips: chips, edges: edges, arrows: arrows, bounds: (bounds ?? empty).insetBy(-24), birds: (ring ?? empty).insetBy(-24), counts: forest.counts, geometry: geometry, index: index)
    }

    static func ordered(_ birds: [FlockNode], by order: [String]) -> [FlockNode] {
        guard !order.isEmpty else { return birds }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return birds.enumerated().sorted { lhs, rhs in
            let a = rank[lhs.element.agentId] ?? order.count + lhs.offset
            let b = rank[rhs.element.agentId] ?? order.count + rhs.offset
            return a == b ? lhs.offset < rhs.offset : a < b
        }.map(\.element)
    }

    static func branch(from p: FlockPoint, _ rp: Double, to c: FlockPoint, _ rc: Double) -> FlockCurve {
        let direct = (c - p).unit
        let outP = p.length > 1 ? p.unit : direct
        let outC = c.length > 1 ? c.unit : direct
        let leave = (outP + direct).unit == .zero ? direct : (outP + direct).unit
        let arrive = (outC + direct).unit == .zero ? direct : (outC + direct).unit
        let start = p + leave * rp
        let end = c - arrive * rc
        let reach = start.distance(to: end) * 0.4
        return FlockCurve(start: start, control1: start + leave * reach, control2: end - arrive * reach, end: end)
    }

    static func arc(from a: FlockSpot, to b: FlockSpot, bow extra: Double) -> FlockCurve {
        let span = b.center - a.center
        let length = span.length
        let along = span.unit
        let side = FlockPoint(x: along.y, y: -along.x)
        let bow = max(extra, min(140, max(36, length * 0.22)))
        let middle = (a.center + b.center) * 0.5
        let control = middle + side * (2 * bow)
        let start = a.center + (control - a.center).unit * (a.radius + 2)
        let end = b.center + (control - b.center).unit * (b.radius + 3)
        return FlockCurve(start: start, control1: start + (control - start) * (2.0 / 3.0), control2: end + (control - end) * (2.0 / 3.0), end: end)
    }

    private struct Pair: Hashable {
        var from: String
        var to: String
    }

    private static func arrows(_ links: [FlockLink], spots: [FlockSpot], index: [String: Int], parent: [String: String]) -> [FlockArrow] {
        var merged: [Pair: FlockLink] = [:]
        for link in links where link.from != link.to && index[link.from] != nil && index[link.to] != nil {
            let pair = Pair(from: link.from, to: link.to)
            if var known = merged[pair] {
                known.count += link.count
                if link.lastAt > known.lastAt { known.lastAt = link.lastAt }
                if link.kind == FlockLink.peer { known.kind = FlockLink.peer }
                merged[pair] = known
            } else {
                merged[pair] = link
            }
        }
        var out: [FlockArrow] = []
        for (pair, link) in merged {
            guard let a = index[pair.from].map({ spots[$0] }), let b = index[pair.to].map({ spots[$0] }), a.center.distance(to: b.center) > 1 else { continue }
            let related = parent[pair.to] == pair.from || parent[pair.from] == pair.to
            out.append(FlockArrow(from: pair.from, to: pair.to, kind: link.kind, count: link.count, lastAt: link.lastAt, curve: arc(from: a, to: b, bow: related ? 60 : 0)))
        }
        return out.sorted { $0.id < $1.id }
    }

    private struct Plan {
        let forest: FlockForest
        let geometry: FlockGeometry
        var ideal: [String: FlockPoint] = [:]
        var depth: [String: Int] = [:]
        var parent: [String: String] = [:]
        var chipOf: [String: String] = [:]
        var order: [String] = []
        var leafCount: [String: Double] = [:]

        init(forest: FlockForest, geometry: FlockGeometry) {
            self.forest = forest
            self.geometry = geometry
        }

        mutating func leaves(_ id: String) -> Double {
            if let known = leafCount[id] { return known }
            leafCount[id] = 1
            var total: Double = 0
            for child in forest.children(of: id) { total += leaves(child.id) }
            if (forest.node(id)?.more ?? 0) > 0 { total += 1 }
            let value = max(1, total)
            leafCount[id] = value
            return value
        }

        mutating func lay(_ birds: [FlockNode]) {
            guard !birds.isEmpty else { return }
            let step = geometry.step
            if birds.count == 1, let bird = birds.first {
                let total = leaves(bird.id)
                let alpha = 2 * Double.pi / total
                let first = max(step, total * geometry.spacing / (2 * Double.pi))
                place(bird.id, at: .zero, depth: 0, parent: nil)
                fan(bird.id, from: -Double.pi / 2 - alpha / 2, alpha: alpha, first: first, depth: 1)
                return
            }
            let weights: [Double] = birds.map { leaves($0.id) }
            let total = weights.reduce(0, +)
            let count = Double(birds.count)
            var first = max(geometry.firstRing + step, total * geometry.spacing / (2 * Double.pi * 0.8))
            var alpha = geometry.spacing / first
            var pad = 0.0
            var spans: [Double] = []
            for _ in 0..<8 {
                alpha = geometry.spacing / first
                pad = max(0, (2 * Double.pi - total * alpha) / count)
                spans = weights.map { $0 * alpha + pad }
                var tightest = Double.pi
                for i in spans.indices {
                    tightest = min(tightest, (spans[i] + spans[(i + 1) % spans.count]) / 2)
                }
                let need = max(geometry.firstRing, geometry.birdGap / (2 * sin(max(0.01, tightest) / 2)))
                if first - step >= need - 0.5 { break }
                first = need + step
            }
            var cursor = -Double.pi / 2 - spans[0] / 2
            for (i, bird) in birds.enumerated() {
                place(bird.id, at: .polar(first - step, cursor + spans[i] / 2), depth: 0, parent: nil)
                fan(bird.id, from: cursor + pad / 2, alpha: alpha, first: first, depth: 1)
                cursor += spans[i]
            }
        }

        private mutating func place(_ id: String, at point: FlockPoint, depth: Int, parent: String?) {
            ideal[id] = point
            self.depth[id] = depth
            if let parent { self.parent[id] = parent }
            order.append(id)
        }

        private mutating func fan(_ id: String, from start: Double, alpha: Double, first: Double, depth: Int) {
            let radius = first + Double(depth - 1) * geometry.step
            var cursor = start
            for child in forest.children(of: id) {
                let width = leaves(child.id) * alpha
                place(child.id, at: .polar(radius, cursor + width / 2), depth: depth, parent: id)
                fan(child.id, from: cursor, alpha: alpha, first: first, depth: depth + 1)
                cursor += width
            }
            if (forest.node(id)?.more ?? 0) > 0 {
                let chip = FlockChip.id(id)
                chipOf[chip] = id
                place(chip, at: .polar(radius, cursor + alpha / 2), depth: depth, parent: id)
            }
        }

        func isLeaf(_ id: String) -> Bool {
            chipOf[id] != nil || (forest.children(of: id).isEmpty && (forest.node(id)?.more ?? 0) == 0)
        }

        func labelAbove(_ id: String, at center: FlockPoint) -> Bool {
            let length = center.length
            guard length > 1 else { return false }
            let lower = center.y / length
            if forest.node(id)?.isBird == false && isLeaf(id) { return lower < -0.35 }
            return lower > 0.35
        }

        func footprint(_ id: String, at center: FlockPoint) -> FlockRect {
            if chipOf[id] != nil { return FlockRect(center: center, radius: geometry.smallRadius + 8) }
            guard let node = forest.node(id) else { return FlockRect(center: center, radius: geometry.nodeRadius) }
            let spot = FlockSpot(node: node, depth: 0, center: center, radius: geometry.radius(node), style: .quiet, labelAbove: labelAbove(id, at: center))
            return spot.circle.union(spot.label(geometry)).insetBy(-8)
        }

        func merge(_ kept: [String: FlockPoint]) -> [String: FlockPoint] {
            guard order.contains(where: { kept[$0] != nil }) else { return ideal }
            var placed: [String: FlockPoint] = [:]
            var boxes: [FlockRect] = []
            for id in order {
                if let point = kept[id] {
                    placed[id] = point
                    boxes.append(footprint(id, at: point))
                }
            }
            for id in order where placed[id] == nil {
                guard let want = ideal[id] else { continue }
                var target = want
                var origin = FlockPoint.zero
                if let parentId = parent[id], let parentIdeal = ideal[parentId], let parentPlaced = placed[parentId] {
                    target = parentPlaced + (want - parentIdeal)
                    origin = parentPlaced
                }
                let point = free(id, near: target, away: origin, boxes: boxes)
                placed[id] = point
                boxes.append(footprint(id, at: point))
            }
            return placed
        }

        func free(_ id: String, near target: FlockPoint, away origin: FlockPoint, boxes: [FlockRect]) -> FlockPoint {
            func fits(_ point: FlockPoint) -> Bool {
                let box = footprint(id, at: point)
                return !boxes.contains { $0.intersects(box) }
            }
            if fits(target) { return target }
            let outward = (target - origin).unit == .zero ? FlockPoint(x: 0, y: -1) : (target - origin).unit
            let base = atan2(outward.y, outward.x)
            for ring in 1...14 {
                let reach = Double(ring) * geometry.spacing * 0.45
                for turn in 0..<16 {
                    let offset = Double((turn + 1) / 2) * (Double.pi / 8) * (turn % 2 == 0 ? 1 : -1)
                    let point = target + .polar(reach, base + offset)
                    if fits(point) { return point }
                }
            }
            return target
        }
    }
}
