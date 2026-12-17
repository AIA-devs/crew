import CrewKit
import SwiftUI

struct CallTransferWatch<Content: View>: View {
    let transfer: CallTransfer?
    @ViewBuilder let content: (CallTransfer?) -> Content
    @State private var shown: CallTransfer?

    var body: some View {
        content(shown)
            .task(id: transfer) {
                guard let transfer else {
                    shown = nil
                    return
                }
                let left: TimeInterval = transfer.remaining(now: Date())
                guard left > 0 else {
                    shown = nil
                    return
                }
                shown = transfer
                try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
                guard !Task.isCancelled else { return }
                shown = nil
            }
    }
}

struct CallTransferLine: View {
    let transfer: CallTransfer

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "phone.arrow.right.fill")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.accent)
                .accessibilityHidden(true)
            Text(transfer.line)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .padding(.leading, 14)
        .padding(.trailing, 16)
        .frame(minHeight: 36)
        .glassCapsule()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(transfer.spoken)
        .accessibilityAddTraits(.isStaticText)
    }
}

struct CallTransferBanner: View {
    let transfer: CallTransfer?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        CallTransferWatch(transfer: transfer) { (shown: CallTransfer?) in
            ZStack {
                if let shown {
                    CallTransferLine(transfer: shown)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .offset(y: -8)).combined(with: .scale(scale: 0.96)))
                }
            }
            .frame(maxWidth: .infinity)
            .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.42, dampingFraction: 0.86), value: shown)
        }
    }
}

struct CallServerCaption: View {
    let server: String

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "server.rack")
                .font(.caption2.weight(.semibold))
                .accessibilityHidden(true)
            Text(server)
                .font(.footnote.weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(Palette.text2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("On \(server)")
    }
}
