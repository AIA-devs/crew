import SwiftUI
import UIKit
import CrewKit

struct DocumentLines {
    let font: UIFont
    let charWidth: CGFloat
    let gutter: CGFloat
    let rowHeight: CGFloat
    let marked: Int?

    init(count: Int, marked: Int?) {
        let font: UIFont = UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
        let charWidth: CGFloat = ("0" as NSString).size(withAttributes: [.font: font]).width
        self.font = font
        self.charWidth = charWidth
        self.gutter = ceil(CGFloat(String(count).count) * charWidth) + 2
        self.rowHeight = ceil(font.lineHeight) + 2
        self.marked = marked
    }

    var textX: CGFloat {
        Spacing.gutter + gutter + 14
    }

    func width(columns: Int) -> CGFloat {
        textX + ceil(CGFloat(columns) * charWidth) + Spacing.gutter + 8
    }

    func attributes(_ color: UIColor) -> [NSAttributedString.Key: Any] {
        let style: NSMutableParagraphStyle = NSMutableParagraphStyle()
        style.minimumLineHeight = rowHeight
        style.maximumLineHeight = rowHeight
        style.lineBreakMode = .byClipping
        style.tabStops = []
        style.defaultTabInterval = charWidth * CGFloat(ServerFileText.tabWidth)
        return [.font: font, .foregroundColor: color, .paragraphStyle: style, .baselineOffset: 1]
    }
}

enum DocumentContent {
    case flow(NSAttributedString)
    case code(NSAttributedString)
    case table([[NSAttributedString]])
    case lines(NSAttributedString, first: Int, count: Int, look: DocumentLines)
    case empty
}

@MainActor
struct DocumentSource {
    let id: String
    let count: Int
    let text: (Int) -> DocumentText
    let content: (Int) -> DocumentContent
}

@MainActor
final class DocumentBox {
    let start: Int
    let length: Int
    var frame: CGRect = .zero
    var origin: CGPoint = .zero
    private let storage: NSTextStorage = NSTextStorage()
    private let manager: CrewLayoutManager = CrewLayoutManager()
    private let container: NSTextContainer = NSTextContainer(size: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))

    init(_ text: NSAttributedString, start: Int) {
        self.start = start
        self.length = text.length
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        storage.setAttributedString(CrewTextHost.drawn(text))
    }

    var used: CGSize {
        manager.ensureLayout(for: container)
        return manager.usedRect(for: container).size
    }

    func fit(width: CGFloat) {
        if container.size.width != width {
            container.size = CGSize(width: width, height: CGFloat.greatestFiniteMagnitude)
        }
    }

    func hit(_ point: CGPoint) -> (caret: Int, under: Int) {
        guard length > 0 else { return (0, 0) }
        let spot: CGPoint = CGPoint(x: max(0, point.x - origin.x), y: max(0, point.y - origin.y))
        manager.ensureLayout(for: container)
        let blank: CGRect = manager.extraLineFragmentRect
        if blank.height > 0, spot.y >= blank.minY { return (length, length) }
        var fraction: CGFloat = 0
        let index: Int = min(manager.characterIndex(for: spot, in: container, fractionOfDistanceBetweenInsertionPoints: &fraction), length - 1)
        let cluster: NSRange = storage.mutableString.rangeOfComposedCharacterSequence(at: index)
        let newline: Bool = storage.mutableString.character(at: index) == 10
        return (fraction > 0.5 && !newline ? NSMaxRange(cluster) : cluster.location, cluster.location)
    }

    func link(_ point: CGPoint) -> URL? {
        guard length > 0 else { return nil }
        let spot: CGPoint = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
        let glyph: Int = manager.glyphIndex(for: spot, in: container)
        guard glyph < manager.numberOfGlyphs, manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).contains(spot) else { return nil }
        return storage.attribute(.link, at: manager.characterIndexForGlyph(at: glyph), effectiveRange: nil) as? URL
    }

    var links: [(name: String, url: URL)] {
        var out: [(name: String, url: URL)] = []
        storage.enumerateAttribute(.link, in: NSRange(location: 0, length: length), options: []) { (value: Any?, range: NSRange, _: UnsafeMutablePointer<ObjCBool>) in
            if let url = value as? URL {
                out.append((name: storage.mutableString.substring(with: range), url: url))
            }
        }
        return out
    }

    func rects(_ range: NSRange, past: Bool, right: CGFloat, in rect: CGRect? = nil) -> [CGRect] {
        guard range.length > 0 else { return [] }
        let picked: NSRange = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        let shown: NSRange = rect.map { (rect: CGRect) -> NSRange in
            NSIntersectionRange(picked, manager.glyphRange(forBoundingRect: rect.offsetBy(dx: -origin.x, dy: -origin.y), in: container))
        } ?? picked
        guard shown.length > 0 else { return [] }
        let limit: CGFloat = right - origin.x
        var out: [CGRect] = []
        manager.enumerateEnclosingRects(forGlyphRange: shown, withinSelectedGlyphRange: picked, in: container) { (rect: CGRect, _: UnsafeMutablePointer<ObjCBool>) in
            out.append(CGRect(x: rect.minX, y: rect.minY, width: max(0, min(rect.maxX, limit) - rect.minX), height: rect.height))
        }
        if past, NSMaxRange(shown) == NSMaxRange(picked), let last = out.popLast() {
            out.append(CGRect(x: last.minX, y: last.minY, width: max(last.width, limit - last.minX), height: last.height))
        }
        return out.map { (rect: CGRect) -> CGRect in rect.offsetBy(dx: origin.x, dy: origin.y) }
    }

    func paint(_ rect: CGRect, under: () -> Void) {
        let glyphs: NSRange = manager.glyphRange(forBoundingRect: rect.offsetBy(dx: -origin.x, dy: -origin.y), in: container)
        manager.drawBackground(forGlyphRange: glyphs, at: origin)
        under()
        manager.drawGlyphs(forGlyphRange: glyphs, at: origin)
    }
}

