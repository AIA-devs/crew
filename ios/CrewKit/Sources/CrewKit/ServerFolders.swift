import Foundation

public enum ServerFolderEntryKind: String, Hashable, Sendable {
    case folder
    case file
}

public struct ServerFolderEntry: Hashable, Sendable, Decodable, Identifiable {
    public var name: String
    public var path: String
    public var kind: ServerFolderEntryKind
    public var size: Int?
    public var modifiedAt: String?
    public var link: Bool
    public var display: String?
    public var place: String?
    public var agentId: String?

    public init(name: String? = nil, path: String, kind: ServerFolderEntryKind, size: Int? = nil, modifiedAt: String? = nil, link: Bool = false, display: String? = nil, place: String? = nil, agentId: String? = nil) {
        self.name = name ?? ServerFile.lastPart(path)
        self.path = path
        self.kind = kind
        self.size = size
        self.modifiedAt = modifiedAt
        self.link = link
        self.display = display
        self.place = place
        self.agentId = agentId
    }

    public var id: String {
        path
    }

    public var isFolder: Bool {
        kind == .folder
    }

    private enum Keys: String, CodingKey {
        case name, path, kind, size, modifiedAt, link, display, place, agentId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let path = try c.decode(String.self, forKey: .path)
        guard !path.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .path, in: c, debugDescription: "empty path")
        }
        let kind: String? = c.lenient(String.self, .kind)
        let size: Int? = c.lenient(Int.self, .size)
        self.init(
            name: c.lenient(String.self, .name).flatMap { (name: String) -> String? in name.isEmpty ? nil : name },
            path: path,
            kind: kind == "folder" ? .folder : .file,
            size: size.map { (value: Int) -> Int in max(0, value) },
            modifiedAt: ServerFolderEntry.date(c, .modifiedAt),
            link: c.lenient(Bool.self, .link) ?? false,
            display: c.lenient(String.self, .display),
            place: c.lenient(String.self, .place),
            agentId: c.lenient(String.self, .agentId)
        )
    }

    private static func date(_ c: KeyedDecodingContainer<Keys>, _ key: Keys) -> String? {
        if let text = c.lenient(String.self, key) { return text }
        return c.lenient(Double.self, key).map { (number: Double) -> String in String(number) }
    }
}

public struct ServerFolderCrumb: Hashable, Sendable, Decodable {
    public var name: String
    public var path: String

    public init(name: String? = nil, path: String) {
        self.name = name ?? ServerFile.lastPart(path)
        self.path = path
    }

    private enum Keys: String, CodingKey {
        case name, path
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let path = try c.decode(String.self, forKey: .path)
        self.init(name: c.lenient(String.self, .name).flatMap { (name: String) -> String? in name.isEmpty ? nil : name }, path: path)
    }
}

public struct ServerFolder: Hashable, Sendable, Decodable {
    public var isWorkspace: Bool
    public var path: String
    public var display: String
    public var name: String
    public var parent: String?
    public var crumbs: [ServerFolderCrumb]
    public var entries: [ServerFolderEntry]
    public var total: Int
    public var hidden: Int
    public var truncated: Bool

    public init(path: String, display: String? = nil, name: String? = nil, parent: String? = nil, crumbs: [ServerFolderCrumb] = [], entries: [ServerFolderEntry] = [], total: Int? = nil, hidden: Int = 0, truncated: Bool = false) {
        self.isWorkspace = path.isEmpty
        self.path = path
        self.display = display ?? (path.isEmpty ? ServerFolderText.workspace : path)
        self.name = name ?? (path.isEmpty ? ServerFolderText.workspace : ServerFile.lastPart(path))
        self.parent = parent
        self.crumbs = crumbs
        self.entries = entries
        self.total = total ?? entries.count
        self.hidden = hidden
        self.truncated = truncated
    }

