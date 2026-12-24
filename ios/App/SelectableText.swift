import SwiftUI
import UIKit
import CrewKit

extension NSAttributedString.Key {
    static let crewQuoteBar: NSAttributedString.Key = NSAttributedString.Key("CrewQuoteBar")
}

struct BubbleTextPart: Identifiable {
    enum Kind {
        case text(NSAttributedString)
        case code(NSAttributedString)
        case table(head: [String], rows: [[String]])
        case rule
    }

    let id: Int
    let kind: Kind
    let indent: CGFloat
    let space: CGFloat
    let key: String
}

struct BubbleTextDocument {
    let parts: [BubbleTextPart]
    let takesMeta: Bool
}

struct BubbleFonts {
    let body: UIFont
    let title3: UIFont
    let code: UIFont
    let marker: UIFont

    static func current() -> BubbleFonts {
        let body: UIFont = UIFont.preferredFont(forTextStyle: .body)
        return BubbleFonts(
            body: body,
            title3: UIFont.preferredFont(forTextStyle: .title3),
            code: UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular),
            marker: UIFont.monospacedDigitSystemFont(ofSize: body.pointSize, weight: .regular)
        )
    }
}

@MainActor
enum BubbleText {
    static let markerColumn: CGFloat = 16
    static let markerGap: CGFloat = 6
    static let quoteIndent: CGFloat = 13
    static let codeLineSpacing: CGFloat = 4

    private struct Key: Hashable {
        let text: String
        let markdown: Bool
        let base: String?
        let size: CGFloat
    }

    private static var documents: [Key: BubbleTextDocument] = [:]

    static func document(_ text: String, markdown: Bool, base: String?) -> BubbleTextDocument {
        let size: CGFloat = UIFont.preferredFont(forTextStyle: .body).pointSize
        let key: Key = Key(text: text, markdown: markdown, base: base, size: size)
        if let hit = documents[key] { return hit }
        let fonts: BubbleFonts = BubbleFonts.current()
        #if CREW_PERF
        let started: CFTimeInterval = CACurrentMediaTime()
        defer { SwitchProbe.shared.spend("markdown", since: started) }
        #endif
        let prefix: String = (markdown ? "m|" : "p|") + "\(fonts.body.pointSize)|" + (base ?? "") + "|" + text
        let made: BubbleTextDocument = markdown ? markdownDocument(text, base: base, fonts: fonts, prefix: prefix) : plainDocument(text, fonts: fonts, prefix: prefix)
        if documents.count >= 600 { documents.removeAll(keepingCapacity: true) }
        documents[key] = made
        return made
    }

    static func sheet(_ text: String, markdown: Bool) -> NSAttributedString {
        let document: BubbleTextDocument = BubbleText.document(text, markdown: markdown, base: nil)
        let fonts: BubbleFonts = BubbleFonts.current()
        let out: NSMutableAttributedString = NSMutableAttributedString()
        for part in document.parts {
            let piece: NSMutableAttributedString
            switch part.kind {
            case .text(let run):
                piece = NSMutableAttributedString(attributedString: run)
            case .code(let code):
                piece = NSMutableAttributedString(attributedString: code)
            case .table(let head, let rows):
                let lines: [String] = ([head] + rows).map { (row: [String]) -> String in
                    row.map { MarkdownParser.plain(MarkdownParser.inline($0)) }.joined(separator: "\t")
                }
                piece = NSMutableAttributedString(string: lines.joined(separator: "\n"), attributes: [.font: UIFont.preferredFont(forTextStyle: .footnote), .foregroundColor: PaletteUI.text])
            case .rule:
                continue
            }
            if piece.length == 0 { continue }
            let full: NSRange = NSRange(location: 0, length: piece.length)
            if case .text = part.kind {} else {
                let style: NSMutableParagraphStyle = NSMutableParagraphStyle()
                if case .code = part.kind {
                    style.lineSpacing = codeLineSpacing
                }
                style.firstLineHeadIndent = part.indent
                style.headIndent = part.indent
                piece.addAttribute(.paragraphStyle, value: style, range: full)
            }
            let first: NSRange = (piece.string as NSString).paragraphRange(for: NSRange(location: 0, length: 0))
            let current: NSParagraphStyle = (piece.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle) ?? NSParagraphStyle()
            let spaced: NSMutableParagraphStyle = (current.mutableCopy() as? NSMutableParagraphStyle) ?? NSMutableParagraphStyle()
            spaced.paragraphSpacingBefore = out.length == 0 ? 0 : part.space
            piece.addAttribute(.paragraphStyle, value: spaced, range: first)
            if out.length > 0 {
                out.append(NSAttributedString(string: "\n", attributes: [.font: fonts.body]))
            }
            out.append(piece)
        }
        return out
    }

