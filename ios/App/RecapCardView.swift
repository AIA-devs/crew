import CrewKit
import SwiftUI
import UIKit

struct RecapCardView: View {
    let message: Message
    let card: RecapCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL

    private var inCall: Bool { model.calls.session != nil }

    private var watchable: Bool { card.canWatch && !inCall }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RecapPoster(url: card.posterURL(base: model.serverURL), card: card, watchable: watchable) {
                watch()
            }
            VStack(alignment: .leading, spacing: 0) {
                header
                Text(verbatim: card.heading)
                    .font(.crew(.cardTitle))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                RecapStatusLine(card: card)
                    .padding(.top, 4)
                if card.showsWatch || card.canOpenInBrowser {
                    buttons
                        .padding(.top, 12)
                }
                if inCall && card.showsWatch && card.canWatch {
                    Text("Watch it after the call")
                        .font(.crew(.caption))
                        .foregroundStyle(Palette.text3)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 14)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .cardShadow()
        .accessibilityElement(children: .contain)
    }

    private var header: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "play.rectangle.fill")
                    .font(.system(size: 9, weight: .bold))
                Text("Recap")
                    .textRole(.tag)
            }
            .foregroundStyle(Palette.accentText)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.tag, style: .continuous))
            if let from = card.fromLine ?? card.task {
                Text(verbatim: from)
                    .font(.crew(.footnote).weight(.medium))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            Text(TimeText.clock(message.createdDate))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
    }

    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                buttonRow
            }
            VStack(spacing: 8) {
                buttonRow
            }
        }
    }

    @ViewBuilder
    private var buttonRow: some View {
        if card.showsWatch {
            watchButton
        }
        if card.canOpenInBrowser {
            safariButton
        }
    }

    private var watchButton: some View {
        Button {
            watch()
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "play.fill")
                    .font(.system(size: 14, weight: .bold))
                Text(card.watchTitle)
                    .font(.crew(.headline))
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(Palette.onAccent)
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .frame(minHeight: Metrics.yesButtonHeight)
            .background(Palette.accent, in: Capsule())
        }
        .buttonStyle(PressScale())
        .disabled(!watchable)
        .opacity(watchable ? 1 : 0.5)
        .accessibilityHint(watchHint)
    }

    private var safariButton: some View {
        Button {
            if let url = card.watchURL {
                openURL(url)
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "safari")
                    .font(.system(size: 15, weight: .medium))
                Text("Open in Safari")
                    .font(.crew(.subheadline).weight(.medium))
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .frame(minHeight: Metrics.yesButtonHeight)
            .background(Palette.muted, in: Capsule())
        }
        .buttonStyle(PressScale())
    }

    private var watchHint: Text {
        if inCall { return Text("Available after the call") }
        if card.watchURL == nil { return Text("No link yet") }
        if !card.canWatch { return Text("Available as soon as the first part is ready") }
        return Text("Opens the recap full screen")
    }

    private func watch() {
        guard watchable else { return }
        CrewHaptics.light()
        model.watchRecap(card)
    }
}

struct RecapStatusLine: View {
    let card: RecapCard

    var body: some View {
        if card.ticks {
            TimelineView(.periodic(from: Date(), by: 1)) { context in
                line(card.statusLine(now: context.date))
            }
        } else {
            line(card.statusLine(now: Date()))
        }
    }

    private func line(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(tint)
            Text(verbatim: text)
                .font(.crew(.footnote))
                .monospacedDigit()
                .foregroundStyle(card.isFailed ? Palette.urgent : Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch card.status {
        case .preparing: return "hourglass"
        case .ready: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.circle.fill"
        }
    }

    private var tint: Color {
        switch card.status {
        case .preparing: return Palette.wait
        case .ready: return Palette.work
        case .failed: return Palette.urgent
        }
    }
}

struct RecapPoster: View {
    static let ratio: CGFloat = 16 / 10
    static let maxPixel: Int = 1000
    static let retrySeconds: UInt64 = 6
    static let retries: Int = 60

    let url: URL?
    let card: RecapCard
    let watchable: Bool
    let onWatch: () -> Void
    @State private var image: UIImage? = nil

    private struct LoadKey: Equatable {
        var url: URL?
        var status: RecapCard.Status
        var step: String?
        var playable: Bool
    }

    var body: some View {
        let shown: UIImage? = image ?? url.flatMap { RemoteImageCache.shared.cached($0, maxPixel: RecapPoster.maxPixel) }
        Color.clear
            .aspectRatio(RecapPoster.ratio, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .background {
                if let shown {
                    Image(uiImage: shown)
                        .resizable()
                        .scaledToFill()
                } else {
                    placeholder
                }
            }
            .overlay {
                if watchable {
                    Image(systemName: "play.fill")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundStyle(Color.white)
                        .frame(width: 56, height: 56)
                        .glassSurface(Circle(), tint: Palette.accent)
                        .accessibilityHidden(true)
                }
            }
            .clipped()
            .contentShape(Rectangle())
            .onTapGesture {
                if watchable { onWatch() }
            }
            .accessibilityHidden(true)
            .task(id: LoadKey(url: url, status: card.status, step: card.step, playable: card.playable)) {
                await load()
            }
    }

    private var placeholder: some View {
        ZStack {
            LinearGradient(colors: [Palette.accentSoft, Palette.muted], startPoint: .topLeading, endPoint: .bottomTrailing)
            Image(systemName: card.isFailed ? "exclamationmark.triangle" : "play.rectangle")
                .font(.system(size: 30, weight: .regular))
                .foregroundStyle(card.isFailed ? Palette.text3 : Palette.accentText.opacity(0.55))
                .opacity(watchable ? 0 : 1)
        }
    }

    private func load() async {
        guard let url else {
            image = nil
            return
        }
        if let hit = RemoteImageCache.shared.cached(url, maxPixel: RecapPoster.maxPixel) {
            image = hit
            return
        }
        var attempts: Int = 0
        while !Task.isCancelled {
            if let loaded = await RemoteImageCache.shared.load(url, maxPixel: RecapPoster.maxPixel) {
                image = loaded
                return
            }
            attempts += 1
            guard card.isPreparing, attempts < RecapPoster.retries else { return }
            try? await Task.sleep(nanoseconds: RecapPoster.retrySeconds * 1_000_000_000)
        }
    }
}