@MainActor
final class DocumentLayout {
    static let cellPadding: CGSize = CGSize(width: 9, height: 4)

    let content: DocumentContent
    let boxes: [DocumentBox]
    private(set) var size: CGSize = .zero

    init(_ content: DocumentContent) {
        self.content = content
        switch content {
        case .empty:
            boxes = []
        case .flow(let text):
            boxes = [DocumentBox(text, start: 0)]
        case .code(let text):
            let box: DocumentBox = DocumentBox(text, start: 0)
            let used: CGSize = box.used
            size = CGSize(width: ceil(used.width), height: ceil(used.height))
            box.frame = CGRect(origin: .zero, size: size)
            boxes = [box]
        case .lines(let text, _, let count, let look):
            let box: DocumentBox = DocumentBox(text, start: 0)
            box.origin = CGPoint(x: look.textX, y: 0)
            size = CGSize(width: 0, height: CGFloat(count) * look.rowHeight)
            box.frame = CGRect(origin: .zero, size: size)
            boxes = [box]
        case .table(let rows):
            var start: Int = 0
            var made: [[DocumentBox]] = []
            var widths: [CGFloat] = []
            var heights: [CGFloat] = []
            for row in rows {
                var cells: [DocumentBox] = []
                var height: CGFloat = 0
                for (column, cell) in row.enumerated() {
                    let box: DocumentBox = DocumentBox(cell, start: start)
                    start += box.length + 1
                    let used: CGSize = box.used
                    let width: CGFloat = ceil(used.width) + DocumentLayout.cellPadding.width * 2
                    if column < widths.count {
                        widths[column] = max(widths[column], width)
                    } else {
                        widths.append(width)
                    }
                    height = max(height, ceil(used.height))
                    cells.append(box)
                }
                made.append(cells)
                heights.append(height + DocumentLayout.cellPadding.height * 2)
            }
            var y: CGFloat = 0
            for (row, cells) in made.enumerated() {
                var x: CGFloat = 0
                for (column, box) in cells.enumerated() {
                    box.frame = CGRect(x: x, y: y, width: widths[column], height: heights[row])
                    box.origin = CGPoint(x: x + DocumentLayout.cellPadding.width, y: y + DocumentLayout.cellPadding.height)
                    x += widths[column]
                }
                y += heights[row]
            }
            size = CGSize(width: widths.reduce(0, +), height: y)
            boxes = made.flatMap { (cells: [DocumentBox]) -> [DocumentBox] in cells }
        }
    }