    static func metaSize(_ placeholder: String) -> CGSize {
        let font: UIFont = UIFont.monospacedDigitSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .caption2).pointSize, weight: .regular)
        let width: CGFloat = (placeholder as NSString).size(withAttributes: [.font: font]).width
        return CGSize(width: ceil(width), height: ceil(font.lineHeight))
    }

    private static func plainDocument(_ text: String, fonts: BubbleFonts, prefix: String) -> BubbleTextDocument {
        let run: NSMutableAttributedString = inline(MarkdownParser.linkify(text), base: fonts.body, weight: .regular, color: PaletteUI.text)
        return BubbleTextDocument(parts: [BubbleTextPart(id: 0, kind: .text(run), indent: 0, space: 0, key: prefix + "#0")], takesMeta: true)
    }

    private static func markdownDocument(_ text: String, base: String?, fonts: BubbleFonts, prefix: String) -> BubbleTextDocument {
        let blocks: [MarkdownBlock] = TextCache.shared.blocks(text)
        let flow: [MarkdownFlowPart] = MarkdownFlow.parts(blocks)
        var parts: [BubbleTextPart] = []
        for (index, part) in flow.enumerated() {
            let key: String = prefix + "#\(index)"
            let space: CGFloat = CGFloat(part.spaceBefore)
            switch part {
            case .text(let lines):
                parts.append(BubbleTextPart(id: index, kind: .text(run(lines, base: base, fonts: fonts)), indent: 0, space: space, key: key))
            case .code(let code, let outer, _):
                parts.append(BubbleTextPart(id: index, kind: .code(BubbleText.code(code, fonts: fonts)), indent: indentation(outer, fonts: fonts), space: space, key: key))
            case .table(let head, let rows, let outer, _):
                parts.append(BubbleTextPart(id: index, kind: .table(head: head, rows: rows), indent: indentation(outer, fonts: fonts), space: space, key: key))
            case .rule(let outer, _):
                parts.append(BubbleTextPart(id: index, kind: .rule, indent: indentation(outer, fonts: fonts), space: space, key: key))
            }
        }
        return BubbleTextDocument(parts: parts, takesMeta: MarkdownView.takesTrailer(blocks))
    }

    static func code(_ text: String, fonts: BubbleFonts) -> NSAttributedString {
        let style: NSMutableParagraphStyle = NSMutableParagraphStyle()
        style.lineSpacing = codeLineSpacing
        return NSAttributedString(string: text, attributes: [.font: fonts.code, .foregroundColor: PaletteUI.text, .paragraphStyle: style])
    }

    static func markerWidth(_ marker: String, fonts: BubbleFonts) -> CGFloat {
        ceil((marker as NSString).size(withAttributes: [.font: fonts.marker]).width)
    }

    static func indentation(_ outer: [String], fonts: BubbleFonts) -> CGFloat {
        outer.reduce(CGFloat(0)) { (sum: CGFloat, marker: String) -> CGFloat in
            sum + max(markerColumn, markerWidth(marker, fonts: fonts)) + markerGap
        }
    }

    static func run(_ lines: [MarkdownFlowLine], base: String?, fonts: BubbleFonts) -> NSAttributedString {
        flow(lines, base: base, fonts: fonts).text
    }

    static func flow(_ lines: [MarkdownFlowLine], base: String?, fonts: BubbleFonts) -> (text: NSAttributedString, paragraphs: [NSRange]) {
        let out: NSMutableAttributedString = NSMutableAttributedString()
        var paragraphs: [NSRange] = []
        for (index, line) in lines.enumerated() {
            let indent: CGFloat = indentation(line.outer, fonts: fonts)
            let style: NSMutableParagraphStyle = NSMutableParagraphStyle()
            style.paragraphSpacingBefore = index == 0 ? 0 : CGFloat(line.spaceBefore)
            style.firstLineHeadIndent = indent
            style.headIndent = indent
            let spans: [InlineSpan] = MarkdownParser.inline(line.text, base: base)
            let piece: NSMutableAttributedString
            var lead: Int = 0
            switch line.kind {
            case .paragraph:
                piece = inline(spans, base: fonts.body, weight: .regular, color: PaletteUI.text)
            case .heading(let level):
                piece = inline(spans, base: level <= 1 ? fonts.title3 : fonts.body, weight: .semibold, color: PaletteUI.text)
            case .quote:
                piece = inline(spans, base: fonts.body, weight: .regular, color: PaletteUI.text2)
                style.firstLineHeadIndent = indent + quoteIndent
                style.headIndent = indent + quoteIndent
                piece.addAttribute(.crewQuoteBar, value: NSNumber(value: Double(indent)), range: NSRange(location: 0, length: piece.length))
            case .item(let marker):
                let width: CGFloat = markerWidth(marker, fonts: fonts)
                let column: CGFloat = max(markerColumn, width)
                let start: CGFloat = indent + column + markerGap
                style.firstLineHeadIndent = indent + column - width
                style.headIndent = start
                style.tabStops = [NSTextTab(textAlignment: .left, location: start)]
                style.defaultTabInterval = start
                piece = NSMutableAttributedString(string: marker + "\t", attributes: [.font: fonts.marker, .foregroundColor: PaletteUI.text])
                lead = piece.length
                piece.append(inline(spans, base: fonts.body, weight: .regular, color: PaletteUI.text))
            }
            var lineFont: UIFont = fonts.body
            if case .heading(let level) = line.kind, level <= 1 {
                lineFont = fonts.title3
            }
            style.minimumLineHeight = lineFont.lineHeight
            style.maximumLineHeight = lineFont.lineHeight
            let full: NSRange = NSRange(location: 0, length: piece.length)
            piece.addAttribute(.paragraphStyle, value: style, range: full)
            let breaks: NSRange = (piece.string as NSString).range(of: "\n")
            if breaks.location != NSNotFound {
                let continued: NSMutableParagraphStyle = (style.mutableCopy() as? NSMutableParagraphStyle) ?? NSMutableParagraphStyle()
                continued.paragraphSpacingBefore = 0
                continued.firstLineHeadIndent = style.headIndent
                let from: Int = breaks.location + 1
                piece.addAttribute(.paragraphStyle, value: continued, range: NSRange(location: from, length: piece.length - from))
            }
            if out.length > 0 {
                var attributes: [NSAttributedString.Key: Any] = out.attributes(at: out.length - 1, effectiveRange: nil)
                attributes[.link] = nil
                attributes[.backgroundColor] = nil
                attributes[.strikethroughStyle] = nil
                out.append(NSAttributedString(string: "\n", attributes: attributes))
            }
            paragraphs.append(NSRange(location: out.length + lead, length: piece.length - lead))
            out.append(piece)
        }
        return (out, paragraphs)
    }

    static func inline(_ spans: [InlineSpan], base: UIFont, weight: UIFont.Weight, color: UIColor) -> NSMutableAttributedString {
        let out: NSMutableAttributedString = NSMutableAttributedString()
        for span in spans {
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font(base: base, weight: span.bold ? .bold : weight, italic: span.italic, mono: span.code),
                .foregroundColor: color,
            ]
            if span.code {
                attributes[.backgroundColor] = PaletteUI.muted
            }
            if span.strike {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let link = span.link {
                attributes[.link] = link
            }
            out.append(NSAttributedString(string: span.text, attributes: attributes))
        }
        return out
    }

    static func font(base: UIFont, weight: UIFont.Weight, italic: Bool, mono: Bool) -> UIFont {
        let size: CGFloat = base.pointSize
        var font: UIFont
        if mono {
            font = UIFont.monospacedSystemFont(ofSize: size, weight: weight)
        } else if weight == .regular {
            font = base
        } else {
            font = UIFont.systemFont(ofSize: size, weight: weight)
        }
        if italic, let descriptor = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)) {
            font = UIFont(descriptor: descriptor, size: size)
        }
        return font
    }
}

