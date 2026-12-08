import Foundation

public struct Look: Codable, Hashable, Sendable {
    public var shape: String
    public var color: String
    public var crest: String

    public init(shape: String, color: String, crest: String) {
        self.shape = shape
        self.color = color
        self.crest = crest
    }

    public var key: String { "\(shape)-\(color)-\(crest)" }

    public static func from(key: String) -> Look? {
        let parts = key.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, parts.allSatisfy(Look.isId) else { return nil }
        return Look(shape: parts[0], color: parts[1], crest: parts[2])
    }

    public var json: JSONValue {
        ["shape": .string(shape), "color": .string(color), "crest": .string(crest)]
    }

    static func isId(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy { ($0.isASCII && $0.isLetter) || ($0.isASCII && $0.isNumber) }
    }

    enum CodingKeys: String, CodingKey {
        case shape, color, crest
    }

    public init(from decoder: Decoder) throws {
        if let key = try? decoder.singleValueContainer().decode(String.self), let look = Look.from(key: key) {
            self = look
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let shape = try c.decode(String.self, forKey: .shape)
        let color = try c.decode(String.self, forKey: .color)
        let crest = try c.decode(String.self, forKey: .crest)
        guard Look.isId(shape), Look.isId(color), Look.isId(crest) else {
            throw DecodingError.dataCorruptedError(forKey: .shape, in: c, debugDescription: "not a look")
        }
        self.init(shape: shape, color: color, crest: crest)
    }
}

public struct LookOption: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }

    enum CodingKeys: String, CodingKey {
        case id, label
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = c.lenient(String.self, .label) ?? id
    }
}

public struct LookColor: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var base: String
    public var deep: String
    public var soft: String

    public init(id: String, label: String, base: String, deep: String, soft: String) {
        self.id = id
        self.label = label
        self.base = base
        self.deep = deep
        self.soft = soft
    }

    public var baseRGB: UInt32? { LookColor.rgb(base) }
    public var deepRGB: UInt32? { LookColor.rgb(deep) }
    public var softRGB: UInt32? { LookColor.rgb(soft) }

    public static func rgb(_ hex: String) -> UInt32? {
        var text = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("#") { text.removeFirst() }
        if text.count == 3 {
            text = text.map { "\($0)\($0)" }.joined()
        }
        guard text.count == 6, text.allSatisfy(\.isHexDigit) else { return nil }
        return UInt32(text, radix: 16)
    }

    enum CodingKeys: String, CodingKey {
        case id, label, base, deep, soft
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = c.lenient(String.self, .label) ?? id
        base = c.lenient(String.self, .base) ?? ""
        deep = c.lenient(String.self, .deep) ?? base
        soft = c.lenient(String.self, .soft) ?? base
    }
}

public struct LookCatalog: Codable, Hashable, Sendable {
    public var shapes: [LookOption]
    public var colors: [LookColor]
    public var crests: [LookOption]
    public var version: Int

    public init(shapes: [LookOption], colors: [LookColor], crests: [LookOption], version: Int) {
        self.shapes = shapes
        self.colors = colors
        self.crests = crests
        self.version = version
    }

    public var isEmpty: Bool { shapes.isEmpty || colors.isEmpty || crests.isEmpty }

    public func contains(_ look: Look) -> Bool {
        shapes.contains { $0.id == look.shape } && colors.contains { $0.id == look.color } && crests.contains { $0.id == look.crest }
    }

    public func shape(_ id: String) -> LookOption? { shapes.first { $0.id == id } }
    public func color(_ id: String) -> LookColor? { colors.first { $0.id == id } }
    public func crest(_ id: String) -> LookOption? { crests.first { $0.id == id } }

    public func random<G: RandomNumberGenerator>(using generator: inout G) -> Look? {
        guard let shape = shapes.randomElement(using: &generator), let color = colors.randomElement(using: &generator), let crest = crests.randomElement(using: &generator) else { return nil }
        return Look(shape: shape.id, color: color.id, crest: crest.id)
    }

    public func random() -> Look? {
        var generator = SystemRandomNumberGenerator()
        return random(using: &generator)
    }

    public func shuffled<G: RandomNumberGenerator>(from current: Look?, using generator: inout G) -> Look? {
        let combinations = shapes.count * colors.count * crests.count
        for _ in 0..<32 {
            guard let next = random(using: &generator) else { return nil }
            if next != current || combinations < 2 { return next }
        }
        return random(using: &generator)
    }

