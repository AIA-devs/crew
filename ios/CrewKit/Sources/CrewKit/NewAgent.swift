import Foundation

public enum AgentSlug {
    public static let limit = 40

    static let cyrillic: [Character: String] = [
        "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i", "й": "y",
        "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f",
        "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
        "і": "i", "ї": "yi", "є": "ye", "ґ": "g", "ў": "u",
    ]

    public static func of(_ name: String) -> String {
        var out = ""
        var dash = false
        for character in name.lowercased() {
            let piece: String
            if let mapped = cyrillic[character] {
                piece = mapped
            } else if character.isASCII, character.isLetter || character.isNumber {
                piece = String(character)
            } else {
                piece = "-"
            }
            if piece == "-" {
                if !dash { out.append("-") }
                dash = true
            } else if !piece.isEmpty {
                out.append(piece)
                dash = false
            }
        }
        let dashes = CharacterSet(charactersIn: "-")
        let cut = String(out.trimmingCharacters(in: dashes).prefix(limit))
        return cut.trimmingCharacters(in: dashes)
    }
}

public enum NewAgentText {
    public static let title = "New agent"
    public static let namePlaceholder = "Marketing"
    public static let creating = "Creating…"
    public static let archivedTitle = "Archived"
    public static let restore = "Restore"
    public static let areaPlaceholder = "Its area in your words: what it looks after, where, what matters"
    public static let personaPlaceholder = "A few traits, for fun: how it talks, what it’s like"
    public static let needsLetter = "The name needs a letter or a digit."
    public static let defaultProjectsDir = "~/projects"
    public static let exampleSlug = "marketing"
    public static let nameLimit = 32
    public static let areaLimit = 4000
    public static let personaLimit = 1500
    public static let countFrom = 0.8

    public static func path(projectsDir: String, slug: String) -> String {
        var dir = projectsDir
        while dir.hasSuffix("/") { dir.removeLast() }
        return dir.isEmpty ? "/\(slug)" : "\(dir)/\(slug)"
    }

    public static func folder(projectsDir: String, name: String) -> FolderLine {
        let dir = projectsDir.isEmpty ? defaultProjectsDir : projectsDir
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return FolderLine(text: "Folder: \(path(projectsDir: dir, slug: exampleSlug))", tone: .example)
        }
        let slug = AgentSlug.of(name)
        if slug.isEmpty {
            return FolderLine(text: needsLetter, tone: .warning)
        }
        return FolderLine(text: "Folder: \(path(projectsDir: dir, slug: slug))", tone: .normal)
    }

    public static func counter(_ text: String, limit: Int) -> String? {
        let length = text.utf16.count
        guard Double(length) >= Double(limit) * countFrom else { return nil }
        return "\(length) / \(limit)"
    }

    public static func capped(_ text: String, limit: Int) -> String {
        guard text.utf16.count > limit else { return text }
        var out = ""
        var used = 0
        for character in text {
            let size = String(character).utf16.count
            if used + size > limit { break }
            out.append(character)
            used += size
        }
        return out
    }

    public static func archived(_ iso: String, now: Date, calendar: Calendar) -> String {
        guard let date = CrewDate.parse(iso) else { return "archived" }
        let day = ChatDay.label(date, now: now, calendar: calendar)
        if day == "Today" || day == "Yesterday" { return "archived \(day.lowercased())" }
        return "archived \(day)"
    }

    public static func restored(_ name: String) -> String {
        "\(name) is back in the list."
    }

    public static func lookLabel(_ agent: AgentView, catalog: LookCatalog, hasArt: Bool) -> String {
        if let look = agent.look { return catalog.label(look) }
        return hasArt ? "Original art" : "No look set"
    }

    public static func archiveQuestion(_ name: String) -> String {
        "Archive \(name)?"
    }

    public static let archiveDetail = "Its chat, memory, project folder and T3 project stay. You can bring it back from New agent → Archived."

    public static func archivePrompt(_ name: String) -> String {
        "\(archiveQuestion(name)) \(archiveDetail)"
    }
}

public struct FolderLine: Hashable, Sendable {
    public enum Tone: Hashable, Sendable {
        case example
        case normal
        case warning
    }

    public var text: String
    public var tone: Tone

    public init(text: String, tone: Tone) {
        self.text = text
        self.tone = tone
    }
}

public struct NewAgentDraft: Hashable, Sendable {
    public var name: String
    public var look: Look?
    public var area: String
    public var persona: String
    public var voiceChat = false
    public var threadUrl = ""

    public init(name: String = "", look: Look? = nil, area: String = "", persona: String = "") {
        self.name = name
        self.look = look
        self.area = area
        self.persona = persona
    }

    public var cleanName: String? { AgentProfileText.cleanAlias(name) }
    public var cleanArea: String? { AgentProfileText.clean(area) }
    public var cleanPersona: String? { AgentProfileText.clean(persona) }
    public var sourceThreadUrl: String? { voiceChat ? AgentProfileText.clean(threadUrl) : nil }
    public var slug: String { AgentSlug.of(cleanName ?? "") }

    public var isFilled: Bool { cleanName != nil && !slug.isEmpty && (voiceChat || cleanArea != nil) }

    public func canCreate(creating: Bool) -> Bool {
        !creating && isFilled && look != nil
    }

    public func folder(projectsDir: String) -> FolderLine {
        NewAgentText.folder(projectsDir: projectsDir, name: name)
    }

    public mutating func cap() {
        let name = NewAgentText.capped(self.name, limit: NewAgentText.nameLimit)
        if name != self.name { self.name = name }
        let area = NewAgentText.capped(self.area, limit: NewAgentText.areaLimit)
        if area != self.area { self.area = area }
        let persona = NewAgentText.capped(self.persona, limit: NewAgentText.personaLimit)
        if persona != self.persona { self.persona = persona }
        let threadUrl = NewAgentText.capped(self.threadUrl, limit: 2048)
        if threadUrl != self.threadUrl { self.threadUrl = threadUrl }
    }

    public var request: NewAgentRequest? {
        guard isFilled, let name = cleanName, let look else { return nil }
        let area = cleanArea ?? "Discuss ideas and help me think through tasks in voice calls."
        return NewAgentRequest(name: name, look: look, area: area, persona: cleanPersona, threadUrl: sourceThreadUrl)
    }
}

public struct NewAgentRequest: Hashable, Sendable {
    public var name: String
    public var look: Look
    public var area: String
    public var persona: String?
    public var threadUrl: String?

    public init(name: String, look: Look, area: String, persona: String?, threadUrl: String? = nil) {
        self.name = name
        self.look = look
        self.area = area
        self.persona = persona
        self.threadUrl = threadUrl
    }
}

public enum AgentResult: Hashable, Sendable {
    case ok(agentId: String)
    case rejected(String)
    case offline
    case dropped
    case timedOut

    public static let refused = "Crew refused it. Try again."

    public var isOK: Bool {
        if case .ok = self { return true }
        return false
    }

    public var agentId: String? {
        if case .ok(let agentId) = self { return agentId.isEmpty ? nil : agentId }
        return nil
    }

    public var error: String? {
        switch self {
        case .ok: return nil
        case .rejected(let text): return text
        case .offline: return "No connection to Crew. Try again when it is back."
        case .dropped: return "The connection dropped. Check the list before you try again."
        case .timedOut: return "No answer from Crew. Check the list before you try again."
        }
    }
}

public enum LookSave: Hashable, Sendable {
    case close
    case send(Look)
}

public enum LookChoice {
    public static func save(current: Look?, picked: Look?) -> LookSave {
        guard let picked, picked != current else { return .close }
        return .send(picked)
    }
}
