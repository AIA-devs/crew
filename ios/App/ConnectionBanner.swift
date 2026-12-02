import SwiftUI
import UIKit
import CrewKit

struct ConnectionBanner: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            if model.serverURL != nil && model.state.connection != .open {
                bar(text: model.state.connection == .offline ? "No connection — is Tailscale on?" : "Connecting…", tint: Color(uiColor: .secondaryLabel), spinner: model.state.connection == .connecting)
            }
            if let banner = model.state.banner {
                bar(text: banner.text, tint: banner.level == .error ? Color.red : Color.accentColor, spinner: false)
            }
        }
        .animation(.default, value: model.state.connection)
    }

    private func bar(text: String, tint: Color, spinner: Bool) -> some View {
        HStack(spacing: 8) {
            if spinner {
                ProgressView()
                    .controlSize(.small)
            }
            Text(text)
                .font(.footnote.weight(.medium))
                .foregroundStyle(tint)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .padding(.horizontal, 16)
        .background(.bar)
    }
}
