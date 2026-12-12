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
        desk ? "Click anything to open its thread in T3. Right-click for details." : "Tap anything to open its thread in T3. Touch and hold for details."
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

    public var maxX: Double { x + width }
    public var maxY: Double { y + height }
    public var midX: Double { x + width / 2 }
    public var midY: Double { y + height / 2 }
}

public struct FlockMetrics: Hashable, Sendable {
    public var outer: Double = 16
    public var gap: Double = 18
    public var cardMinWidth: Double = 340
    public var maxColumns: Int = 3
    public var padding: Double = 14
    public var avatar: Double = 46
    public var birdRow: Double = 62
    public var row: Double = 52
    public var icon: Double = 30
    public var firstIndent: Double = 34
    public var indent: Double = 28
    public var moreRow: Double = 26
    public var emptyRow: Double = 30
    public var lane: Double = 5
    public var lanes: Int = 3

    public var laneRoom: Double { 4 + Double(max(0, lanes - 1)) * lane + 12 }

    public init() {}

    public static let phone: FlockMetrics = FlockMetrics()

    public static var desk: FlockMetrics {
        var metrics = FlockMetrics()
        metrics.outer = 24
        metrics.gap = 24
        metrics.cardMinWidth = 380
        return metrics
    }
}

public struct FlockPlacement: Hashable, Sendable, Identifiable {
    public var node: FlockNode
    public var depth: Int
    public var frame: FlockRect
    public var icon: FlockPoint
    public var column: Int
    public var style: FlockBranchStyle

    public var id: String { node.id }
}

public struct FlockCard: Hashable, Sendable, Identifiable {
    public var bird: FlockPlacement
    public var frame: FlockRect
    public var empty: FlockRect?

    public var id: String { bird.node.id }
}

public struct FlockBranch: Hashable, Sendable, Identifiable {
    public var childId: String
    public var trunkX: Double
    public var trunkTop: Double
    public var bend: Double
    public var end: FlockPoint
    public var trunk: FlockBranchStyle
    public var twig: FlockBranchStyle
    public var dotted: Bool

    public var id: String { childId }
}

public struct FlockMore: Hashable, Sendable, Identifiable {
    public var parentId: String
    public var count: Int
    public var frame: FlockRect

    public var id: String { parentId }
}

public struct FlockRoute: Hashable, Sendable, Identifiable {
    public enum Shape: Hashable, Sendable {
        case bracket([FlockPoint])
    }

    public var id: String
    public var a: String
    public var b: String
    public var kind: String
    public var count: Int
    public var lastAt: String
    public var forward: Bool
    public var backward: Bool
    public var fresh: Bool
    public var shape: Shape

    public var start: FlockPoint { point(at: 0) }
    public var end: FlockPoint { point(at: 1) }
    public var middle: FlockPoint { point(at: 0.5) }
    public var link: FlockLink { FlockLink(from: a, to: b, kind: kind, count: count, lastAt: lastAt) }

    public func point(at t: Double) -> FlockPoint {
        let t = min(1, max(0, t))
        switch shape {
        case .bracket(let points):
            guard let first = points.first else { return FlockPoint(x: 0, y: 0) }
            var lengths: [Double] = []
            for i in 1..<max(1, points.count) where points.count > 1 {
                lengths.append(hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y))
            }
            let total = lengths.reduce(0, +)
            guard total > 0 else { return first }
            var left = t * total
            for (i, length) in lengths.enumerated() {
                if left <= length || i == lengths.count - 1 {
                    let f = length > 0 ? min(1, left / length) : 0
                    let a = points[i]
                    let b = points[i + 1]
                    return FlockPoint(x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f)
                }
                left -= length
            }
            return points[points.count - 1]
        }
    }
}

public struct FlockLayout: Hashable, Sendable {
    public var size: FlockRect
    public var columns: Int
    public var cards: [FlockCard]
    public var nodes: [FlockPlacement]
    public var branches: [FlockBranch]
    public var more: [FlockMore]
    public var routes: [FlockRoute]
    public var counts: FlockCounts