@MainActor
final class TextMeasure {
    static let shared: TextMeasure = TextMeasure()
    static let slack: CGFloat = 1

    private struct Key: Hashable {
        let text: String
        let width: CGFloat
        let meta: CGFloat
    }

    private let storage: NSTextStorage = NSTextStorage()
    private let manager: NSLayoutManager = NSLayoutManager()
    private let container: NSTextContainer = NSTextContainer(size: CGSize(width: 1, height: CGFloat.greatestFiniteMagnitude))
    private var sizes: [Key: CGSize] = [:]

    init() {
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
    }

    func size(_ text: NSAttributedString, key: String, width: CGFloat?, meta: CGSize?) -> CGSize {
        let limit: CGFloat? = width.map { (value: CGFloat) -> CGFloat in max(1, (value * 4).rounded(.down) / 4) }
        let cacheKey: Key = Key(text: key, width: limit ?? -1, meta: meta?.width ?? 0)
        if let hit = sizes[cacheKey] { return hit }
        let room: CGFloat = limit.map { $0 + TextMeasure.slack } ?? CGFloat.greatestFiniteMagnitude
        storage.setAttributedString(text)
        container.size = CGSize(width: room, height: CGFloat.greatestFiniteMagnitude)
        manager.ensureLayout(for: container)
        let used: CGRect = manager.usedRect(for: container)
        var width: CGFloat = used.width
        var height: CGFloat = used.height
        if let meta, manager.numberOfGlyphs > 0 {
            let last: CGRect = manager.lineFragmentUsedRect(forGlyphAt: manager.numberOfGlyphs - 1, effectiveRange: nil)
            if last.maxX + meta.width <= room {
                width = max(width, last.maxX + meta.width)
            } else {
                height += meta.height
                width = max(width, meta.width)
            }
        }
        var result: CGSize = CGSize(width: ceil(width), height: ceil(height))
        if let limit {
            result.width = min(result.width, limit)
        }
        if sizes.count >= 4000 { sizes.removeAll(keepingCapacity: true) }
        sizes[cacheKey] = result
        return result
    }
}

