#if targetEnvironment(macCatalyst)
import UIKit
import PDFKit

final class MacPDFView: PDFView {
    static let plain: Bool = UserDefaults.standard.bool(forKey: "crewPlainPDF")
    private var seen: String = ""

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit: UIView? = super.hitTest(point, with: event)
        var names: [String] = []
        var next: UIView? = hit
        while let view = next, view !== superview {
            for recognizer in view.gestureRecognizers ?? [] {
                let name: String = String(describing: type(of: recognizer))
                if name.contains("Text") { names.append("\(type(of: view)).\(name) \(recognizer.isEnabled)") }
                if !MacPDFView.plain, name.contains("RangeAdjustment") {
                    recognizer.isEnabled = false
                }
            }
            next = view.superview
        }
        let line: String = names.joined(separator: ", ")
        if line != seen {
            seen = line
            FileHandle.standardError.write(Data("pdf gestures: \(line)\n".utf8))
        }
        return hit
    }
}
#endif
