import CrewKit
import Foundation

enum SharedGroup {
    static let identifier: String? = (Bundle.main.object(forInfoDictionaryKey: "CrewAppGroup") as? String).flatMap { $0.isEmpty ? nil : $0 }

    static let container: URL? = identifier.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }

    static let store: ShareStore? = {
        guard var root = container?.appendingPathComponent("Crew", isDirectory: true) else { return nil }
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
        return ShareStore(root: root)
    }()
}