final class CrewLayoutManager: NSLayoutManager {
    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage else { return }
        let characters: NSRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        storage.enumerateAttribute(.crewQuoteBar, in: characters, options: []) { (value: Any?, range: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
            guard let indent = value as? NSNumber else { return }
            let glyphs: NSRange = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            var top: CGFloat = CGFloat.greatestFiniteMagnitude
            var bottom: CGFloat = -CGFloat.greatestFiniteMagnitude
            enumerateLineFragments(forGlyphRange: glyphs) { (_: CGRect, used: CGRect, _: NSTextContainer, _: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
                top = min(top, used.minY)
                bottom = max(bottom, used.maxY)
            }
            guard bottom > top else { return }
            PaletteUI.separator.setFill()
            UIBezierPath(rect: CGRect(x: origin.x + CGFloat(indent.doubleValue), y: origin.y + top, width: 3, height: bottom - top)).fill()
        }
        storage.enumerateAttribute(.crewFound, in: characters, options: []) { (value: Any?, range: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
            guard let color = value as? UIColor else { return }
            color.setFill()
            for rect in markRects(range) {
                UIBezierPath(roundedRect: rect.offsetBy(dx: origin.x, dy: origin.y), cornerRadius: 3).fill()
            }
        }
    }

    func markRects(_ characters: NSRange) -> [CGRect] {
        let glyphs: NSRange = glyphRange(forCharacterRange: characters, actualCharacterRange: nil)
        var rects: [CGRect] = []
        enumerateLineFragments(forGlyphRange: glyphs) { (_: CGRect, used: CGRect, container: NSTextContainer, line: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
            let part: NSRange = NSIntersectionRange(line, glyphs)
            guard part.length > 0 else { return }
            let box: CGRect = self.boundingRect(forGlyphRange: part, in: container)
            rects.append(CGRect(x: box.minX, y: used.minY, width: box.width, height: used.height))
        }
        return rects
    }
}

final class CrewTextView: UITextView {
    static let links: [NSAttributedString.Key: Any] = [.foregroundColor: PaletteUI.accentText, .underlineStyle: NSUnderlineStyle.single.rawValue]
    static weak var active: CrewTextView?

    var owner: String = ""
    var wraps: Bool = true {
        didSet {
            if wraps != oldValue { setNeedsLayout() }
        }
    }
    private let keeper: NSTextStorage

    init() {
        let storage: NSTextStorage = NSTextStorage()
        let manager: CrewLayoutManager = CrewLayoutManager()
        let container: NSTextContainer = NSTextContainer(size: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = false
        container.heightTracksTextView = false
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        keeper = storage
        super.init(frame: .zero, textContainer: container)
        isEditable = false
        isSelectable = true
        isScrollEnabled = false
        backgroundColor = .clear
        textContainerInset = .zero
        clipsToBounds = false
        linkTextAttributes = CrewTextView.links
        dropContextMenus()
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func layoutSubviews() {
        if bounds.width > 0 {
            let width: CGFloat = wraps ? bounds.width + TextMeasure.slack + 0.25 : CGFloat.greatestFiniteMagnitude
            if textContainer.size.width != width {
                textContainer.size = CGSize(width: width, height: CGFloat.greatestFiniteMagnitude)
            }
        }
        super.layoutSubviews()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        dropContextMenus()
    }

    override func becomeFirstResponder() -> Bool {
        let became: Bool = super.becomeFirstResponder()
        if became {
            if let other = CrewTextView.active, other !== self {
                other.selectedRange = NSRange(location: 0, length: 0)
            }
            CrewTextView.active = self
        }
        return became
    }

    static func selection(owner: String) -> String? {
        guard let view = active, view.owner == owner, view.selectedRange.length > 0 else { return nil }
        let whole: NSString = view.attributedText.string as NSString
        guard NSMaxRange(view.selectedRange) <= whole.length else { return nil }
        let picked: String = whole.substring(with: view.selectedRange)
        return picked.isEmpty ? nil : picked
    }

    private func dropContextMenus() {
        for interaction in interactions where interaction is UIContextMenuInteraction {
            removeInteraction(interaction)
        }
    }
}

final class CrewTextHost: UIView, ChatMarked {
    static let settle: TimeInterval = 0.12

    private let storage: NSTextStorage = NSTextStorage()
    private let manager: CrewLayoutManager = CrewLayoutManager()
    private let container: NSTextContainer = NSTextContainer(size: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
    private var text: NSAttributedString = NSAttributedString()
    private(set) var key: String = ""
    private var find: ChatFind?
    private var marks: [NSRange] = []
    private(set) var textView: CrewTextView?
    private var hovering: Bool = false
    private var armed: Bool = false
    weak var delegate: UITextViewDelegate?
    var owner: String = "" {
        didSet { textView?.owner = owner }
    }
    var wraps: Bool = true {
        didSet {
            if wraps != oldValue {
                textView?.wraps = wraps
                setNeedsLayout()
            }
        }
    }

    init() {
        super.init(frame: .zero)
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        clipsToBounds = false
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (host: CrewTextHost, _: UITraitCollection) in
            host.setNeedsDisplay()
        }
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func show(_ text: NSAttributedString, key: String, find: ChatFind? = nil) {
        let changed: Bool = key != self.key
        guard changed || find != self.find else { return }
        self.key = key
        self.text = text
        self.find = find
        marks = ChatMarks.ranges(find, in: text.string)
        storage.setAttributedString(painted)
        if let textView {
            let selected: NSRange = textView.selectedRange
            fill(textView)
            if !changed {
                textView.selectedRange = selected
            }
        }
        setNeedsDisplay()
    }

    private var painted: NSAttributedString {
        ChatMarks.painted(CrewTextHost.drawn(text), marks, current: find?.current == true)
    }

    private func fill(_ view: CrewTextView) {
        view.linkTextAttributes = marks.isEmpty ? CrewTextView.links : [:]
        view.attributedText = marks.isEmpty ? text : painted
    }

    var markRects: [CGRect] {
        guard !marks.isEmpty else { return [] }
        layoutIfNeeded()
        manager.ensureLayout(for: container)
        return marks.compactMap { (mark: NSRange) -> CGRect? in
            let rects: [CGRect] = manager.markRects(mark)
            return rects.dropFirst().reduce(rects.first) { (all: CGRect?, rect: CGRect) -> CGRect? in all?.union(rect) }
        }
    }

    override var accessibilityLabel: String? {
        get { textView == nil ? text.string : nil }
        set {}
    }

    static func drawn(_ text: NSAttributedString) -> NSAttributedString {
        let out: NSMutableAttributedString = NSMutableAttributedString(attributedString: text)
        out.enumerateAttribute(.link, in: NSRange(location: 0, length: out.length), options: []) { (value: Any?, range: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
            guard value != nil else { return }
            out.addAttributes([.foregroundColor: PaletteUI.accentText, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
        }
        return out
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.width > 0 {
            let width: CGFloat = wraps ? bounds.width + TextMeasure.slack + 0.25 : CGFloat.greatestFiniteMagnitude
            if container.size.width != width {
                container.size = CGSize(width: width, height: CGFloat.greatestFiniteMagnitude)
                setNeedsDisplay()
            }
        }
        textView?.frame = bounds
    }

    override func draw(_ rect: CGRect) {
        guard textView == nil else { return }
        let glyphs: NSRange = manager.glyphRange(forBoundingRect: rect, in: container)
        manager.drawBackground(forGlyphRange: glyphs, at: .zero)
        manager.drawGlyphs(forGlyphRange: glyphs, at: .zero)
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if textView == nil, event?.type == .touches, isUserInteractionEnabled, !isHidden, self.point(inside: point, with: event) {
            wake()
        }
        return super.hitTest(point, with: event)
    }

    @objc private func hovered(_ hover: UIHoverGestureRecognizer) {
        switch hover.state {
        case .began, .changed:
            hovering = true
            arm()
        default:
            hovering = false
        }
    }

    private func arm() {
        guard textView == nil, !armed else { return }
        armed = true
        let spot: CGPoint = convert(CGPoint.zero, to: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + CrewTextHost.settle) { [weak self] in
            guard let self else { return }
            self.armed = false
            guard self.hovering, self.textView == nil, self.window != nil else { return }
            if self.convert(CGPoint.zero, to: nil) == spot {
                self.wake()
            } else {
                self.arm()
            }
        }
    }

    private func wake() {
        guard textView == nil else { return }
        #if CREW_PERF
        let started: CFTimeInterval = CACurrentMediaTime()
        defer { SwitchProbe.shared.spend("tv-make", since: started) }
        #endif
        let view: CrewTextView = CrewTextView()
        view.delegate = delegate
        view.owner = owner
        view.wraps = wraps
        fill(view)
        view.frame = bounds
        addSubview(view)
        view.layoutIfNeeded()
        textView = view
        isAccessibilityElement = false
        setNeedsDisplay()
    }
}

struct SelectableText: UIViewRepresentable {
    let text: NSAttributedString
    let key: String
    var owner: String = ""
    var wraps: Bool = true
    var meta: CGSize? = nil
    @Environment(\.openURL) private var openURL
    @Environment(\.chatFind) private var find: ChatFind?

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> CrewTextHost {
        let host: CrewTextHost = CrewTextHost()
        host.delegate = context.coordinator
        apply(host, coordinator: context.coordinator)
        return host
    }

    func updateUIView(_ host: CrewTextHost, context: Context) {
        apply(host, coordinator: context.coordinator)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: CrewTextHost, context: Context) -> CGSize? {
        var width: CGFloat? = nil
        if wraps, let proposed = proposal.width, proposed.isFinite {
            width = proposed
        }
        return TextMeasure.shared.size(text, key: key, width: width, meta: meta)
    }

    private func apply(_ host: CrewTextHost, coordinator: Coordinator) {
        coordinator.open = openURL
        host.owner = owner
        host.wraps = wraps
        host.show(text, key: key, find: find)
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var open: OpenURLAction?

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content, let open else { return defaultAction }
            return UIAction { (_: UIAction) in
                open(url)
            }
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem, defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            nil
        }
    }
}

struct SelectableBubbleText: View {
    let text: String
    let markdown: Bool
    let owner: String
    let meta: String
    @Environment(\.serverFileBase) private var base

    var body: some View {
        let document: BubbleTextDocument = BubbleText.document(text, markdown: markdown, base: base)
        let last: Int = document.parts.count - 1
        VStack(alignment: .leading, spacing: 0) {
            ForEach(document.parts) { (part: BubbleTextPart) in
                partView(part, meta: part.id == document.parts.last?.id && document.takesMeta)
                    .padding(.leading, part.indent)
                    .padding(.top, part.space)
            }
            if !document.takesMeta || last < 0 {
                Color.clear
                    .frame(width: 44, height: 13)
                    .padding(.top, 2)
            }
        }
    }

    @ViewBuilder
    private func partView(_ part: BubbleTextPart, meta takes: Bool) -> some View {
        switch part.kind {
        case .text(let run):
            SelectableText(text: run, key: part.key, owner: owner, meta: takes ? BubbleText.metaSize(meta) : nil)
        case .code(let code):
            SelectableCodeBlock(text: code, key: part.key, owner: owner)
        case .table(let head, let rows):
            MarkdownTableView(head: head, rows: rows)
        case .rule:
            Rectangle()
                .fill(Palette.separator)
                .frame(height: 1)
                .padding(.vertical, 2)
        }
    }
}

struct SelectableCodeBlock: View {
    let text: NSAttributedString
    let key: String
    let owner: String

    var body: some View {
        CodeBox {
            SelectableText(text: text, key: key, owner: owner, wraps: false)
        }
    }
}