    var length: Int {
        boxes.last.map { (box: DocumentBox) -> Int in box.start + box.length } ?? 0
    }

    func place(in bounds: CGSize) {
        switch content {
        case .flow:
            boxes.first?.fit(width: bounds.width + TextMeasure.slack + 0.25)
            boxes.first?.frame = CGRect(origin: .zero, size: bounds)
            size = bounds
        case .lines:
            size.width = bounds.width
            boxes.first?.frame = CGRect(origin: .zero, size: size)
        default:
            break
        }
    }

    func box(at point: CGPoint) -> DocumentBox? {
        func away(_ box: DocumentBox) -> CGFloat {
            let dx: CGFloat = max(box.frame.minX - point.x, 0, point.x - box.frame.maxX)
            let dy: CGFloat = max(box.frame.minY - point.y, 0, point.y - box.frame.maxY)
            return dx + dy * 1000
        }
        return boxes.min { (one: DocumentBox, other: DocumentBox) -> Bool in away(one) < away(other) }
    }

    func hit(_ point: CGPoint, part: Int) -> DocumentHit {
        guard let box = box(at: point) else { return DocumentHit(part: part, caret: 0, under: 0) }
        let found: (caret: Int, under: Int) = box.hit(point)
        let caret: Int
        if point.y < 0 {
            caret = 0
        } else if point.y > size.height {
            caret = length
        } else {
            caret = box.start + found.caret
        }
        return DocumentHit(part: part, caret: caret, under: box.start + found.under)
    }

    func link(_ point: CGPoint) -> URL? {
        box(at: point)?.link(point)
    }

    func rects(_ range: NSRange, past: Bool, in rect: CGRect? = nil) -> [CGRect] {
        boxes.flatMap { (box: DocumentBox) -> [CGRect] in
            let own: NSRange = NSIntersectionRange(range, NSRange(location: box.start, length: box.length))
            guard own.length > 0 else { return [] }
            let last: Bool = past && NSMaxRange(own) == length
            return box.rects(NSRange(location: own.location - box.start, length: own.length), past: last, right: box.frame.maxX, in: rect)
        }
    }

    func paint(_ rect: CGRect, selected: NSRange?, past: Bool) {
        if case .lines(_, let first, let count, let look) = content {
            paintNumbers(rect, first: first, count: count, look: look)
        }
        for box in boxes where box.frame.intersects(rect) {
            box.paint(rect) {
                guard let selected else { return }
                let own: NSRange = NSIntersectionRange(selected, NSRange(location: box.start, length: box.length))
                PaletteUI.selection.setFill()
                for part in box.rects(NSRange(location: own.location - box.start, length: own.length), past: past && NSMaxRange(own) == length, right: box.frame.maxX, in: rect) {
                    UIRectFillUsingBlendMode(part, .normal)
                }
            }
        }
        if case .table = content {
            PaletteUI.separator.setStroke()
            for box in boxes where box.frame.insetBy(dx: -1, dy: -1).intersects(rect) {
                let line: UIBezierPath = UIBezierPath(rect: box.frame.insetBy(dx: 0.25, dy: 0.25))
                line.lineWidth = 0.5
                line.stroke()
            }
            let edge: UIBezierPath = UIBezierPath(rect: CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 0.5))
            edge.lineWidth = 1
            edge.stroke()
        }
    }

    private func paintNumbers(_ rect: CGRect, first: Int, count: Int, look: DocumentLines) {
        let from: Int = max(0, Int(rect.minY / look.rowHeight))
        let to: Int = min(count - 1, Int(rect.maxY / look.rowHeight))
        guard from <= to else { return }
        for row in from...to {
            let number: Int = first + row + 1
            let marked: Bool = number == look.marked
            let y: CGFloat = CGFloat(row) * look.rowHeight
            if marked {
                PaletteUI.accentSoft.setFill()
                UIRectFill(CGRect(x: rect.minX, y: y, width: rect.width, height: look.rowHeight))
            }
            guard rect.minX < look.textX else { continue }
            let text: NSString = String(number) as NSString
            let width: CGFloat = CGFloat(text.length) * look.charWidth
            text.draw(at: CGPoint(x: Spacing.gutter + look.gutter - width, y: y), withAttributes: look.attributes(marked ? PaletteUI.accentText : PaletteUI.text3))
        }
    }
}

