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

enum CallJoinedStyle {
    case stage
    case bar

    func color(_ part: JoinedPart) -> Color {
        switch (self, part.kind) {
        case (.stage, .name): return part.leaving ? RoomStyle.ink2 : RoomStyle.live
        case (.stage, .server): return RoomStyle.ink2
        case (.stage, .word): return RoomStyle.ink3
        case (.bar, .name): return part.leaving ? Palette.text2 : Palette.text
        case (.bar, _): return Palette.text2
        }
    }

    func weight(_ part: JoinedPart) -> Font.Weight {
        guard part.kind == .name else { return .regular }
        return part.leaving ? .medium : .semibold
    }
}

struct CallJoinedText: View {
    let transfer: CallTransfer
    var style: CallJoinedStyle = .stage
    var font: Font = .footnote

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(transfer.parts.enumerated()), id: \.offset) { (_, part: JoinedPart) in
                Text(part.text)
                    .font(font.weight(style.weight(part)))
                    .foregroundStyle(style.color(part))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: part.kind != .name, vertical: false)
                    .layoutPriority(part.kind == .name ? 0 : 1)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(transfer.spoken)
    }
}

struct CallJoinedLine: View {
    let transfer: CallTransfer?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        CallTransferWatch(transfer: transfer) { (shown: CallTransfer?) in
            ZStack {
                if let shown {
                    CallJoinedText(transfer: shown)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.opacity.combined(with: .offset(y: 4)))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 18)
            .animation(.easeOut(duration: 0.24), value: shown)
        }
    }
}
