import SwiftUI
import UIKit
import CrewKit

struct ChatFind: Equatable {
    var query: String
    var current: Bool
}

private struct ChatFindKey: EnvironmentKey {
    static let defaultValue: ChatFind? = nil
}

extension EnvironmentValues {
    var chatFind: ChatFind? {
        get { self[ChatFindKey.self] }
        set { self[ChatFindKey.self] = newValue }
    }
}

extension NSAttributedString.Key {
    static let crewFound: NSAttributedString.Key = NSAttributedString.Key("CrewFound")
}

@MainActor
protocol ChatMarked: UIView {
    var markRects: [CGRect] { get }
}

@MainActor
enum ChatMarks {
    private static var held: (query: String, pattern: NSRegularExpression?) = ("", nil)

    static func ranges(_ find: ChatFind?, in text: String) -> [NSRange] {
        guard let find else { return [] }
        if held.query != find.query {
            held = (find.query, ChatMatch.pattern(find.query))
        }
        return held.pattern.map { ChatMatch.ranges($0, in: text) } ?? []
    }

    static func painted(_ text: NSAttributedString, _ marks: [NSRange], current: Bool) -> NSAttributedString {
        guard !marks.isEmpty else { return text }
        let out: NSMutableAttributedString = NSMutableAttributedString(attributedString: text)
        for mark in marks {
            out.addAttribute(.crewFound, value: current ? PaletteUI.foundNow : PaletteUI.found, range: mark)
            if current {
                out.addAttribute(.foregroundColor, value: PaletteUI.onFound, range: mark)
            }
        }
        return out
    }
}

struct FoundText: View {
    let text: AttributedString
    var trailer: Text? = nil
    var within: NSRange? = nil
    @Environment(\.chatFind) private var find: ChatFind?

    var body: some View {
        let length: Int = find == nil ? 0 : (String(text.characters) as NSString).length
        let marks: [NSRange] = find == nil ? [] : ChatMarks.ranges(find, in: String(text.characters)).filter { (mark: NSRange) -> Bool in
            within.map { $0.location <= mark.location && NSMaxRange(mark) <= NSMaxRange($0) } ?? true
        }
        MarkdownBlockView.line(RichText.painted(text, marks, current: find?.current == true), trailer: trailer)
            .background {
                if !marks.isEmpty {
                    FoundPlaces(spans: marks.map { (mark: NSRange) -> ClosedRange<Double> in
                        Double(mark.location) / Double(max(1, length))...Double(NSMaxRange(mark)) / Double(max(1, length))
                    })
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
    }
}

struct FoundPlaces: UIViewRepresentable {
    let spans: [ClosedRange<Double>]

    func makeUIView(context: Context) -> FoundPlacesView {
        let view: FoundPlacesView = FoundPlacesView()
        view.isUserInteractionEnabled = false
        view.spans = spans
        return view
    }

    func updateUIView(_ view: FoundPlacesView, context: Context) {
        view.spans = spans
    }
}

final class FoundPlacesView: UIView, ChatMarked {
    static let line: CGFloat = 22

    var spans: [ClosedRange<Double>] = []

    var markRects: [CGRect] {
        let room: CGFloat = max(0, bounds.height - FoundPlacesView.line)
        return spans.map { (span: ClosedRange<Double>) -> CGRect in
            let top: CGFloat = room * CGFloat(span.lowerBound)
            let bottom: CGFloat = min(bounds.height, room * CGFloat(span.upperBound) + FoundPlacesView.line)
            return CGRect(x: 0, y: top, width: bounds.width, height: max(1, bottom - top))
        }
    }
}
