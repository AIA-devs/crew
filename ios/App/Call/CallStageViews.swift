import CrewKit
import SwiftUI

struct CallStageTop: View {
    let layout: RoomLayout
    let since: Date?
    let online: Bool
    @Environment(CrewModel.self) private var model

    var body: some View {
        HStack(spacing: 10) {
            CallGlassIconButton(systemImage: "chevron.down", label: "Minimise call") {
                model.calls.minimize()
            }
            HStack(spacing: 8) {
                Circle()
                    .fill(online ? RoomStyle.live : Palette.wait)
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                if let label = layout.label {
                    Text(label.uppercased())
                        .font(.system(size: 12, weight: .semibold))
                        .tracking(0.7)
                        .foregroundStyle(RoomStyle.ink)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                CallTimer(since: since)
                    .font(.subheadline)
                    .monospacedDigit()
                    .foregroundStyle(RoomStyle.ink2)
                    .lineLimit(1)
                    .fixedSize()
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 8)
            #if targetEnvironment(macCatalyst)
            MacCallPageButton()
            #endif
            Text(layout.countText)
                .font(.system(size: 12))
                .monospacedDigit()
                .foregroundStyle(Color.white.opacity(0.72))
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 10)
                .padding(.vertical, 3)
                .background(Color.white.opacity(0.06), in: Capsule())
                .overlay(Capsule().strokeBorder(RoomStyle.line, lineWidth: 1))
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .accessibilityElement(children: .contain)
    }
}

struct CallLargeInfo: View {
    let large: RoomLarge

    var body: some View {
        VStack(spacing: 0) {
            Text(large.name)
                .textRole(.largeTitle)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .truncationMode(.tail)
                .padding(.top, 6)
            if !large.under.isEmpty {
                Text(large.under)
                    .font(.footnote)
                    .foregroundStyle(RoomStyle.ink2)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .padding(.top, 3)
            }
            if let task = large.task {
                HStack(spacing: 7) {
                    Image(systemName: "checklist")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(RoomStyle.accent)
                    Text(task)
                        .font(.footnote)
                        .foregroundStyle(RoomStyle.ink)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.leading, 9)
                .padding(.trailing, 11)
                .padding(.vertical, 4)
                .frame(maxWidth: 440)
                .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(RoomStyle.line, lineWidth: 1))
                .padding(.top, 9)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