final class DocumentTile: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext(), let part = superview as? DocumentPartView else { return }
        context.translateBy(x: -frame.minX, y: -frame.minY)
        part.paint(rect.offsetBy(dx: frame.minX, dy: frame.minY))
    }
}

final class DocumentPartView: UIView {
    struct Spot: Hashable {
        let column: Int
        let row: Int
    }

    static let whole: CGFloat = 1400
    static let step: CGSize = CGSize(width: 600, height: 700)

    let index: Int
    let layout: DocumentLayout
    private weak var controller: DocumentController?
    private var tiles: [Spot: DocumentTile] = [:]
    private var laid: CGSize = .zero
    private var watches: [NSKeyValueObservation] = []
    private(set) var selected: NSRange?
    private var past: Bool = false

    init(index: Int, content: DocumentContent, controller: DocumentController) {
        self.index = index
        self.layout = DocumentLayout(content)
        self.controller = controller
        super.init(frame: .zero)
        backgroundColor = .clear
        isOpaque = false
        clipsToBounds = true
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (part: DocumentPartView, _: UITraitCollection) in
            part.redraw()
        }
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func fitting(_ width: CGFloat?, key: String) -> CGSize {
        switch layout.content {
        case .flow(let text):
            let measured: CGSize = TextMeasure.shared.size(text, key: key, width: width, meta: nil)
            return CGSize(width: width ?? measured.width, height: measured.height)
        case .lines(_, _, _, let look):
            return CGSize(width: width ?? look.width(columns: 0), height: layout.size.height)
        default:
            return layout.size
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        watches = []
        guard window != nil else {
            controller?.left(self)
            return
        }
        var next: UIView? = superview
        while let current = next {
            if let scroll = current as? UIScrollView {
                watches.append(scroll.observe(\.contentOffset) { [weak self] (_: UIScrollView, _: NSKeyValueObservedChange<CGPoint>) in
                    MainActor.assumeIsolated {
                        self?.scrolled()
                    }
                })
            }
            next = current.superview
        }
        controller?.entered(self)
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        if laid != bounds.size {
            laid = bounds.size
            layout.place(in: bounds.size)
            redraw()
        }
        tile()
    }

    private var isWhole: Bool {
        bounds.width <= DocumentPartView.whole && bounds.height <= DocumentPartView.whole
    }

    private func scrolled() {
        guard !isWhole, bounds.width > 0, bounds.height > 0 else { return }
        tile()
    }

    private func redraw() {
        for tile in tiles.values {
            tile.setNeedsDisplay()
        }
    }

    private func seen() -> CGRect {
        var rect: CGRect = bounds
        var next: UIView? = superview
        while let current = next, !rect.isNull {
            if current is UIScrollView || current is UIWindow {
                rect = rect.intersection(convert(current.bounds, from: current))
            }
            next = current.superview
        }
        guard !rect.isNull else { return .null }
        return rect.insetBy(dx: -DocumentPartView.step.width / 2, dy: -DocumentPartView.step.height / 2).intersection(bounds)
    }

    private func tile() {
        let step: CGSize = isWhole ? bounds.size : DocumentPartView.step
        let rect: CGRect = isWhole ? bounds : seen()
        var wanted: Set<Spot> = []
        if !rect.isNull, rect.width > 0, rect.height > 0 {
            for column in Int(rect.minX / step.width)...max(Int(rect.minX / step.width), Int(ceil(rect.maxX / step.width)) - 1) {
                for row in Int(rect.minY / step.height)...max(Int(rect.minY / step.height), Int(ceil(rect.maxY / step.height)) - 1) {
                    wanted.insert(Spot(column: column, row: row))
                }
            }
        }
        for (spot, tile) in tiles where !wanted.contains(spot) {
            tile.removeFromSuperview()
            tiles[spot] = nil
        }
        for spot in wanted {
            let frame: CGRect = CGRect(x: CGFloat(spot.column) * step.width, y: CGFloat(spot.row) * step.height, width: step.width, height: step.height).intersection(bounds)
            if let tile = tiles[spot] {
                if tile.frame != frame {
                    tile.frame = frame
                }
            } else {
                let tile: DocumentTile = DocumentTile(frame: frame)
                addSubview(tile)
                tiles[spot] = tile
            }
        }
    }

    func paint(_ rect: CGRect) {
        #if targetEnvironment(macCatalyst)
        if let selected { MouseTrace.note("paint part \(index) \(rect) selected \(selected)") }
        #endif
        layout.paint(rect, selected: selected, past: past)
    }

    func select(_ span: DocumentSpan?) {
        let range: NSRange? = span.flatMap { (span: DocumentSpan) -> NSRange? in span.isEmpty ? nil : span.range(in: index, length: layout.length) }
        let runs: Bool = range != nil && span?.runsPast(index) == true
        guard range != selected || runs != past else { return }
        selected = range
        past = runs
        redraw()
    }

    func selectedRect() -> CGRect {
        guard let selected else { return .null }
        return layout.rects(selected, past: past).reduce(CGRect.null) { (all: CGRect, rect: CGRect) -> CGRect in all.union(rect) }
    }

    override var accessibilityLabel: String? {
        get { controller?.text(index).text }
        set {}
    }

    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get {
            layout.boxes.flatMap { (box: DocumentBox) -> [(name: String, url: URL)] in box.links }.map { (link: (name: String, url: URL)) -> UIAccessibilityCustomAction in
                UIAccessibilityCustomAction(name: "Open " + link.name) { [weak self] (_: UIAccessibilityCustomAction) -> Bool in
                    self?.controller?.open(link.url)
                    return true
                }
            }
        }
        set {}
    }
}

