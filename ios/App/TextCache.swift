import Foundation
import CrewKit

final class TextCache: @unchecked Sendable {
    static let shared: TextCache = TextCache()
    static let limit: Int = 1000

    private struct InlineKey: Hashable {
        let text: String
        let base: String?
        let linkify: Bool
    }

    private let lock: NSLock = NSLock()
    private var blocks: [String: [MarkdownBlock]] = [:]
    private var inlines: [InlineKey: AttributedString] = [:]
    private var plain: [String: Bool] = [:]

    func blocks(_ text: String) -> [MarkdownBlock] {
        if let hit = lock.withLock({ blocks[text] }) { return hit }
        let parsed: [MarkdownBlock] = MarkdownParser.blocks(text)
        lock.withLock {
            if blocks.count >= TextCache.limit { blocks.removeAll(keepingCapacity: true) }
            blocks[text] = parsed
        }
        return parsed
    }

    func inline(_ text: String, base: String?, linkify: Bool, make: () -> AttributedString) -> AttributedString {
        let key = InlineKey(text: text, base: base, linkify: linkify)
        if let hit = lock.withLock({ inlines[key] }) { return hit }
        let made: AttributedString = make()
        lock.withLock {
            if inlines.count >= TextCache.limit { inlines.removeAll(keepingCapacity: true) }
            inlines[key] = made
        }
        return made
    }

    func canReply(_ message: Message) -> Bool {
        guard message.kind == .text, message.role == .andrei || message.role == .agent else { return false }
        if hasPlainText(message.text ?? "") { return true }
        return message.canBeReplyTarget
    }

    private func hasPlainText(_ text: String) -> Bool {
        if let hit = lock.withLock({ plain[text] }) { return hit }
        let found: Bool = !PlainText.from(markdown: text).isEmpty
        lock.withLock {
            if plain.count >= TextCache.limit { plain.removeAll(keepingCapacity: true) }
            plain[text] = found
        }
        return found
    }
}