    private enum Keys: String, CodingKey {
        case kind, path, display, name, parent, crumbs, entries, total, hidden, truncated
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let workspace: Bool = c.lenient(String.self, .kind) == "workspace"
        let path: String
        if workspace {
            path = ""
        } else {
            path = try c.decode(String.self, forKey: .path)
            guard !path.isEmpty else {
                throw DecodingError.dataCorruptedError(forKey: .path, in: c, debugDescription: "empty path")
            }
        }
        let entries: [ServerFolderEntry] = (c.lenient([Lossy<ServerFolderEntry>].self, .entries) ?? []).compactMap(\.value)
        let parent: String? = c.lenient(String.self, .parent)
        self.init(
            path: path,
            display: c.lenient(String.self, .display).flatMap { (text: String) -> String? in text.isEmpty ? nil : text },
            name: c.lenient(String.self, .name).flatMap { (text: String) -> String? in text.isEmpty ? nil : text },
            parent: parent.flatMap { (text: String) -> String? in text.isEmpty ? nil : text },
            crumbs: workspace ? [] : (c.lenient([Lossy<ServerFolderCrumb>].self, .crumbs) ?? []).compactMap(\.value),
            entries: entries,
            total: max(entries.count, c.lenient(Int.self, .total) ?? entries.count),
            hidden: max(0, c.lenient(Int.self, .hidden) ?? 0),
            truncated: c.lenient(Bool.self, .truncated) ?? false
        )
    }

    public var notes: [String] {
        var lines: [String] = []
        if entries.isEmpty && hidden == 0 {
            lines.append(isWorkspace ? ServerFolderText.noPlaces : ServerFolderText.empty)
        }
        if truncated {
            lines.append(ServerFolderText.truncated(shown: entries.count, total: total))
        }
        if hidden > 0 {
            lines.append(ServerFolderText.hidden(hidden))
        }
        return lines
    }
}

public enum ServerFolderState: Hashable, Sendable {
    case loading
    case loaded(ServerFolder)
    case failed(String)

    public var folder: ServerFolder? {
        if case .loaded(let folder) = self { return folder }
        return nil
    }
}

public enum ServerFolderRowState: Hashable, Sendable {
    case file
    case closed
    case loading
    case open
    case failed(String)
}

public enum ServerFolderRowKind: Hashable, Sendable {
    case entry(ServerFolderEntry, state: ServerFolderRowState, display: String)
    case note(String)
}

public struct ServerFolderRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var depth: Int
    public var kind: ServerFolderRowKind

    public init(id: String, depth: Int, kind: ServerFolderRowKind) {
        self.id = id
        self.depth = depth
        self.kind = kind
    }

    public var entry: ServerFolderEntry? {
        if case .entry(let entry, _, _) = kind { return entry }
        return nil
    }

    public var state: ServerFolderRowState? {
        if case .entry(_, let state, _) = kind { return state }
        return nil
    }
}

public struct ServerFolderTree: Hashable, Sendable {
    public static let depthLimit: Int = 64

    public private(set) var rootPath: String
    public private(set) var folders: [String: ServerFolderState]
    public private(set) var expanded: Set<String>
    public private(set) var crumbs: [ServerFolderCrumb]

    public init(root: ServerFolder) {
        rootPath = root.path
        folders = [root.path: .loaded(root)]
        expanded = []
        crumbs = root.crumbs
    }

    public var isWorkspace: Bool {
        rootPath.isEmpty
    }

    public var rootState: ServerFolderState? {
        folders[rootPath]
    }

    public var root: ServerFolder? {
        rootState?.folder
    }

    public var name: String {
        if let root { return root.name }
        if isWorkspace { return ServerFolderText.workspace }
        return crumbs.last?.name ?? ServerFile.lastPart(rootPath)
    }

    public var display: String {
        if let root {
            return root.isWorkspace ? ServerFolderText.places(root.entries.count) : root.display
        }
        return isWorkspace ? ServerFolderText.workspace : rootPath
    }

    public func state(_ path: String) -> ServerFolderState? {
        folders[path]
    }

