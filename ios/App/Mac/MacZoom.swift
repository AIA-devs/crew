#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit
import CrewKit

struct MacZoomed: ViewModifier {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    func body(content: Content) -> some View {
        Color.clear
            .overlay {
                content
                    .modifier(MacZoomFrame(zoom: CGFloat(InterfaceZoom.level(stored))))
            }
            .background {
                MacZoomKeys()
            }
    }
}

struct MacZoomFrame: ViewModifier {
    let zoom: CGFloat

    func body(content: Content) -> some View {
        GeometryReader { (proxy: GeometryProxy) in
            let insets: EdgeInsets = proxy.safeAreaInsets
            content
                .safeAreaPadding(EdgeInsets(top: insets.top / zoom, leading: insets.leading / zoom, bottom: insets.bottom / zoom, trailing: insets.trailing / zoom))
                .ignoresSafeArea()
                .frame(width: proxy.size.width / zoom, height: proxy.size.height / zoom)
                .scaleEffect(zoom, anchor: .topLeading)
        }
        .ignoresSafeArea()
    }
}

struct MacZoomKeys: View {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    var body: some View {
        Button("Zoom In") {
            stored = InterfaceZoom.step(stored, by: 1)
        }
        .keyboardShortcut("=", modifiers: .command)
        .opacity(0)
        .frame(width: 0, height: 0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

struct MacZoomItems: View {
    @AppStorage(InterfaceZoom.key) private var stored: Double = InterfaceZoom.standard

    var body: some View {
        Button("Zoom In") {
            stored = InterfaceZoom.step(stored, by: 1)
        }
        .keyboardShortcut("+", modifiers: .command)
        .disabled(!InterfaceZoom.canStep(stored, by: 1))
        Button("Zoom Out") {
            stored = InterfaceZoom.step(stored, by: -1)
        }
        .keyboardShortcut("-", modifiers: .command)
        .disabled(!InterfaceZoom.canStep(stored, by: -1))
        Button("Actual Size") {
            stored = InterfaceZoom.standard
        }
        .keyboardShortcut("0", modifiers: [.command, .shift])
        .disabled(InterfaceZoom.level(stored) == InterfaceZoom.standard)
    }
}
#endif