    public func shuffled(from current: Look?) -> Look? {
        var generator = SystemRandomNumberGenerator()
        return shuffled(from: current, using: &generator)
    }

    public func start(look: Look?, baseLook: Look?) -> Look? {
        if let look, contains(look) { return look }
        if let baseLook, contains(baseLook) { return baseLook }
        return random()
    }

    public func label(_ look: Look) -> String {
        [shape(look.shape)?.label ?? look.shape, color(look.color)?.label ?? look.color, crest(look.crest)?.label ?? look.crest].joined(separator: " · ")
    }

    public func artPath(_ look: Look) -> String {
        "/art/\(version)/\(look.key).png"
    }

    enum CodingKeys: String, CodingKey {
        case shapes, colors, crests, version
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        shapes = (c.lenient([Lossy<LookOption>].self, .shapes) ?? []).compactMap(\.value)
        colors = (c.lenient([Lossy<LookColor>].self, .colors) ?? []).compactMap(\.value)
        crests = (c.lenient([Lossy<LookOption>].self, .crests) ?? []).compactMap(\.value)
        version = c.lenient(Int.self, .version) ?? 1
    }
}

public struct NewAgentInfo: Codable, Hashable, Sendable {
    public var projectsDir: String
    public var looks: LookCatalog
    public var voiceChats: Bool

    public init(projectsDir: String, looks: LookCatalog, voiceChats: Bool = false) {
        self.projectsDir = projectsDir
        self.looks = looks
        self.voiceChats = voiceChats
    }

    enum CodingKeys: String, CodingKey {
        case projectsDir, looks, voiceChats
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectsDir = c.lenient(String.self, .projectsDir) ?? ""
        looks = try c.decode(LookCatalog.self, forKey: .looks)
        voiceChats = c.lenient(Bool.self, .voiceChats) ?? false
    }
}

public struct ArchivedAgent: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var archivedAt: String
    public var look: Look?
    public var baseLook: Look?

    public init(id: String, name: String, archivedAt: String, look: Look? = nil, baseLook: Look? = nil) {
        self.id = id
        self.name = name
        self.archivedAt = archivedAt
        self.look = look
        self.baseLook = baseLook
    }

    public var archivedDate: Date? { CrewDate.parse(archivedAt) }

    enum CodingKeys: String, CodingKey {
        case id, name, archivedAt, look, baseLook
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? id
        archivedAt = c.lenient(String.self, .archivedAt) ?? ""
        look = c.lenient(Look.self, .look)
        baseLook = c.lenient(Look.self, .baseLook)
    }
}

public enum ArtEndpoint {
    public static func avatar(socket: URL, catalog: LookCatalog, look: Look) -> URL? {
        guard let base = FileEndpoint.httpBase(socket: socket) else { return nil }
        return URL(string: base.absoluteString + catalog.artPath(look))
    }

    public static func cacheName(_ url: URL) -> String {
        let text = [url.host ?? "", url.port.map(String.init) ?? "", url.path].joined(separator: "-")
        let safe = text.map { ($0.isASCII && ($0.isLetter || $0.isNumber || $0 == ".")) ? $0 : "-" }
        return String(safe).replacingOccurrences(of: "-+", with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }
}

extension CrewState {
    public func artURL(agentId: String, socket: URL?) -> URL? {
        guard let socket, let catalog = newAgent?.looks else { return nil }
        let look: Look? = agent(agentId)?.look ?? archived.first(where: { $0.id == agentId })?.look
        guard let look else { return nil }
        return ArtEndpoint.avatar(socket: socket, catalog: catalog, look: look)
    }

    public func artURLs(socket: URL?) -> [String: URL] {
        guard let socket, let catalog = newAgent?.looks else { return [:] }
        var urls: [String: URL] = [:]
        for agent in archived {
            if let look = agent.look, let url = ArtEndpoint.avatar(socket: socket, catalog: catalog, look: look) {
                urls[agent.id] = url
            }
        }
        for agent in agents {
            if let look = agent.look, let url = ArtEndpoint.avatar(socket: socket, catalog: catalog, look: look) {
                urls[agent.id] = url
            }
        }
        return urls
    }

    public func lookStart(agentId: String) -> Look? {
        guard let catalog = newAgent?.looks else { return nil }
        let agent = agent(agentId)
        return catalog.start(look: agent?.look, baseLook: agent?.baseLook)
    }
}