    public var rows: [ServerFolderRow] {
        guard let root else { return [] }
        var rows: [ServerFolderRow] = []
        append(root, key: nil, depth: 0, display: root.isWorkspace ? nil : root.display, into: &rows)
        return rows
    }

    private func append(_ folder: ServerFolder, key: String?, depth: Int, display: String?, into rows: inout [ServerFolderRow]) {
        for entry in folder.entries {
            let id: String = key.map { (parent: String) -> String in parent + "\u{1}" + entry.name } ?? entry.path
            let shown: String = entry.display ?? display.map { (base: String) -> String in ServerFolderTree.join(base, entry.name) } ?? entry.path
            guard entry.isFolder else {
                rows.append(ServerFolderRow(id: id, depth: depth, kind: .entry(entry, state: .file, display: shown)))
                continue
            }
            guard expanded.contains(entry.path), depth + 1 < ServerFolderTree.depthLimit else {
                rows.append(ServerFolderRow(id: id, depth: depth, kind: .entry(entry, state: .closed, display: shown)))
                continue
            }
            switch folders[entry.path] {
            case .loaded(let child):
                rows.append(ServerFolderRow(id: id, depth: depth, kind: .entry(entry, state: .open, display: shown)))
                append(child, key: id, depth: depth + 1, display: shown, into: &rows)
                let note: String?
                if child.truncated {
                    note = ServerFolderText.truncated(shown: child.entries.count, total: child.total)
                } else if child.entries.isEmpty {
                    note = child.hidden > 0 ? ServerFolderText.hidden(child.hidden) : ServerFolderText.empty
                } else {
                    note = nil
                }
                if let note {
                    rows.append(ServerFolderRow(id: id + "\u{2}", depth: depth + 1, kind: .note(note)))
                }
            case .failed(let message):
                rows.append(ServerFolderRow(id: id, depth: depth, kind: .entry(entry, state: .failed(message), display: shown)))
            case .loading, nil:
                rows.append(ServerFolderRow(id: id, depth: depth, kind: .entry(entry, state: .loading, display: shown)))
            }
        }
    }

    static func join(_ base: String, _ name: String) -> String {
        base.hasSuffix("/") ? base + name : base + "/" + name
    }

    public mutating func begin(_ path: String) {
        if folders[path]?.folder == nil {
            folders[path] = .loading
        }
    }

    public mutating func loaded(_ folder: ServerFolder, asked path: String) {
        if path != folder.path {
            if folders[path] == .loading {
                folders[path] = nil
            }
            if expanded.remove(path) != nil {
                expanded.insert(folder.path)
            }
            if rootPath == path {
                rootPath = folder.path
            }
        }
        folders[folder.path] = .loaded(folder)
        if folder.path == rootPath {
            crumbs = folder.crumbs
        }
    }

    public mutating func failed(_ path: String, message: String) {
        folders[path] = .failed(message)
    }

    @discardableResult
    public mutating func toggle(_ path: String) -> Bool {
        if expanded.contains(path) {
            expanded.remove(path)
            if case .failed = folders[path] {
                folders[path] = nil
            }
            return false
        }
        expanded.insert(path)
        return needsLoad(path)
    }

    public mutating func retry(_ path: String) -> Bool {
        guard case .failed = folders[path] else { return false }
        folders[path] = .loading
        return true
    }

    @discardableResult
    public mutating func reroot(_ path: String) -> Bool {
        guard path != rootPath else { return false }
        let old: [ServerFolderCrumb] = crumbs
        if path.isEmpty {
            for crumb in old {
                expanded.insert(crumb.path)
            }
            crumbs = []
        } else if let index = old.firstIndex(where: { (crumb: ServerFolderCrumb) -> Bool in crumb.path == path }) {
            for crumb in old[(index + 1)...] {
                expanded.insert(crumb.path)
            }
            crumbs = Array(old[...index])
        } else if let chain = chain(to: path) {
            crumbs = old + chain.map { (entry: ServerFolderEntry) -> ServerFolderCrumb in ServerFolderCrumb(name: entry.name, path: entry.path) }
        } else {
            crumbs = [ServerFolderCrumb(path: path)]
        }
        rootPath = path
        if let loaded = folders[path]?.folder, !loaded.isWorkspace, !loaded.crumbs.isEmpty {
            crumbs = loaded.crumbs
        }
        return needsLoad(path)
    }

