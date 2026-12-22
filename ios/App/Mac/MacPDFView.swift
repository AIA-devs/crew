#if targetEnvironment(macCatalyst)
import UIKit
import PDFKit
import CrewKit

final class MacPDFView: PDFView, MouseSelecting, UIContextMenuInteractionDelegate {
    private var start: (page: PDFPage, point: CGPoint)?
    private var picked: PDFSelection?
    private var column: (document: PDFDocument, area: CGSize, pages: PageColumn)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        addGestureRecognizer(MouseSelectRecognizer(selecting: self))
        addInteraction(UIContextMenuInteraction(delegate: self))
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override var canBecomeFirstResponder: Bool {
        true
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(copy(_:)) { return selectedText != nil }
        if action == #selector(selectAll(_:)) { return document != nil }
        return super.canPerformAction(action, withSender: sender)
    }

    override func copy(_ sender: Any?) {
        guard let text = selectedText else { return }
        UIPasteboard.general.string = text
    }

    override func selectAll(_ sender: Any?) {
        setCurrentSelection(document?.selectionForEntireDocument, animate: false)
    }

    private var selectedText: String? {
        guard let text = currentSelection?.string, !text.isEmpty else { return nil }
        return text
    }

    private func spot(_ window: CGPoint) -> (page: PDFPage, point: CGPoint)? {
        guard let document, let area = documentView, let spot = pages(document, area.bounds.size).spot(at: area.convert(window, from: nil)), let page = document.page(at: spot.page) else {
            MouseTrace.note("pdf no page under \(window)")
            return nil
        }
        MouseTrace.note("pdf page \(spot.page) point \(spot.point) area \(area.bounds.size) word \(page.selectionForWord(at: spot.point)?.string ?? "none")")
        return (page: page, point: spot.point)
    }

    private func pages(_ document: PDFDocument, _ area: CGSize) -> PageColumn {
        if let column, column.document === document, column.area == area { return column.pages }
        let margins: UIEdgeInsets = displaysPageBreaks ? pageBreakMargins : .zero
        let pages: PageColumn = PageColumn(pages: (0..<document.pageCount).map { (index: Int) -> PageColumn.Page in
            guard let page = document.page(at: index) else { return PageColumn.Page(box: .zero) }
            return PageColumn.Page(box: page.bounds(for: displayBox), rotation: page.rotation)
        }, above: margins.top, below: margins.bottom, area: area)
        column = (document: document, area: area, pages: pages)
        return pages
    }

    private func text(from one: (page: PDFPage, point: CGPoint), to other: (page: PDFPage, point: CGPoint)) -> PDFSelection? {
        guard let document else { return nil }
        let backwards: Bool = document.index(for: other.page) < document.index(for: one.page)
        let first: (page: PDFPage, point: CGPoint) = backwards ? other : one
        let last: (page: PDFPage, point: CGPoint) = backwards ? one : other
        return document.selection(from: first.page, at: first.point, to: last.page, at: last.point)
    }

    private static func word(_ spot: (page: PDFPage, point: CGPoint), clicks: Int) -> PDFSelection? {
        clicks == 2 ? spot.page.selectionForWord(at: spot.point) : spot.page.selectionForLine(at: spot.point)
    }

    var selectionScroll: UIScrollView? {
        var views: [UIView] = subviews
        while !views.isEmpty {
            let view: UIView = views.removeFirst()
            if let scroll = view as? UIScrollView { return scroll }
            views.append(contentsOf: view.subviews)
        }
        return nil
    }

    func selectionPressed(_ point: CGPoint, clicks: Int, extend: Bool) {
        _ = becomeFirstResponder()
        guard let spot = spot(point) else { return }
        if extend, start != nil {
            selectionDragged(point)
            return
        }
        start = spot
        picked = clicks > 1 ? MacPDFView.word(spot, clicks: clicks) : nil
        setCurrentSelection(picked, animate: false)
    }

    func selectionDragged(_ point: CGPoint) {
        guard let start, let spot = spot(point) else { return }
        let dragged: PDFSelection? = text(from: start, to: spot)
        if let picked {
            dragged?.add(picked)
        }
        setCurrentSelection(dragged ?? picked, animate: false)
    }

    func selectionClicked(_ point: CGPoint) {}

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        let point: CGPoint = convert(location, to: nil)
        if selectedText == nil {
            selectionPressed(point, clicks: 2, extend: false)
        }
        guard selectedText != nil else { return nil }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] (_: [UIMenuElement]) -> UIMenu? in
            UIMenu(children: [
                UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { (_: UIAction) in
                    self?.copy(nil)
                },
            ])
        }
    }
}
#endif
