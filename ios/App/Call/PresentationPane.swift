import CrewKit
import Observation
import SwiftUI
import UIKit

extension CrewModel {
    func presentation(for callId: String?, agentId: String) -> LivePresentation? {
        guard let session = calls.session, session.callId == callId, session.agentId == agentId,
              let current = calls.presentations.main, current.route.callId == callId else { return nil }
        return current
    }
}

struct PresentationPane: View {
    let presentation: LivePresentation
    @Environment(CrewModel.self) private var model

    private var display: PresentationDisplay { model.calls.presentations }

    var body: some View {
        VStack(spacing: 0) {
            surface(presentation, compact: false)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(Text(presentation.title))
                .accessibilityAddTraits(.isImage)
            if let live = display.active, !live.frozen, let demo = display.demo {
                HStack(spacing: 8) {
                    if let other = display.thumbnail { thumbnail(other) }
                    Text(demo.paused ? "Demo paused" : presentation.frozen ? "Frozen" : demo.action)
                        .font(.caption)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    control(demo.paused ? .resume : .pause, for: live, label: demo.paused ? "Resume demo" : "Pause demo", symbol: demo.paused ? "play.fill" : "pause.fill")
                    control(.stop, for: live, label: "Stop demo", symbol: "stop.fill")
                }
                .padding(.horizontal, 4)
            } else if presentation.frozen || display.thumbnail != nil {
                HStack(spacing: 8) {
                    if let other = display.thumbnail { thumbnail(other) }
                    Spacer(minLength: 0)
                    if presentation.frozen {
                        Label("Frozen", systemImage: "pause.circle")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Palette.text2)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 4)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .privacySensitive()
    }

    @ViewBuilder
    private func surface(_ share: LivePresentation, compact: Bool) -> some View {
        Group {
            if let drawing = display.drawing(for: share),
               let url = Bundle.main.url(forResource: "PresentationSheet", withExtension: "html") ?? model.webURL?.appendingPathComponent("sheet.html") {
                PresentationDrawing(renderer: url, drawing: drawing, frozen: share.frozen || compact)
            } else if let demo = display.demo(for: share) {
                PresentationDemo(demo: demo, frozen: share.frozen, compact: compact)
            } else {
                ProgressView()
            }
        }
        .id(share.id)
        .clipped()
    }

    private func thumbnail(_ other: LivePresentation) -> some View {
        Button {
            display.swap()
        } label: {
            HStack(spacing: 6) {
                surface(other, compact: true)
                    .frame(width: 56, height: 35)
                    .allowsHitTesting(false)
                    .background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 5))
                    .clipShape(RoundedRectangle(cornerRadius: 5))
                VStack(alignment: .leading, spacing: 1) {
                    Text(other.presenter.name)
                        .font(.caption.weight(.semibold))
                    Text(other.frozen ? "Previous" : "Live")
                        .foregroundStyle(other.frozen ? Palette.text2 : Palette.work)
                        .font(.caption2)
                }
                .lineLimit(1)
                .frame(maxWidth: 86, alignment: .leading)
            }
            .padding(.horizontal, 6)
            .frame(height: 44)
            .background(Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("\(other.frozen ? "Open previous" : "Return to live") presentation by \(other.presenter.name), \(other.title)"))
    }

    private func control(_ action: PresentationAction, for live: LivePresentation, label: String, symbol: String) -> some View {
        Button {
            model.calls.controlPresentation(action, for: live)
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .background(Color.white.opacity(0.11), in: Circle().inset(by: 4))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
        .accessibilityHint(Text(live.presenter.name))
    }
}

private struct PresentationDemo: View {
    let demo: PresentationFrame.Demo
    let frozen: Bool
    let compact: Bool
    @State private var decoder = DemoFrameDecoder()
    @State private var click: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let image = decoder.image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .overlay {
                        if let cursor = demo.cursor {
                            GeometryReader { frame in
                                pointer(cursor)
                                    .position(
                                        x: frame.size.width * CGFloat(cursor.x / 960),
                                        y: frame.size.height * CGFloat(cursor.y / 600)
                                    )
                            }
                        }
                    }
            } else if decoder.failed {
                Text("The demo frame could not be displayed.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        }
        .onChange(of: demo.jpeg, initial: true) { _, jpeg in
            decoder.show(jpeg, limit: compact ? 240 : 960)
        }
        .onDisappear { decoder.stop() }
        .onChange(of: demo.cursor?.click) { _, value in
            click = compact || frozen ? nil : value
        }
        .task(id: click) {
            guard click != nil else { return }
            try? await Task.sleep(nanoseconds: 350_000_000)
            if !Task.isCancelled { click = nil }
        }
    }

    private func pointer(_ cursor: PresentationFrame.Cursor) -> some View {
        ZStack {
            Circle()
                .strokeBorder(Palette.wait, lineWidth: 3)
                .frame(width: 32, height: 32)
                .opacity(!frozen && click == cursor.click ? 1 : 0)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.13), value: click)
            Image(systemName: "cursorarrow")
                .resizable()
                .scaledToFit()
                .foregroundStyle(Palette.accent)
                .frame(width: compact ? 4 : 15, height: compact ? 6 : 22)
                .shadow(color: .white, radius: 1)
                .shadow(color: .black, radius: 1)
                .offset(x: compact ? 1 : 6, y: compact ? 2 : 9)
        }
    }
}

@MainActor
@Observable
private final class DemoFrameDecoder {
    private(set) var image: UIImage?
    private(set) var failed = false
    @ObservationIgnored private var pending: String?
    @ObservationIgnored private var worker: Task<Void, Never>?

    func show(_ jpeg: String, limit: Int) {
        guard !jpeg.isEmpty else { return }
        pending = jpeg
        guard worker == nil else { return }
        worker = Task {
            while let encoded = pending {
                pending = nil
                let decoded = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                    guard let data = Data(base64Encoded: encoded), data.starts(with: [0xff, 0xd8]) else { return nil }
                    return RemoteImageCache.decode(data, maxPixel: limit)
                }.value
                guard !Task.isCancelled else { return }
                image = decoded
                failed = decoded == nil
            }
            worker = nil
        }
    }

    func stop() {
        worker?.cancel()
        worker = nil
        pending = nil
    }
}
