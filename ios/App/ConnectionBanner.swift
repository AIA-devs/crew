import SwiftUI
import UIKit
import CrewKit

struct ConnIndicator: View {
    let status: LinkStatus
    var hint: Bool = false
    @State private var blink: Bool = false

    private var label: String {
        switch status {
        case .live: return "Connected"
        case .updating: return "Updating…"
        case .connecting: return "Connecting…"
        case .offline: return hint ? "Offline — is Tailscale on?" : "Offline"
        }
    }

    private var dotColor: Color {
        switch status {
        case .live: return Palette.work
        case .updating, .connecting: return Palette.wait
        case .offline: return Palette.urgent
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(dotColor)
                .frame(width: 7, height: 7)
                .opacity((status == .connecting || status == .updating) && blink ? 0.3 : 1)
            Text(label)
                .font(.caption)
                .foregroundStyle(status == .offline ? Palette.urgentText : Palette.text2)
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

struct ConfirmWindow: ViewModifier {
    private struct Key: Equatable {
        let deadline: Date?
        let live: Bool
    }

    let deadline: Date?
    let restart: (Date) -> Void
    let expire: (Date) -> Void
    @Environment(CrewModel.self) private var model
    @State private var held: Bool = false

    func body(content: Content) -> some View {
        let live: Bool = model.state.isLive
        content.task(id: Key(deadline: deadline, live: live)) {
            guard let deadline else { return }
            guard live else {
                held = true
                return
            }
            if held {
                held = false
                restart(Date())
                return
            }
            let wait: TimeInterval = max(0, deadline.timeIntervalSinceNow)
            do {
                try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            } catch {
                return
            }
            expire(max(Date(), deadline))
        }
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
                    .font(.footnote)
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
            .foregroundStyle(error ? Palette.urgentText : Palette.accentText)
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