    public var animated: Bool {
        branches.contains { $0.twig.flows || $0.trunk.flows } || routes.contains { $0.fresh } || nodes.contains { $0.node.status == .running || $0.node.status == .waiting }
    }

    public func placement(_ id: String) -> FlockPlacement? {
        nodes.first { $0.node.id == id }
    }

    public static func columns(width: Double, metrics: FlockMetrics) -> Int {
        let available = width - 2 * metrics.outer
        let fit = Int(((available + metrics.gap) / (metrics.cardMinWidth + metrics.gap)).rounded(.down))
        return min(max(1, fit), max(1, metrics.maxColumns))
    }

    public static func make(tree: FlockTree, order: [String] = [], width: Double, metrics: FlockMetrics = .phone, now: Date = Date()) -> FlockLayout {
        let forest = FlockForest(tree)
        let birds = ordered(forest.birds, by: order)
        let columns = min(columns(width: width, metrics: metrics), max(1, birds.count))
        let trailing = tree.links.isEmpty ? 0 : max(0, metrics.laneRoom - metrics.outer)
        let available = max(120, width - 2 * metrics.outer - trailing)
        let cardWidth = (available - Double(columns - 1) * metrics.gap) / Double(columns)
        var heights = Array(repeating: 0.0, count: columns)
        var cards: [FlockCard] = []
        var nodes: [FlockPlacement] = []
        var branches: [FlockBranch] = []
        var more: [FlockMore] = []
        for (index, bird) in birds.enumerated() {
            let column = index % columns
            let x = metrics.outer + Double(column) * (cardWidth + metrics.gap)
            let top = heights[column]
            var card = place(bird: bird, forest: forest, x: x, top: top, width: cardWidth, column: column, metrics: metrics, nodes: &nodes, branches: &branches, more: &more)
            card.frame.height = max(card.frame.height, metrics.padding * 2 + metrics.birdRow)
            cards.append(card)
            heights[column] = card.frame.maxY + metrics.gap
        }
        let routes = route(tree.links, nodes: nodes, cards: cards, metrics: metrics, now: now)
        let height = max(0, (heights.max() ?? 0) - metrics.gap) + metrics.outer
        return FlockLayout(size: FlockRect(x: 0, y: 0, width: width, height: height), columns: columns, cards: cards, nodes: nodes, branches: branches, more: more, routes: routes, counts: forest.counts)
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

    private static func place(bird: FlockNode, forest: FlockForest, x: Double, top: Double, width: Double, column: Int, metrics: FlockMetrics, nodes: inout [FlockPlacement], branches: inout [FlockBranch], more: inout [FlockMore]) -> FlockCard {
        let half = metrics.icon / 2
        let birdIcon = FlockPoint(x: x + metrics.padding + metrics.avatar / 2, y: top + metrics.padding + metrics.avatar / 2)
        let birdFrame = FlockRect(x: x + metrics.padding, y: top + metrics.padding, width: width - 2 * metrics.padding, height: metrics.birdRow)
        let birdPlacement = FlockPlacement(node: bird, depth: 0, frame: birdFrame, icon: birdIcon, column: column, style: FlockBranchStyle.strongest(FlockBranchStyle.of(bird), forest.strongest(under: bird.id)))
        nodes.append(birdPlacement)
        var y = top + metrics.padding + metrics.birdRow
        var icons: [String: FlockPoint] = [bird.id: birdIcon]
        var radius: [String: Double] = [bird.id: metrics.avatar / 2]
        let right = x + width - metrics.padding
        func iconX(_ depth: Int) -> Double {
            birdIcon.x + metrics.firstIndent + Double(depth - 1) * metrics.indent
        }
        func walk(_ parent: FlockNode, depth: Int) {
            let children = forest.children(of: parent.id)
            guard let parentIcon = icons[parent.id] else { return }
            var styles: [FlockBranchStyle] = children.map { FlockBranchStyle.strongest(FlockBranchStyle.of($0), forest.strongest(under: $0.id)) }
            if parent.more > 0 { styles.append(.finished) }
            var below: [FlockBranchStyle] = Array(repeating: .finished, count: styles.count)
            var running: FlockBranchStyle = .finished
            for i in stride(from: styles.count - 1, through: 0, by: -1) {
                running = FlockBranchStyle.strongest(running, styles[i])
                below[i] = running
            }
            var trunkTop = parentIcon.y + (radius[parent.id] ?? half)
            for (i, child) in children.enumerated() {
                let cx = iconX(depth)
                let frame = FlockRect(x: cx - half, y: y, width: max(60, right - (cx - half)), height: metrics.row)
                let center = FlockPoint(x: cx, y: frame.midY)
                nodes.append(FlockPlacement(node: child, depth: depth, frame: frame, icon: center, column: column, style: styles[i]))
                branches.append(FlockBranch(childId: child.id, trunkX: parentIcon.x, trunkTop: trunkTop, bend: center.y, end: FlockPoint(x: cx - half - 2, y: center.y), trunk: below[i], twig: styles[i], dotted: child.background || child.kind == .outside))
                icons[child.id] = center
                radius[child.id] = half
                trunkTop = center.y
                y += metrics.row
                walk(child, depth: depth + 1)
            }
            if parent.more > 0 {
                let cx = iconX(depth)
                let frame = FlockRect(x: cx - half, y: y, width: max(60, right - (cx - half)), height: metrics.moreRow)
                more.append(FlockMore(parentId: parent.id, count: parent.more, frame: frame))
                branches.append(FlockBranch(childId: "more:\(parent.id)", trunkX: parentIcon.x, trunkTop: trunkTop, bend: frame.midY, end: FlockPoint(x: cx - 6, y: frame.midY), trunk: .finished, twig: .finished, dotted: true))
                y += metrics.moreRow
            }
        }
        walk(bird, depth: 1)
        var empty: FlockRect?
        if forest.children(of: bird.id).isEmpty && bird.more == 0 {
            let ex = iconX(1) - half
            empty = FlockRect(x: ex, y: y, width: max(60, right - ex), height: metrics.emptyRow)
            y += metrics.emptyRow
        }
        let frame = FlockRect(x: x, y: top, width: width, height: y + metrics.padding - top)
        return FlockCard(bird: birdPlacement, frame: frame, empty: empty)
    }

    private struct Pair: Hashable {
        var a: String
        var b: String
    }

    private static func route(_ links: [FlockLink], nodes: [FlockPlacement], cards: [FlockCard], metrics: FlockMetrics, now: Date) -> [FlockRoute] {
        let placed = Dictionary(nodes.map { ($0.node.id, $0) }, uniquingKeysWith: { a, _ in a })
        let cardOf = Dictionary(cards.map { ($0.bird.node.agentId, $0) }, uniquingKeysWith: { a, _ in a })
        var merged: [Pair: FlockRoute] = [:]
        var order: [Pair] = []
        for link in links {
            guard placed[link.from] != nil, placed[link.to] != nil else { continue }
            let forward = link.from <= link.to
            let pair = forward ? Pair(a: link.from, b: link.to) : Pair(a: link.to, b: link.from)
            if var existing = merged[pair] {
                existing.count += link.count
                if link.lastAt > existing.lastAt { existing.lastAt = link.lastAt }
                if forward { existing.forward = true } else { existing.backward = true }
                if link.kind == FlockLink.peer { existing.kind = FlockLink.peer }
                merged[pair] = existing
            } else {
                merged[pair] = FlockRoute(id: "\(pair.a)>\(pair.b)", a: pair.a, b: pair.b, kind: link.kind, count: link.count, lastAt: link.lastAt, forward: forward, backward: !forward, fresh: false, shape: .bracket([]))
                order.append(pair)
            }
        }
        var columns: [Int: (x: Double, maxX: Double)] = [:]
        var stacks: [Int: [FlockRect]] = [:]
        for card in cards {
            columns[card.bird.column] = (card.frame.x, card.frame.maxX)
            stacks[card.bird.column, default: []].append(card.frame)
        }
        var lanes: [Int: [(lane: Int, low: Double, high: Double)]] = [:]
        func laneX(_ gutter: Int, _ y1: Double, _ y2: Double) -> Double {
            let low = min(y1, y2)
            let high = max(y1, y2)
            var taken = lanes[gutter] ?? []
            var lane = max(0, metrics.lanes - 1)
            for candidate in 0..<max(1, metrics.lanes) where !taken.contains(where: { $0.lane == candidate && $0.low <= high + 8 && low <= $0.high + 8 }) {
                lane = candidate
                break
            }
            taken.append((lane, low, high))
            lanes[gutter] = taken
            return (columns[gutter]?.maxX ?? 0) + 4 + Double(lane) * metrics.lane
        }
        var corridors: [Double: Int] = [:]
        var routes: [FlockRoute] = []
        let pending: [FlockRoute] = order.compactMap { merged[$0] }.sorted { lhs, rhs in
            span(lhs, placed) == span(rhs, placed) ? lhs.id < rhs.id : span(lhs, placed) < span(rhs, placed)
        }
        for var route in pending {
            guard let a = placed[route.a], let b = placed[route.b], let left = columns[min(a.column, b.column)], let right = columns[max(a.column, b.column)] else { continue }
            route.fresh = FlockText.isFresh(route.link, now: now)
            var points: [FlockPoint]
            if a.column == b.column {
                let x = laneX(a.column, a.icon.y, b.icon.y)
                points = [FlockPoint(x: left.maxX - 2, y: a.icon.y), FlockPoint(x: x, y: a.icon.y), FlockPoint(x: x, y: b.icon.y), FlockPoint(x: left.maxX - 2, y: b.icon.y)]
            } else {
                let (l, r) = a.column < b.column ? (a, b) : (b, a)
                if r.column == l.column + 1 {
                    let x = laneX(l.column, l.icon.y, r.icon.y)
                    points = [FlockPoint(x: left.maxX - 2, y: l.icon.y), FlockPoint(x: x, y: l.icon.y), FlockPoint(x: x, y: r.icon.y), FlockPoint(x: right.x + 2, y: r.icon.y)]
                } else {
                    let base = corridor(columns: (l.column + 1)...(r.column - 1), near: (l.icon.y + r.icon.y) / 2, stacks: stacks, metrics: metrics)
                    let used = corridors[base, default: 0]
                    corridors[base] = used + 1
                    let y = base + Double((used + 1) / 2) * metrics.lane * (used % 2 == 0 ? 1 : -1)
                    let x1 = laneX(l.column, l.icon.y, y)
                    let x2 = laneX(r.column - 1, y, r.icon.y)
                    points = [FlockPoint(x: left.maxX - 2, y: l.icon.y), FlockPoint(x: x1, y: l.icon.y), FlockPoint(x: x1, y: y), FlockPoint(x: x2, y: y), FlockPoint(x: x2, y: r.icon.y), FlockPoint(x: right.x + 2, y: r.icon.y)]
                }
                if l.node.id != a.node.id { points.reverse() }
            }
            route.shape = .bracket(points.reduce(into: [FlockPoint]()) { kept, point in
                if kept.last != point { kept.append(point) }
            })
            routes.append(route)
        }
        return routes.sorted { $0.id < $1.id }
    }

    private static func corridor(columns: ClosedRange<Int>, near: Double, stacks: [Int: [FlockRect]], metrics: FlockMetrics) -> Double {
        var candidates: [Double] = []
        for column in columns {
            let frames = (stacks[column] ?? []).sorted { $0.y < $1.y }
            if frames.isEmpty { candidates.append(near) }
            for (i, frame) in frames.enumerated() {
                candidates.append(i + 1 < frames.count ? (frame.maxY + frames[i + 1].y) / 2 : frame.maxY + metrics.gap / 2)
            }
        }
        let free = candidates.filter { y in
            columns.allSatisfy { column in !(stacks[column] ?? []).contains { y > $0.y - 2 && y < $0.maxY + 2 } }
        }
        return free.min { abs($0 - near) < abs($1 - near) } ?? near
    }

    private static func span(_ route: FlockRoute, _ placed: [String: FlockPlacement]) -> Double {
        guard let a = placed[route.a], let b = placed[route.b] else { return .infinity }
        return abs(a.icon.y - b.icon.y)
    }
}
