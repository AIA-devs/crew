import SwiftUI

enum MacWidth {
    static let card: CGFloat = 640
    static let column: CGFloat = 780
}

extension View {
    @ViewBuilder
    func macReadableWidth(_ width: CGFloat, alignment: Alignment = .center) -> some View {
        #if targetEnvironment(macCatalyst)
        self
            .frame(maxWidth: width, alignment: alignment)
            .frame(maxWidth: .infinity, alignment: alignment)
        #else
        self
        #endif
    }
}