    public var refreshPaths: [String] {
        var paths: [String] = [rootPath]
        var seen: Set<String> = [rootPath]
        for row in rows {
            if let entry = row.entry, row.state == .open, seen.insert(entry.path).inserted {
                paths.append(entry.path)
            }
        }
        return paths
    }

    public var pending: [String] {
        var paths: [String] = []
        var seen: Set<String> = []
        for row in rows {
            if let entry = row.entry, row.state == .loading, folders[entry.path] == nil, seen.insert(entry.path).inserted {
                paths.append(entry.path)
            }
        }
        return paths
    }

    private func needsLoad(_ path: String) -> Bool {
        switch folders[path] {
        case .loaded, .loading: return false
        case .failed, nil: return true
        }
    }

    private func chain(to path: String) -> [ServerFolderEntry]? {
        guard let root else { return nil }
        return chain(in: root, to: path, depth: 0)
    }

    private func chain(in folder: ServerFolder, to path: String, depth: Int) -> [ServerFolderEntry]? {
        guard depth < ServerFolderTree.depthLimit else { return nil }
        for entry in folder.entries where entry.isFolder {
            if entry.path == path { return [entry] }
            if expanded.contains(entry.path), let child = folders[entry.path]?.folder, let rest = chain(in: child, to: path, depth: depth + 1) {
                return [entry] + rest
            }
        }
        return nil
    }
}

public enum ServerFileIcon {
    static let names: [String: String] = [
        "readme": "book.closed",
        "readme.md": "book.closed",
        "readme.txt": "book.closed",
        "license": "checkmark.seal",
        "license.md": "checkmark.seal",
        "license.txt": "checkmark.seal",
        "copying": "checkmark.seal",
        "changelog.md": "clock.arrow.circlepath",
        "dockerfile": "shippingbox",
        "docker-compose.yml": "shippingbox",
        "docker-compose.yaml": "shippingbox",
        "compose.yml": "shippingbox",
        "compose.yaml": "shippingbox",
        ".dockerignore": "shippingbox",
        "makefile": "hammer",
        "package.json": "cube",
        "package-lock.json": "cube",
        "package.swift": "cube",
        "package.resolved": "cube",
        "cargo.toml": "cube",
        "go.mod": "cube",
        "gemfile": "cube",
        "podfile": "cube",
        "requirements.txt": "cube",
        "pyproject.toml": "cube",
        "tsconfig.json": "gearshape",
        ".editorconfig": "gearshape",
        ".nvmrc": "gearshape",
        ".node-version": "gearshape",
        ".tool-versions": "gearshape",
        ".env.example": "gearshape",
        ".env.sample": "gearshape",
        ".env.template": "gearshape",
        ".gitignore": "arrow.triangle.branch",
        ".gitattributes": "arrow.triangle.branch",
        ".gitmodules": "arrow.triangle.branch",
    ]

