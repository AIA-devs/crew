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
    private var local: LocalDemoStage { model.calls.localDemos }

    var body: some View {
        VStack(spacing: 0) {
            surface(presentation, compact: false)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(Text(presentation.title))
                .accessibilityAddTraits(presentation.frozen ? .isImage : [])
            if !presentation.frozen, let live = display.active, !live.frozen, let demo = display.demo {
                HStack(spacing: 4) {
                    if let other = display.thumbnail { thumbnail(other, small: demo.inputEpoch != nil || demo.localEpoch != nil) }
                    if let page = local.page, page.share.id == live.id, demo.localEpoch != nil, !demo.paused {
                        LocalDemoTools(page: page, caller: demo.caller == true)
                            .disabled(!page.ready || display.localEpoch(for: live) == nil)
                    } else if let epoch = demo.inputEpoch {
                        DemoTools(demo: demo, presenter: live.presenter.name) { input in
                            model.calls.sendDemoInput(input, epoch: epoch, for: live)
                        }
                        .id("\(live.id)-\(epoch)")
                        .disabled(!display.canSendDemoInput(for: live))
                    } else {
                        Text(demo.paused ? "Demo paused" : demo.action)
                            .font(.caption)
                            .lineLimit(1)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                    }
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
                PresentationDrawing(renderer: url, drawing: drawing, frozen: share.frozen || compact) { message in
                    model.calls.selectDrawing(message, for: share)
                }
            } else if let demo = display.demo(for: share) {
                if demo.localEpoch != nil {
                    if !compact, let page = local.page, page.share.id == share.id {
                        ZStack {
                            LocalDemoView(page: page)
                            if page.failed {
                                Button("Retry demo") { page.retry() }
                                    .buttonStyle(.bordered)
                                    .disabled(display.localEpoch(for: share) == nil)
                            } else if !page.ready && !share.frozen && !demo.paused {
                                ProgressView()
                            }
                        }
                    } else if let image = local.previews[share.id] {
                        Image(uiImage: image).resizable().scaledToFit()
                    } else {
                        Image(systemName: "display").foregroundStyle(.secondary)
                    }
                } else {
                    PresentationDemo(demo: demo, frozen: !display.canSendDemoInput(for: share), compact: compact) { input, epoch in
                        model.calls.sendDemoInput(input, epoch: epoch, for: share)
                    }
                }
            } else {
                ProgressView()
            }
        }
        .id(share.id)
        .clipped()
    }

    private func thumbnail(_ other: LivePresentation, small: Bool = false) -> some View {
        Button {
            local.remember(presentation)
            display.swap()
            local.update(display, line: model.calls.line)
        } label: {
            HStack(spacing: 6) {
                surface(other, compact: true)
                    .frame(width: small ? 40 : 56, height: small ? 25 : 35)
                    .allowsHitTesting(false)
                    .background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 5))
                    .clipShape(RoundedRectangle(cornerRadius: 5))
                if !small {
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
            }
            .padding(.horizontal, 6)
            .frame(height: 44)
            .contentShape(Rectangle())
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
        .disabled(display.control(action, for: live) == nil)
        .accessibilityLabel(Text(label))
        .accessibilityHint(Text(live.presenter.name))
    }
}

private struct LocalDemoTools: View {
    let page: LocalDemoPage
    let caller: Bool

    var body: some View {
        Text(caller ? "You’re in control" : "Tap to try")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
        MeetingButton(icon: caller ? "arrow.uturn.backward" : "hand.tap",
                      label: caller ? "Give control back to \(page.share.presenter.name)" : "Take control of the demo",
                      selected: caller) {
            page.control(caller ? .release : .take)
        }
        Menu {
            Button("Go back", systemImage: "chevron.left") { page.control(.back) }
            Button("Go forward", systemImage: "chevron.right") { page.control(.forward) }
        } label: {
            Image(systemName: "ellipsis.circle")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Navigate the demo")
    }
}

private struct DemoTools: View {
    let demo: PresentationFrame.Demo
    let presenter: String
    let send: (DemoInput) -> Bool

    var body: some View {
        let mine = demo.caller == true
        let label = mine ? "Give control back to \(presenter)" : "Take control of the demo"
        Text(mine ? demo.action : "Tap to try")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
        if let field = demo.field {
            DemoEntry(rules: demo.fieldRules ?? .standard) { send(.fill(field: field, value: $0)) }
                .id(field)
        }
        MeetingButton(icon: mine ? "arrow.uturn.backward" : "hand.tap", label: label, selected: mine) {
            _ = send(mine ? .release : .take)
        }
        Menu {
            Button("Go back", systemImage: "chevron.left") { _ = send(.back) }
            Button("Go forward", systemImage: "chevron.right") { _ = send(.forward) }
            Button("Scroll up", systemImage: "arrow.up") { _ = send(.scroll(x: 480, y: 300, dy: -400)) }
            Button("Scroll down", systemImage: "arrow.down") { _ = send(.scroll(x: 480, y: 300, dy: 400)) }
        } label: {
            Image(systemName: "ellipsis.circle")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Navigate the demo")
        .help("Navigate the demo")
    }
}

private struct DemoEntry: View {
    let rules: DemoFieldRules
    let apply: (SecretValue) -> Bool
    @Environment(\.isEnabled) private var isEnabled
    @State private var draft = DemoDraft()
    @FocusState private var focused: Bool