final class DocumentAnchor: UIView {
    private let controller: DocumentController

    init(controller: DocumentController) {
        self.controller = controller
        super.init(frame: .zero)
        backgroundColor = .clear
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            controller.detach(self)
        } else {
            controller.attach(self)
        }
    }

    override var canBecomeFirstResponder: Bool {
        true
    }

    override func resignFirstResponder() -> Bool {
        let left: Bool = super.resignFirstResponder()
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("anchor resigned \(left) \(MouseTrace.stack())")
        #endif
        if left {
            controller.clear()
        }
        return left
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(copy(_:)) { return controller.hasSelection }
        if action == #selector(selectAll(_:)) { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func copy(_ sender: Any?) {
        controller.copySelection()
    }

    override func selectAll(_ sender: Any?) {
        controller.selectEverything()
    }
}

@MainActor
final class DocumentController: NSObject, MouseSelecting {
    var open: (URL) -> Void = { (_: URL) in }
    private var source: DocumentSource?
    private var contents: [Int: DocumentContent] = [:]
    private let parts: NSHashTable<DocumentPartView> = NSHashTable<DocumentPartView>.weakObjects()
    private var selection: DocumentSelection?
    private var pressed: DocumentHit?
    private weak var anchor: DocumentAnchor?
    private weak var scroll: UIScrollView?
    private var recognizers: [UIGestureRecognizer] = []
    private var interactions: [(view: UIView, interaction: UIInteraction)] = []
    private let edge: EdgeScroller = EdgeScroller()
    private var editMenu: UIEditMenuInteraction?

    func use(_ next: DocumentSource) {
        guard next.id != source?.id else { return }
        source = next
        contents = [:]
        selection = nil
        pressed = nil
    }

