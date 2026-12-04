import Foundation

public enum AgentSlug {
    public static let limit = 40

    static let cyrillic: [Character: String] = [
        "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i", "й": "y",
        "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f",
        "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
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
        let cut = String(out.prefix(limit))
        return cut.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }
}

public enum NewAgentText {
    public static let title = "New agent"
    public static let namePlaceholder = "Marketing"
    public static let creating = "Creating…"
    public static let archivedTitle = "Archived"
    public static let restore = "Restore"
    public static let nameLimit = 32
    public static let areaLimit = 4000
    public static let personaLimit = 1500

    public static func folder(projectsDir: String, name: String) -> String {
        let slug = AgentSlug.of(name)
        var dir = projectsDir.trimmingCharacters(in: .whitespacesAndNewlines)
        while dir.count > 1 && dir.hasSuffix("/") { dir.removeLast() }
        guard !dir.isEmpty else { return "" }
        return "Folder: \(dir)/\(slug)"
    }

    public static func archived(_ iso: String, now: Date, calendar: Calendar) -> String {
        guard let date = CrewDate.parse(iso) else { return "archived" }
        let days = ChatDay.daysBetween(date, and: now, calendar: calendar)
        if days == 0 { return "archived today" }
        if days == 1 { return "archived yesterday" }
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        let month = String(ChatDay.months[max(0, min(11, (parts.month ?? 1) - 1))].prefix(3))
        let day = "\(month) \(parts.day ?? 1)"
        if parts.year != calendar.component(.year, from: now) {
            return "archived \(day), \(parts.year ?? 0)"
        }
        return "archived \(day)"
    }

    public static func archiveQuestion(_ name: String) -> String {
        "Archive \(name)?"
    }

    public static let archiveDetail = "Its chat, memory, project folder and T3 project stay. You can bring it back from New agent → Archived."

    public static func archivePrompt(_ name: String) -> String {
        "\(archiveQuestion(name)) \(archiveDetail)"
    }
}

public struct NewAgentDraft: Hashable, Sendable {
    public var name: String
    public var look: Look?
    public var area: String
    public var persona: String

    public init(name: String = "", look: Look? = nil, area: String = "", persona: String = "") {
        self.name = name
        self.look = look
        self.area = area
        self.persona = persona
    }

    public var cleanName: String? { AgentProfileText.cleanAlias(name) }
    public var cleanArea: String? { AgentProfileText.clean(area) }
    public var cleanPersona: String? { AgentProfileText.clean(persona) }
    public var slug: String { AgentSlug.of(cleanName ?? "") }

    public var isFilled: Bool { cleanName != nil && cleanArea != nil }

    public func canCreate(creating: Bool) -> Bool {
        !creating && isFilled && look != nil
    }

    public func folder(projectsDir: String) -> String {
        NewAgentText.folder(projectsDir: projectsDir, name: cleanName ?? "")
    }

    public var request: NewAgentRequest? {
        guard let name = cleanName, let area = cleanArea, let look else { return nil }
        return NewAgentRequest(name: name, look: look, area: area, persona: cleanPersona)
    }
}

public struct NewAgentRequest: Hashable, Sendable {
    public var name: String
    public var look: Look
    public var area: String
    public var persona: String?

    public init(name: String, look: Look, area: String, persona: String?) {
        self.name = name
        self.look = look
        self.area = area
        self.persona = persona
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
