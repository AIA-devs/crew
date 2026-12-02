import SwiftUI
import UIKit
import CrewKit

struct ConnIndicator: View {
    let status: ConnectionStatus
    var hint: Bool = false
    @State private var blink: Bool = false

    private var label: String {
        switch status {
        case .open: return "Connected"
        case .connecting: return "Connecting…"
        case .offline: return hint ? "Offline — is Tailscale on?" : "Offline"
        }
    }

    private var dotColor: Color {
        switch status {
        case .open: return Palette.work
        case .connecting: return Palette.wait
        case .offline: return Palette.urgent
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(dotColor)
                .frame(width: 7, height: 7)
                .opacity(status == .connecting && blink ? 0.3 : 1)
            Text(label)
                .font(.crew(12))
                .foregroundStyle(status == .offline ? Palette.urgent : Palette.text2)
                .lineLimit(1)
        }
        .onAppear {
            withAnimation(.easeInOut(duration: 0.5).repeatForever(autoreverses: true)) {
                blink = true
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct ServerBanner: View {
    @Environment(CrewModel.self) private var model
    @State private var hidden: String? = nil

    var body: some View {
        if let banner = model.state.banner, banner.text != hidden {
            let error: Bool = banner.level == .error
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 14, weight: .medium))
                Text(banner.text)
                    .font(.crew(13))
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    hidden = banner.text
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
            }
            .foregroundStyle(error ? Palette.urgent : Palette.accentText)
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .padding(.vertical, 4)
            .background(error ? Palette.urgentSoft : Palette.accentSoft)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}

struct ConnectionBanner: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            ServerBanner()
        }
        .animation(.easeOut(duration: 0.26), value: model.state.banner)
    }
}