    private func submit() {
        if isEnabled { draft.submit(using: rules, apply: apply) }
    }

    var body: some View {
        let problem = rules.problem(for: draft.text)
        MeetingButton(icon: "keyboard", label: "Enter test text", selected: true) { draft.editing = true }
            .popover(isPresented: $draft.editing) {
                VStack(alignment: .leading, spacing: 12) {
                    TextField(rules.numeric ? "Test number" : "Test data only", text: $draft.text)
                        .textFieldStyle(.roundedBorder)
                        .textContentType(nil)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .onSubmit(submit)
                    Text(problem ?? "Use test data only. Never enter credentials. Limit \(rules.maxLength) characters. Apply fills the field. Save in the app.")
                        .font(.footnote)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Button("Cancel", role: .cancel) { draft = DemoDraft() }
                        Spacer()
                        Button("Apply", action: submit)
                            .buttonStyle(.borderedProminent)
                            .disabled(!isEnabled || problem != nil)
                    }
                }
                .padding()
                .frame(idealWidth: 280, maxWidth: 320)
                .privacySensitive()
                .presentationCompactAdaptation(.popover)
                .onAppear { focused = true }
            }
            .onDisappear { draft = DemoDraft() }
    }
}

private struct PresentationDemo: View {
    let demo: PresentationFrame.Demo
    let frozen: Bool
    let compact: Bool
    let send: (DemoInput, Int) -> Void
    @State private var decoder = DemoFrameDecoder()
    @State private var click: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let displayed = decoder.displayed {
                Image(uiImage: displayed.image)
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
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                        }
                        if !compact, !frozen, let epoch = demo.inputEpoch, displayed.epoch == epoch {
                            DemoGestures { send($0, epoch) }
                                .id(epoch)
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
        .onChange(of: DemoImage(epoch: demo.epoch, jpeg: demo.jpeg, limit: compact ? 240 : 960), initial: true) { _, frame in
            decoder.show(frame)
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

private struct DemoGestures: UIViewRepresentable {
    let send: (DemoInput) -> Void

    func makeUIView(context: Context) -> Surface {
        let view = Surface()
        view.isAccessibilityElement = true
        view.accessibilityLabel = "Live app"
        view.accessibilityTraits = [.allowsDirectInteraction]
        view.accessibilityHint = "Tap to use the app. Drag up or down to scroll. A keyboard button appears for test fields."
        view.addGestureRecognizer(UITapGestureRecognizer(target: view, action: #selector(Surface.tap(_:))))
        let pan = UIPanGestureRecognizer(target: view, action: #selector(Surface.pan(_:)))
        pan.allowedScrollTypesMask = .all
        pan.maximumNumberOfTouches = 1
        view.addGestureRecognizer(pan)
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {
        view.send = send
    }

    final class Surface: UIView {
        var send: ((DemoInput) -> Void)?
        private var target = CGPoint.zero
        private var lastScroll: TimeInterval = 0

        override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
            guard let send, direction == .up || direction == .down else { return false }
            send(.scroll(x: 480, y: 300, dy: direction == .up ? -400 : 400))
            return true
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            if touches.count == 1 { send?(.take) }
            super.touchesBegan(touches, with: event)
        }

        @objc func tap(_ gesture: UITapGestureRecognizer) {
            if let input = DemoInput.pointer(at: gesture.location(in: self), in: bounds.size) {
                send?(input)
            }
        }

        @objc func pan(_ gesture: UIPanGestureRecognizer) {
            let now = ProcessInfo.processInfo.systemUptime
            let delta = gesture.translation(in: self)
            switch gesture.state {
            case .began:
                target = gesture.location(in: self)
                if gesture.numberOfTouches > 0 {
                    target.x -= delta.x
                    target.y -= delta.y
                }
            case .changed where now - lastScroll >= 0.075, .ended: break
            default: return
            }
            guard let input = DemoInput.pointer(at: target, in: bounds.size, scroll: -delta.y) else { return }
            gesture.setTranslation(.zero, in: self)
            lastScroll = now
            send?(input)
        }
    }
}

private struct DemoImage: Equatable, Sendable {
    let epoch: Int?
    let jpeg: String
    let limit: Int
}

@MainActor
@Observable
private final class DemoFrameDecoder {
    private(set) var displayed: (image: UIImage, epoch: Int?)?
    private(set) var failed = false
    @ObservationIgnored private var pending: DemoImage?
    @ObservationIgnored private var worker: Task<Void, Never>?

    func show(_ frame: DemoImage) {
        guard !frame.jpeg.isEmpty else { return stop() }
        pending = frame
        guard worker == nil else { return }
        worker = Task {
            while let frame = pending {
                pending = nil
                let decoded = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                    guard let data = Data(base64Encoded: frame.jpeg), data.starts(with: [0xff, 0xd8]) else { return nil }
                    return RemoteImageCache.decode(data, maxPixel: frame.limit)
                }.value
                guard !Task.isCancelled else { return }
                if let pending, pending.epoch != frame.epoch { continue }
                displayed = decoded.map { (image: $0, epoch: frame.epoch) }
                failed = decoded == nil
            }
            worker = nil
        }
    }

    func stop() {
        worker?.cancel()
        worker = nil
        pending = nil
        displayed = nil
        failed = false
    }
}
