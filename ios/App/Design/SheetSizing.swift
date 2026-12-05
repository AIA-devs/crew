import SwiftUI
import CrewKit

#if targetEnvironment(macCatalyst)
@MainActor
@Observable
final class MacWindowMetrics {
    static let shared: MacWindowMetrics = MacWindowMetrics()

    var size: CGSize = .zero
}

struct MacWindowMeasure: ViewModifier {
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGSize.self) { (proxy: GeometryProxy) in
                let insets: EdgeInsets = proxy.safeAreaInsets
                return CGSize(width: proxy.size.width + insets.leading + insets.trailing, height: proxy.size.height + insets.top + insets.bottom)
            } action: { (value: CGSize) in
                if MacWindowMetrics.shared.size != value {
                    MacWindowMetrics.shared.size = value
                }
            }
    }
}

struct MacSheetSizing: ViewModifier {
    let kind: SheetKind
    @AppStorage(InterfaceZoom.key) private var zoom: Double = InterfaceZoom.standard

    func body(content: Content) -> some View {
        let window: CGSize = MacWindowMetrics.shared.size
        let zoomed: ModifiedContent<Content, MacZoomFrame> = content.modifier(MacZoomFrame(zoom: CGFloat(InterfaceZoom.level(zoom))))
        if #available(iOS 18.0, *) {
            if let size = SheetSize.fitting(kind, windowWidth: Double(window.width), windowHeight: Double(window.height)) {
                zoomed
                    .frame(minWidth: 0, idealWidth: CGFloat(size.width), maxWidth: .infinity, minHeight: 0, idealHeight: CGFloat(size.height), maxHeight: .infinity)
                    .presentationSizing(.fitted)
            } else {
                zoomed
            }
        } else {
            zoomed
        }
    }
}
#endif

extension View {
    @ViewBuilder
    func sheetSize(_ kind: SheetKind = .form) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(MacSheetSizing(kind: kind))
        #else
        self
        #endif
    }
}