    func content(_ index: Int) -> DocumentContent {
        if let hit = contents[index] { return hit }
        guard let source, index < source.count else { return .empty }
        let made: DocumentContent = source.content(index)
        if contents.count >= 200 { contents.removeAll(keepingCapacity: true) }
        contents[index] = made
        return made
    }

    func text(_ index: Int) -> DocumentText {
        guard let source, index < source.count else { return DocumentText(text: "") }
        return source.text(index)
    }

    var hasSelection: Bool {
        selection.map { (selection: DocumentSelection) -> Bool in !selection.span.isEmpty } ?? false
    }

    func entered(_ part: DocumentPartView) {
        parts.add(part)
        part.select(selection?.span)
    }

    func left(_ part: DocumentPartView) {
        parts.remove(part)
    }

    func clear() {
        guard selection != nil else { return }
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("clear \(MouseTrace.stack())")
        #endif
        selection = nil
        show()
    }

    func copySelection() {
        guard let copied = selection?.copied(read: text), !copied.isEmpty else { return }
        UIPasteboard.general.string = copied
    }

    func selectEverything() {
        guard let source else { return }
        selection = DocumentSelection(all: source.count, read: text)
        show()
    }

    private func show() {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("show \(selection.map { (selection: DocumentSelection) -> String in "\(selection.span)" } ?? "nothing") in \(parts.allObjects.count) parts")
        #endif
        for part in parts.allObjects {
            part.select(selection?.span)
        }
    }

    private func nearest(_ window: CGPoint) -> (part: DocumentPartView, point: CGPoint)? {
        var point: CGPoint = window
        if let scroll {
            let seen: CGRect = scroll.convert(scroll.bounds, to: nil).insetBy(dx: 1, dy: 1)
            point = CGPoint(x: min(max(point.x, seen.minX), seen.maxX), y: min(max(point.y, seen.minY), seen.maxY))
        }
        var best: (part: DocumentPartView, away: CGFloat)?
        for part in parts.allObjects where part.window != nil && part.bounds.height > 0 && part.bounds.width > 0 {
            let rect: CGRect = part.convert(part.bounds, to: nil)
            let away: CGFloat = max(rect.minY - point.y, 0, point.y - rect.maxY)
            if best == nil || away < (best?.away ?? 0) {
                best = (part, away)
            }
        }
        return best.map { (best: (part: DocumentPartView, away: CGFloat)) -> (part: DocumentPartView, point: CGPoint) in
            (part: best.part, point: best.part.convert(point, from: nil))
        }
    }

    private func hit(_ window: CGPoint) -> DocumentHit? {
        nearest(window).map { (found: (part: DocumentPartView, point: CGPoint)) -> DocumentHit in
            found.part.layout.hit(found.point, part: found.part.index)
        }
    }

    private func link(_ window: CGPoint) -> URL? {
        nearest(window).flatMap { (found: (part: DocumentPartView, point: CGPoint)) -> URL? in
            found.part.bounds.contains(found.point) ? found.part.layout.link(found.point) : nil
        }
    }

    private func holds(_ window: CGPoint) -> Bool {
        guard hasSelection, let found = nearest(window), let range = found.part.selected else { return false }
        return found.part.layout.rects(range, past: false).contains { (rect: CGRect) -> Bool in rect.contains(found.point) }
    }

    var selectionScroll: UIScrollView? {
        scroll
    }

    func selectionPressed(_ point: CGPoint, clicks: Int, extend: Bool) {
        let became: Bool = anchor?.becomeFirstResponder() ?? false
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("pressed \(point) clicks \(clicks) anchor \(anchor != nil) first responder \(became) \(anchor?.isFirstResponder ?? false) scroll \(scroll != nil) parts \(parts.allObjects.count) hit \(String(describing: hit(point)))")
        #else
        _ = became
        #endif
        guard let hit = hit(point) else {
            clear()
            return
        }
        if extend, selection == nil, let pressed {
            selection = DocumentSelection(at: pressed, unit: .character, read: text)
        }
        pressed = hit
        if extend, selection != nil {
            selection?.move(to: hit, read: text)
            show()
        } else if clicks > 1 {
            selection = DocumentSelection(at: hit, unit: DocumentUnit.of(clicks: clicks), read: text)
            show()
        } else {
            clear()
        }
    }

