import Foundation

public enum ServerAddress {
    public static let unset = URL(string: "wss://crew.invalid/ws")!

    public static func parse(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss", let host = url.host, !host.isEmpty else {
            return nil
        }
        return url
    }

    public static func resolve(stored: String?, cachedServer: String?) -> URL? {
        if let stored, let url = parse(stored) { return url }
        if let cachedServer, let url = parse(cachedServer) { return url }
        return nil
    }
}