    static let extensions: [String: String] = [
        "md": "doc.richtext",
        "markdown": "doc.richtext",
        "mdx": "doc.richtext",
        "txt": "doc.plaintext",
        "rtf": "doc.plaintext",
        "swift": "swift",
        "ts": "chevron.left.forwardslash.chevron.right",
        "tsx": "chevron.left.forwardslash.chevron.right",
        "js": "chevron.left.forwardslash.chevron.right",
        "jsx": "chevron.left.forwardslash.chevron.right",
        "mjs": "chevron.left.forwardslash.chevron.right",
        "cjs": "chevron.left.forwardslash.chevron.right",
        "py": "chevron.left.forwardslash.chevron.right",
        "rb": "chevron.left.forwardslash.chevron.right",
        "go": "chevron.left.forwardslash.chevron.right",
        "rs": "chevron.left.forwardslash.chevron.right",
        "java": "chevron.left.forwardslash.chevron.right",
        "kt": "chevron.left.forwardslash.chevron.right",
        "c": "chevron.left.forwardslash.chevron.right",
        "h": "chevron.left.forwardslash.chevron.right",
        "m": "chevron.left.forwardslash.chevron.right",
        "cpp": "chevron.left.forwardslash.chevron.right",
        "cs": "chevron.left.forwardslash.chevron.right",
        "php": "chevron.left.forwardslash.chevron.right",
        "sql": "chevron.left.forwardslash.chevron.right",
        "html": "globe",
        "htm": "globe",
        "css": "paintbrush",
        "scss": "paintbrush",
        "sh": "terminal",
        "bash": "terminal",
        "zsh": "terminal",
        "fish": "terminal",
        "json": "curlybraces",
        "jsonl": "curlybraces",
        "yml": "gearshape",
        "yaml": "gearshape",
        "toml": "gearshape",
        "ini": "gearshape",
        "conf": "gearshape",
        "cfg": "gearshape",
        "plist": "gearshape",
        "xml": "gearshape",
        "png": "photo",
        "jpg": "photo",
        "jpeg": "photo",
        "gif": "photo",
        "webp": "photo",
        "heic": "photo",
        "bmp": "photo",
        "avif": "photo",
        "tif": "photo",
        "tiff": "photo",
        "ico": "photo",
        "svg": "photo",
        "mp3": "waveform",
        "m4a": "waveform",
        "aac": "waveform",
        "wav": "waveform",
        "flac": "waveform",
        "ogg": "waveform",
        "oga": "waveform",
        "opus": "waveform",
        "weba": "waveform",
        "mp4": "film",
        "mov": "film",
        "m4v": "film",
        "webm": "film",
        "mkv": "film",
        "avi": "film",
        "pdf": "doc.richtext",
        "zip": "doc.zipper",
        "tar": "doc.zipper",
        "gz": "doc.zipper",
        "tgz": "doc.zipper",
        "bz2": "doc.zipper",
        "xz": "doc.zipper",
        "7z": "doc.zipper",
        "rar": "doc.zipper",
        "tar.gz": "doc.zipper",
        "csv": "tablecells",
        "tsv": "tablecells",
        "xlsx": "tablecells",
        "xls": "tablecells",
        "numbers": "tablecells",
        "log": "list.bullet.rectangle",
        "sqlite": "cylinder",
        "sqlite3": "cylinder",
        "db": "cylinder",
        "lock": "lock",
    ]

    public static func symbol(name: String, kind: ServerFolderEntryKind) -> String {
        if kind == .folder { return "folder" }
        let lower: String = name.lowercased()
        if let exact = names[lower] { return exact }
        var index: String.Index = lower.startIndex
        while let dot = lower[index...].firstIndex(of: ".") {
            let next: String.Index = lower.index(after: dot)
            if dot != lower.startIndex, let symbol = extensions[String(lower[next...])] {
                return symbol
            }
            index = next
        }
        return "doc"
    }
}

public enum ServerFolderText {
    public static let workspace: String = "Workspace"
    public static let empty: String = "This folder is empty."
    public static let noPlaces: String = "The workspace has no folders on this server."

    public static func truncated(shown: Int, total: Int) -> String {
        "Showing the first \(count(shown)) of \(count(total)) items."
    }

    public static func hidden(_ n: Int) -> String {
        n == 1 ? "1 item is closed: keys, settings and hidden files." : "\(count(n)) items are closed: keys, settings and hidden files."
    }

    public static func places(_ n: Int) -> String {
        n == 1 ? "1 folder" : "\(count(n)) folders"
    }

    public static func count(_ n: Int) -> String {
        let digits: [Character] = Array(String(abs(n)))
        var out: String = n < 0 ? "-" : ""
        for (index, digit) in digits.enumerated() {
            if index > 0 && (digits.count - index) % 3 == 0 {
                out.append(",")
            }
            out.append(digit)
        }
        return out
    }
}