    func selectionDragged(_ point: CGPoint) {
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("dragged \(point) hit \(String(describing: hit(point))) pressed \(String(describing: pressed))")
        #endif
        guard let hit = hit(point) else { return }
        if selection == nil, let pressed {
            selection = DocumentSelection(at: pressed, unit: .character, read: text)
        }
        selection?.move(to: hit, read: text)
        show()
    }

    func selectionClicked(_ point: CGPoint) {
        if let url = link(point) {
            open(url)
        }
    }

    func center(part index: Int, y: CGFloat) {
        guard let scroll, !scroll.isTracking, !scroll.isDecelerating, let part = parts.allObjects.first(where: { (part: DocumentPartView) -> Bool in part.index == index && part.window != nil && part.bounds.height > 0 }) else { return }
        let inset: UIEdgeInsets = scroll.adjustedContentInset
        let seen: CGFloat = scroll.bounds.height - inset.top - inset.bottom
        let top: CGFloat = part.convert(CGPoint(x: 0, y: y), to: scroll).y - inset.top - seen / 2
        let most: CGFloat = max(-inset.top, scroll.contentSize.height - scroll.bounds.height + inset.bottom)
        let next: CGPoint = CGPoint(x: scroll.contentOffset.x, y: min(most, max(-inset.top, top)))
        if abs(next.y - scroll.contentOffset.y) > 1 {
            scroll.setContentOffset(next, animated: false)
        }
    }

    func attach(_ next: DocumentAnchor) {
        var above: UIView? = next.superview
        while let current = above, !(current is UIScrollView) {
            above = current.superview
        }
        guard let found = above as? UIScrollView else { return }
        if anchor === next, scroll === found { return }
        release()
        anchor = next
        scroll = found
        #if targetEnvironment(macCatalyst)
        MouseTrace.watch(found.window)
        MouseTrace.note("attached to \(MouseTrace.chain(found))")
        add(MouseSelectRecognizer(selecting: self), to: found)
        add(UIContextMenuInteraction(delegate: self), to: found)
        add(UIPointerInteraction(delegate: self), to: found)
        #else
        let tap: UITapGestureRecognizer = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        add(tap, to: found)
        let press: UILongPressGestureRecognizer = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        press.minimumPressDuration = 0.4
        add(press, to: found)
        let menu: UIEditMenuInteraction = UIEditMenuInteraction(delegate: self)
        add(menu, to: next)
        editMenu = menu
        #endif
    }

    func detach(_ old: DocumentAnchor) {
        guard anchor === old else { return }
        #if targetEnvironment(macCatalyst)
        MouseTrace.note("detached")
        #endif
        release()
        clear()
    }

    private func add(_ recognizer: UIGestureRecognizer, to view: UIView) {
        view.addGestureRecognizer(recognizer)
        recognizers.append(recognizer)
    }

    private func add(_ interaction: UIInteraction, to view: UIView) {
        view.addInteraction(interaction)
        interactions.append((view: view, interaction: interaction))
    }

    private func release() {
        edge.stop()
        for recognizer in recognizers {
            recognizer.view?.removeGestureRecognizer(recognizer)
        }
        for item in interactions {
            item.view.removeInteraction(item.interaction)
        }
        recognizers = []
        interactions = []
        editMenu = nil
        anchor = nil
        scroll = nil
    }

    #if !targetEnvironment(macCatalyst)
    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        let point: CGPoint = tap.location(in: nil)
        if hasSelection {
            clear()
        } else if let url = link(point) {
            open(url)
        }
    }

    @objc private func held(_ press: UILongPressGestureRecognizer) {
        let point: CGPoint = press.location(in: nil)
        switch press.state {
        case .began:
            editMenu?.dismissMenu()
            selectionPressed(point, clicks: 2, extend: false)
            UISelectionFeedbackGenerator().selectionChanged()
        case .changed:
            selectionDragged(point)
            edge.follow(point, in: scroll, margin: 40) { [weak self] (point: CGPoint) in
                self?.selectionDragged(point)
            }
        case .ended:
            edge.stop()
            showEditMenu()
        default:
            edge.stop()
        }
    }

    private func selectedFrame() -> CGRect {
        guard let scroll else { return .null }
        let all: CGRect = parts.allObjects.reduce(CGRect.null) { (all: CGRect, part: DocumentPartView) -> CGRect in
            let rect: CGRect = part.selectedRect()
            return rect.isNull || part.window == nil ? all : all.union(part.convert(rect, to: nil))
        }
        return all.intersection(scroll.convert(scroll.bounds.inset(by: scroll.adjustedContentInset), to: nil))
    }

    private func showEditMenu() {
        guard hasSelection, let anchor, let editMenu else { return }
        let rect: CGRect = selectedFrame()
        guard !rect.isNull else { return }
        editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: anchor.convert(CGPoint(x: rect.midX, y: rect.minY), from: nil)))
    }
    #endif
}

#if targetEnvironment(macCatalyst)
extension DocumentController: UIContextMenuInteractionDelegate, UIPointerInteractionDelegate {
    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard let view = interaction.view else { return nil }
        let point: CGPoint = view.convert(location, to: nil)
        if !holds(point) {
            selectionPressed(point, clicks: 2, extend: false)
        }
        guard hasSelection else { return nil }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] (_: [UIMenuElement]) -> UIMenu? in
            UIMenu(children: [
                UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { (_: UIAction) in
                    self?.copySelection()
                },
            ])
        }
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, regionFor request: UIPointerRegionRequest, defaultRegion: UIPointerRegion) -> UIPointerRegion? {
        guard let view = interaction.view else { return nil }
        let linked: Bool = link(view.convert(request.location, to: nil)) != nil
        return UIPointerRegion(rect: defaultRegion.rect, identifier: linked ? "link" : "text")
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        region.identifier == AnyHashable("link") ? nil : UIPointerStyle(shape: .verticalBeam(length: 18))
    }
}
#else
extension DocumentController: UIEditMenuInteractionDelegate {
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        UIMenu(children: [
            UIAction(title: "Copy") { [weak self] (_: UIAction) in
                self?.copySelection()
                self?.clear()
            },
            UIAction(title: "Select All") { [weak self] (_: UIAction) in
                self?.selectEverything()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    self?.showEditMenu()
                }
            },
        ])
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration) -> CGRect {
        let rect: CGRect = selectedFrame()
        guard let view = interaction.view, !rect.isNull else { return CGRect(origin: configuration.sourcePoint, size: .zero) }
        return view.convert(rect, from: nil)
    }
}
#endif

struct DocumentPart: UIViewRepresentable {
    let controller: DocumentController
    let source: DocumentSource
    let index: Int

    func makeUIView(context: Context) -> DocumentPartView {
        controller.use(source)
        return DocumentPartView(index: index, content: controller.content(index), controller: controller)
    }

    func updateUIView(_ view: DocumentPartView, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: DocumentPartView, context: Context) -> CGSize? {
        let width: CGFloat? = proposal.width.flatMap { (width: CGFloat) -> CGFloat? in width.isFinite ? width : nil }
        return uiView.fitting(width, key: source.id + "#\(index)")
    }
}

struct DocumentAnchorView: UIViewRepresentable {
    let controller: DocumentController
    let source: DocumentSource
    @Environment(\.openURL) private var openURL

    func makeUIView(context: Context) -> DocumentAnchor {
        DocumentAnchor(controller: controller)
    }

    func updateUIView(_ view: DocumentAnchor, context: Context) {
        controller.use(source)
        let action: OpenURLAction = openURL
        controller.open = { (url: URL) in
            action(url)
        }
    }
}

extension View {
    func documentSelection(_ controller: DocumentController, _ source: DocumentSource) -> some View {
        background(DocumentAnchorView(controller: controller, source: source))
            .id(source.id)
    }
}
