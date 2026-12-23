import SwiftUI
import UIKit
import CrewKit

struct FlockPinch: Equatable {
    var scale: CGFloat = 1
    var anchor: CGPoint = .zero
}

struct FlockView: View {
    let openChat: (String) -> Void
    @Environment(CrewModel.self) private var model
    @State private var layout: FlockLayout?
    @State private var camera: FlockCamera?
    @State private var viewport: CGSize = .zero
    @State private var hovered: String?
    @State private var legend: Bool = false
    @GestureState private var drag: CGSize = .zero
    @GestureState private var pinch: FlockPinch = FlockPinch()

    static var desk: Bool {
        #if targetEnvironment(macCatalyst)
        return true
        #else
        return false
        #endif
    }

    var body: some View {
        GeometryReader { (proxy: GeometryProxy) in
            content(size: proxy.size)
                .onAppear {
                    resize(proxy.size)
                }
                .onChange(of: proxy.size) { (_: CGSize, size: CGSize) in
                    resize(size)
                }
        }
        .background(Palette.canvas.ignoresSafeArea())
        .navigationTitle(FlockText.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .onAppear {
            model.watchTree(true)
            relayout()
        }
        .onDisappear {
            model.watchTree(false)
        }
        .onChange(of: model.state.tree) { (_: FlockTree?, _: FlockTree?) in
            relayout()
        }
    }

    @ViewBuilder
    private func content(size: CGSize) -> some View {
        if let layout, let camera {
            let live: FlockCamera = current(camera, size: size)
            TimelineView(.everyMinute) { (context: TimelineViewDefaultContext) in
                FlockBoard(layout: layout, camera: live, size: size, now: context.date, hovered: hovered, openChat: openChat, hover: { (id: String?) in
                    if hovered != id { hovered = id }
                })
            }
            .frame(width: size.width, height: size.height)
            .contentShape(Rectangle())
            .simultaneousGesture(panning(size: size))
            .simultaneousGesture(zooming(size: size))
            .simultaneousGesture(SpatialTapGesture(count: 2).onEnded { (value: SpatialTapGesture.Value) in
                zoom(by: 2, at: value.location, size: size)
            })
            .modifier(FlockWheel(pan: { (step: CGSize) in
                guard let now = self.camera else { return }
                self.camera = now.panned(x: Double(step.width), y: Double(step.height))
            }, zoom: { (factor: CGFloat, at: CGPoint) in
                guard let now = self.camera else { return }
                self.camera = now.zoomed(by: Double(factor), at: FlockPoint(x: Double(at.x), y: Double(at.y)), in: FlockView.size(size))
            }))
            .overlay(alignment: .topLeading) {
                summary(layout)
            }
            .overlay(alignment: .bottomTrailing) {
                controls(layout: layout, level: live.zoom, size: size)
            }
            .overlay {
                if layout.spots.isEmpty {
                    Text("No birds yet")
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                }
            }
        } else {
            VStack(spacing: 12) {
                ProgressView()
                Text(model.state.connection == .open ? FlockText.loading : "Waiting for the server…")
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func summary(_ layout: FlockLayout) -> some View {
        Text(FlockText.summary(layout.counts))
            .font(.crew(.footnote).weight(.medium))
            .foregroundStyle(Palette.text2)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .glassCapsule()
            .padding(.leading, 12)
            .padding(.top, 10)
            .accessibilityIdentifier("flock.summary")
    }

    private func controls(layout: FlockLayout, level: Double, size: CGSize) -> some View {
        HStack(spacing: 0) {
            FlockControl(symbol: "minus", label: "Zoom Out", id: "flock.zoomOut") {
                zoom(by: 1 / 1.5, at: CGPoint(x: size.width / 2, y: size.height / 2), size: size)
            }
            Text("\(Int((level * 100).rounded()))%")
                .font(.crew(.footnote).weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Palette.text2)
                .frame(minWidth: 46)
                .accessibilityIdentifier("flock.zoom")
            FlockControl(symbol: "plus", label: "Zoom In", id: "flock.zoomIn") {
                zoom(by: 1.5, at: CGPoint(x: size.width / 2, y: size.height / 2), size: size)
            }
            Rectangle()
                .fill(Palette.separator)
                .frame(width: 1, height: 18)
                .padding(.horizontal, 2)
            FlockControl(symbol: "arrow.up.left.and.arrow.down.right", label: "Show Everything", id: "flock.fit") {
                withAnimation(.smooth(duration: 0.45)) {
                    camera = FlockCamera.fit(layout.bounds, in: FlockView.size(size), margin: 20, zooms: 0.12...1)
                }
            }
            FlockControl(symbol: "info.circle", label: "How to Read It", id: "flock.legend") {
                legend = true
            }
            .popover(isPresented: $legend) {
                ScrollView {
                    FlockLegend()
                        .padding(18)
                }
                .frame(idealWidth: 340, maxWidth: 360, idealHeight: 420)
                .presentationCompactAdaptation(.popover)
            }
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 2)
        .glassCapsule()
        .padding(14)
    }

    static func size(_ size: CGSize) -> FlockSize {
        FlockSize(width: Double(size.width), height: Double(size.height))
    }

    private func current(_ camera: FlockCamera, size: CGSize) -> FlockCamera {
        var live: FlockCamera = camera
        if pinch.scale != 1 {
            live = live.zoomed(by: Double(pinch.scale), at: FlockPoint(x: Double(pinch.anchor.x), y: Double(pinch.anchor.y)), in: FlockView.size(size))
        }
        if drag != .zero {
            live = live.panned(x: Double(drag.width), y: Double(drag.height))
        }
        return live
    }

    private func panning(size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .local)
            .updating($drag) { (value: DragGesture.Value, state: inout CGSize, _: inout Transaction) in
                state = value.translation
            }
            .onEnded { (value: DragGesture.Value) in
                guard let camera else { return }
                let pinched: Double = pinch.scale == 1 ? 1 : camera.zoomed(by: Double(pinch.scale), at: FlockPoint(x: Double(pinch.anchor.x), y: Double(pinch.anchor.y)), in: FlockView.size(size)).zoom / camera.zoom
                let moved: FlockCamera = camera.panned(x: Double(value.translation.width) / pinched, y: Double(value.translation.height) / pinched)
                self.camera = moved
                guard !FlockView.desk, pinch.scale == 1 else { return }
                let flingX: Double = Double(value.predictedEndTranslation.width - value.translation.width)
                let flingY: Double = Double(value.predictedEndTranslation.height - value.translation.height)
                if hypot(flingX, flingY) > 40 {
                    withAnimation(.easeOut(duration: 0.5)) {
                        self.camera = moved.panned(x: flingX * 0.6, y: flingY * 0.6)
                    }
                }
            }
    }

    private func zooming(size: CGSize) -> some Gesture {
        MagnifyGesture(minimumScaleDelta: 0.005)
            .updating($pinch) { (value: MagnifyGesture.Value, state: inout FlockPinch, _: inout Transaction) in
                state = FlockPinch(scale: value.magnification, anchor: value.startLocation)
            }
            .onEnded { (value: MagnifyGesture.Value) in
                guard let camera else { return }
                self.camera = camera.zoomed(by: Double(value.magnification), at: FlockPoint(x: Double(value.startLocation.x), y: Double(value.startLocation.y)), in: FlockView.size(size))
            }
    }

    private func zoom(by factor: Double, at point: CGPoint, size: CGSize) {
        guard let camera else { return }
        withAnimation(.snappy(duration: 0.3)) {
            self.camera = camera.zoomed(by: factor, at: FlockPoint(x: Double(point.x), y: Double(point.y)), in: FlockView.size(size))
        }
    }

    private func relayout() {
        guard let tree = model.state.tree else { return }
        let next: FlockLayout = FlockLayout.make(tree: tree, order: model.state.agents.map(\.id), keeping: layout)
        layout = next
        if camera == nil { frame(next) }
    }

    private func resize(_ size: CGSize) {
        viewport = size
        if camera == nil, let layout { frame(layout) }
    }

    private func frame(_ layout: FlockLayout) {
        guard viewport.width > 10, viewport.height > 10 else { return }
        camera = FlockCamera.fit(layout.bounds, in: FlockView.size(viewport), margin: 20, zooms: 0.12...1)
    }
}

struct FlockControl: View {
    let symbol: String
    let label: String
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Palette.text)
                .frame(width: 38, height: 38)
                .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
        .help(label)
    }
}

struct FlockLine {
    var text: String
    var color: Color
}

struct FlockLooks {
    var tints: [String: Color] = [:]
    var faces: [String: Image] = [:]
    var names: [String: String] = [:]
    var lines: [String: FlockLine] = [:]
    var hovered: String?
    var focus: Set<String>?

    func tint(_ agentId: String) -> Color {
        tints[agentId] ?? Palette.quiet
    }

    func faded(_ id: String) -> Bool {
        guard let focus else { return false }
        return !focus.contains(id)
    }

    func faded(from: String, to: String) -> Bool {
        guard let hovered, focus != nil else { return false }
        return from != hovered && to != hovered
    }

    @MainActor
    static func of(layout: FlockLayout, model: CrewModel, hovered: String?) -> FlockLooks {
        var looks = FlockLooks(hovered: hovered)
        if let hovered, layout.spot(hovered) != nil {
            looks.focus = layout.neighbours(of: hovered)
        }
        let catalog: LookCatalog? = model.state.newAgent?.looks
        for spot in layout.spots where spot.node.isBird {
            let agentId: String = spot.node.agentId
            let agent: AgentView? = model.state.agent(agentId)
            looks.tints[agentId] = Color.hex(FlockTint.rgb(agent: agent, agentId: agentId, catalog: catalog))
            if let art = LookArt.shared.image(for: agentId) ?? AgentArt.avatar(agentId) {
                looks.faces[agentId] = Image(uiImage: art)
            }
            looks.names[agentId] = agent?.name ?? spot.node.title
            if let line = model.state.statusLine(agentId: agentId) {
                looks.lines[agentId] = FlockLine(text: line.text, color: Palette.statusText(line.tone))
            }
        }
        return looks
    }
}

struct FlockBoard: View, Animatable {
    let layout: FlockLayout
    var camera: FlockCamera
    let size: CGSize
    let now: Date
    let hovered: String?
    let openChat: (String) -> Void
    let hover: (String?) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    var animatableData: AnimatablePair<AnimatablePair<Double, Double>, Double> {
        get { AnimatablePair(AnimatablePair(camera.center.x, camera.center.y), log(camera.zoom)) }
        set { camera = FlockCamera(center: FlockPoint(x: newValue.first.first, y: newValue.first.second), zoom: exp(newValue.second)) }
    }

    var body: some View {
        let looks: FlockLooks = FlockLooks.of(layout: layout, model: model, hovered: hovered)
        let moving: Bool = !reduceMotion && scenePhase == .active && layout.animated(now: now)
        let painter = FlockPainter(layout: layout, camera: camera, size: FlockView.size(size), looks: looks, now: now, moving: moving)
        ZStack(alignment: .topLeading) {
            Canvas { (context: inout GraphicsContext, _: CGSize) in
                painter.paint(&context)
            }
            .accessibilityHidden(true)
            if moving {
                TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: false)) { (timeline: TimelineViewDefaultContext) in
                    Canvas { (context: inout GraphicsContext, _: CGSize) in
                        painter.motion(&context, phase: timeline.date.timeIntervalSinceReferenceDate)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
            ForEach(painter.hits) { (spot: FlockSpot) in
                let center: CGPoint = painter.point(spot.center)
                FlockHit(spot: spot, side: max(32, CGFloat(spot.radius * 2 * camera.zoom) + 8), tint: looks.tint(spot.node.agentId), now: now, openChat: openChat, hover: hover)
                    .position(x: center.x, y: center.y)
            }
        }
        .frame(width: size.width, height: size.height)
        .clipped()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("flock.board")
    }
}

struct FlockHit: View {
    let spot: FlockSpot
    let side: CGFloat
    let tint: Color
    let now: Date
    let openChat: (String) -> Void
    let hover: (String?) -> Void
    @Environment(\.openURL) private var openURL

    private var node: FlockNode { spot.node }

    var body: some View {
        Color.clear
            .frame(width: side, height: side)
            .contentShape(Circle())
            .onTapGesture {
                open()
            }
            .onHover { (inside: Bool) in
                hover(inside ? node.id : nil)
            }
            .help(node.title.isEmpty ? FlockText.kind(node.kind) : node.title)
            .contextMenu {
                if FlockView.desk {
                    Section(node.title.isEmpty ? FlockText.kind(node.kind) : node.title) {
                        Text("\(FlockText.kind(node.kind)) · \(FlockText.state(node, now: now))")
                        if let activity = node.activity {
                            Text(activity)
                        }
                    }
                }
                if node.isBird {
                    Button {
                        openChat(node.agentId)
                    } label: {
                        Label("Open Chat", systemImage: "bubble.left")
                    }
                }
                if let url = node.linkURL {
                    Button {
                        openURL(url)
                    } label: {
                        Label("Open in T3", systemImage: "arrow.up.right.square")
                    }
                    Button {
                        UIPasteboard.general.string = url.absoluteString
                    } label: {
                        Label("Copy Link", systemImage: "link")
                    }
                }
            } preview: {
                FlockNodeCard(node: node, tint: tint, now: now)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(FlockText.accessibility(node, now: now))
            .accessibilityHint(node.linkURL != nil ? "Opens the thread in T3" : (node.isBird ? "Opens the chat" : ""))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction {
                open()
            }
            .accessibilityIdentifier("flock.node.\(node.id)")
    }

    private func open() {
        if let url = node.linkURL {
            CrewHaptics.light()
            openURL(url)
        } else if node.isBird {
            openChat(node.agentId)
        }
    }
}

struct FlockPainter {
    let layout: FlockLayout
    let camera: FlockCamera
    let size: FlockSize
    let looks: FlockLooks
    let now: Date
    let moving: Bool

    var zoom: CGFloat { CGFloat(camera.zoom) }

    var seen: FlockRect { camera.visible(in: size).insetBy(-180) }

    var hits: [FlockSpot] {
        let view: FlockRect = camera.visible(in: size).insetBy(-40 / camera.zoom)
        return layout.spots.filter { view.intersects($0.circle) }
    }

    func point(_ p: FlockPoint) -> CGPoint {
        let s: FlockPoint = camera.screen(p, in: size)
        return CGPoint(x: s.x, y: s.y)
    }

    func circle(_ center: FlockPoint, _ radius: Double, grow: CGFloat = 0) -> CGRect {
        let c: CGPoint = point(center)
        let r: CGFloat = CGFloat(radius) * zoom + grow
        return CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)
    }

    func path(_ curve: FlockCurve) -> Path {
        var path = Path()
        path.move(to: point(curve.start))
        path.addCurve(to: point(curve.end), control1: point(curve.control1), control2: point(curve.control2))
        return path
    }

    func head(_ curve: FlockCurve, size side: CGFloat) -> Path {
        let tip: CGPoint = point(curve.end)
        let heading: FlockPoint = curve.direction(at: 1)
        let dx = CGFloat(heading.x)
        let dy = CGFloat(heading.y)
        let back = CGPoint(x: tip.x - dx * side * 2, y: tip.y - dy * side * 2)
        let notch = CGPoint(x: tip.x - dx * side * 1.35, y: tip.y - dy * side * 1.35)
        var path = Path()
        path.move(to: tip)
        path.addLine(to: CGPoint(x: back.x - dy * side, y: back.y + dx * side))
        path.addLine(to: notch)
        path.addLine(to: CGPoint(x: back.x + dy * side, y: back.y - dx * side))
        path.closeSubpath()
        return path
    }

    func shaft(_ curve: FlockCurve, head side: CGFloat) -> Path {
        let line: Path = path(curve)
        let a: CGPoint = point(curve.start)
        let b: CGPoint = point(curve.control1)
        let c: CGPoint = point(curve.control2)
        let d: CGPoint = point(curve.end)
        let chord: CGFloat = hypot(d.x - a.x, d.y - a.y)
        let polygon: CGFloat = hypot(b.x - a.x, b.y - a.y) + hypot(c.x - b.x, c.y - b.y) + hypot(d.x - c.x, d.y - c.y)
        let length: CGFloat = (chord + polygon) / 2
        guard length > side * 4 else { return line }
        return line.trimmedPath(from: 0, to: 1 - side * 1.5 / length)
    }

    func edgeColor(_ style: FlockBranchStyle, tint: Color) -> Color {
        switch style {
        case .live: return Palette.work
        case .background: return Palette.refresh
        case .waiting: return Palette.wait
        case .quiet: return tint.opacity(0.6)
        case .finished: return Palette.text3.opacity(0.5)
        }
    }

    func arrowColor(_ kind: String) -> Color {
        kind == FlockLink.peer ? Palette.accent : Palette.actWeb
    }

    func arrowInk(_ kind: String) -> Color {
        kind == FlockLink.peer ? Palette.onAccent : Color.white
    }

    func tone(_ node: FlockNode) -> Color {
        FlockTints.tone(FlockTone.of(node))
    }

    func toneText(_ node: FlockNode) -> Color {
        FlockTints.toneText(FlockTone.of(node))
    }

    func paint(_ context: inout GraphicsContext) {
        grid(&context)
        territories(&context)
        let seen: FlockRect = self.seen
        for edge in layout.edges where seen.intersects(edge.curve.bounds) {
            draw(edge, &context)
        }
        for arrow in layout.arrows where seen.intersects(arrow.curve.bounds) {
            draw(arrow, &context)
        }
        var symbols: [String: GraphicsContext.ResolvedImage] = [:]
        for spot in layout.spots where seen.intersects(spot.circle) {
            draw(spot, symbols: &symbols, &context)
        }
        for chip in layout.chips where seen.contains(chip.center) {
            draw(chip, &context)
        }
        for spot in layout.spots where spot.id != looks.hovered && seen.intersects(spot.circle.insetBy(-120)) {
            label(spot, &context)
        }
        if camera.zoom >= 0.3 {
            for arrow in layout.arrows where seen.contains(arrow.badge) {
                badge(arrow, &context)
            }
        }
        if let hovered = looks.hovered, let spot = layout.spot(hovered) {
            label(spot, &context)
        }
    }

    func grid(_ context: inout GraphicsContext) {
        var gap: CGFloat = 40 * zoom
        while gap < 18 { gap *= 2 }
        let origin: CGPoint = point(.zero)
        let startX: CGFloat = origin.x.truncatingRemainder(dividingBy: gap) - gap
        let startY: CGFloat = origin.y.truncatingRemainder(dividingBy: gap) - gap
        let width = CGFloat(size.width)
        let height = CGFloat(size.height)
        var dots = Path()
        var x: CGFloat = startX
        while x < width + gap {
            var y: CGFloat = startY
            while y < height + gap {
                dots.addEllipse(in: CGRect(x: x - 1.1, y: y - 1.1, width: 2.2, height: 2.2))
                y += gap
            }
            x += gap
        }
        context.fill(dots, with: .color(Palette.text3.opacity(0.32)))
    }

    func territories(_ context: inout GraphicsContext) {
        for bird in layout.spots where bird.node.isBird {
            let mine: [FlockSpot] = layout.spots.filter { $0.node.agentId == bird.node.agentId }
            let count = Double(mine.count)
            let middle = FlockPoint(x: mine.reduce(0) { $0 + $1.center.x } / count, y: mine.reduce(0) { $0 + $1.center.y } / count)
            let reach: Double = (mine.map { $0.center.distance(to: middle) }.max() ?? 0) + 110
            let tint: Color = looks.tint(bird.node.agentId)
            let center: CGPoint = point(middle)
            let radius: CGFloat = CGFloat(reach) * zoom
            let gradient = Gradient(stops: [
                .init(color: tint.opacity(0.13), location: 0),
                .init(color: tint.opacity(0.05), location: 0.7),
                .init(color: tint.opacity(0), location: 1),
            ])
            context.fill(Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: 2 * radius, height: 2 * radius)), with: .radialGradient(gradient, center: center, startRadius: 0, endRadius: radius))
        }
    }

    var branchHead: CGFloat { max(3.5, 5.5 * zoom) }

    func draw(_ edge: FlockEdge, _ context: inout GraphicsContext) {
        let agentId: String = layout.spot(edge.from)?.node.agentId ?? ""
        let color: Color = edgeColor(edge.style, tint: looks.tint(agentId))
        let width: CGFloat = max(1, (edge.style == .finished ? 1.6 : 2.4) * zoom)
        let side: CGFloat = branchHead
        let line: Path = shaft(edge.curve, head: side)
        let base: Color = moving && edge.style.flows ? color.opacity(0.35) : color
        var layer: GraphicsContext = context
        if looks.faded(from: edge.from, to: edge.to) { layer.opacity = 0.2 }
        if edge.dotted {
            layer.stroke(line, with: .color(base), style: StrokeStyle(lineWidth: width, lineCap: .round, dash: [0.1, max(4, 6 * zoom)]))
        } else {
            layer.stroke(line, with: .color(base), style: StrokeStyle(lineWidth: width, lineCap: .round))
        }
        layer.fill(head(edge.curve, size: side), with: .color(color))
    }

    func draw(_ arrow: FlockArrow, _ context: inout GraphicsContext) {
        let color: Color = arrowColor(arrow.kind)
        let fresh: Bool = FlockText.isFresh(arrow.link, now: now)
        let side: CGFloat = max(4.5, 7 * zoom)
        let line: Path = shaft(arrow.curve, head: side)
        var layer: GraphicsContext = context
        if looks.faded(from: arrow.from, to: arrow.to) { layer.opacity = 0.2 }
        layer.stroke(line, with: .color(color.opacity(fresh ? 0.9 : 0.65)), style: StrokeStyle(lineWidth: max(1.4, 2.2 * zoom), lineCap: .round, dash: [max(3, 7 * zoom), max(2.5, 5 * zoom)]))
        layer.fill(head(arrow.curve, size: side), with: .color(color))
    }

    func draw(_ chip: FlockChip, _ context: inout GraphicsContext) {
        guard camera.zoom >= 0.3 else { return }
        var layer: GraphicsContext = context
        if looks.faded(chip.parentId) { layer.opacity = 0.3 }
        let height: CGFloat = max(13, CGFloat(chip.radius) * 2 * zoom)
        let text = layer.resolve(Text("+\(chip.count)").font(.system(size: height * 0.62, weight: .bold, design: .rounded)).foregroundColor(Palette.text2))
        let width: CGFloat = max(height, text.measure(in: CGSize(width: 200, height: 100)).width + height * 0.62)
        let center: CGPoint = point(chip.center)
        let pill = CGRect(x: center.x - width / 2, y: center.y - height / 2, width: width, height: height)
        layer.fill(Path(roundedRect: pill.insetBy(dx: -1.5, dy: -1.5), cornerRadius: height / 2 + 1.5), with: .color(Palette.canvas))
        layer.fill(Path(roundedRect: pill, cornerRadius: height / 2), with: .color(Palette.cell))
        layer.stroke(Path(roundedRect: pill, cornerRadius: height / 2), with: .color(Palette.text3.opacity(0.6)), lineWidth: 1)
        layer.draw(text, at: center, anchor: .center)
    }

    func symbol(_ kind: FlockKind, symbols: inout [String: GraphicsContext.ResolvedImage], _ context: GraphicsContext) -> GraphicsContext.ResolvedImage {
        let name: String = FlockTints.symbol(kind)
        if let known = symbols[name] { return known }
        let resolved = context.resolve(Image(systemName: name))
        symbols[name] = resolved
        return resolved
    }

    func draw(_ spot: FlockSpot, symbols: inout [String: GraphicsContext.ResolvedImage], _ context: inout GraphicsContext) {
        let node: FlockNode = spot.node
        let rect: CGRect = circle(spot.center, spot.radius)
        let tint: Color = looks.tint(node.agentId)
        var layer: GraphicsContext = context
        if node.status.isFinished { layer.opacity = 0.55 }
        if looks.faded(node.id) { layer.opacity *= 0.35 }
        if node.isBird {
            layer.fill(Path(ellipseIn: rect.insetBy(dx: -7 * zoom, dy: -7 * zoom)), with: .color(tint.opacity(0.2)))
            layer.drawLayer { (inner: inout GraphicsContext) in
                inner.addFilter(.shadow(color: Color.black.opacity(0.22), radius: 6 * zoom, x: 0, y: 2 * zoom))
                inner.fill(Path(ellipseIn: rect), with: .color(Palette.cell))
            }
            if let face = looks.faces[node.agentId] {
                layer.drawLayer { (inner: inout GraphicsContext) in
                    inner.clip(to: Path(ellipseIn: rect))
                    inner.draw(face, in: rect)
                }
            } else {
                layer.fill(Path(ellipseIn: rect), with: .linearGradient(Gradient(colors: [Palette.placeholderTop, Palette.placeholderBottom]), startPoint: CGPoint(x: rect.midX, y: rect.minY), endPoint: CGPoint(x: rect.midX, y: rect.maxY)))
                let initials = Text(Initials.of(looks.names[node.agentId] ?? node.title)).font(.system(size: rect.width * 0.34, weight: .semibold)).foregroundColor(.white)
                layer.draw(initials, at: CGPoint(x: rect.midX, y: rect.midY), anchor: .center)
            }
            layer.stroke(Path(ellipseIn: rect), with: .color(tint), lineWidth: max(1.5, 3 * zoom))
        } else {
            let fill: Color = FlockTints.fill(node.kind, tint: tint)
            layer.drawLayer { (inner: inout GraphicsContext) in
                inner.addFilter(.shadow(color: Color.black.opacity(0.18), radius: 4 * zoom, x: 0, y: 1.5 * zoom))
                inner.fill(Path(ellipseIn: rect), with: .color(fill))
            }
            layer.fill(Path(ellipseIn: rect), with: .linearGradient(Gradient(colors: [Color.white.opacity(0.18), Color.white.opacity(0)]), startPoint: CGPoint(x: rect.midX, y: rect.minY), endPoint: CGPoint(x: rect.midX, y: rect.maxY)))
            if node.kind == .outside {
                layer.stroke(Path(ellipseIn: rect.insetBy(dx: 0.7, dy: 0.7)), with: .color(Palette.text3), style: StrokeStyle(lineWidth: max(1, 1.4 * zoom), dash: [max(2, 3 * zoom), max(2, 3 * zoom)]))
            }
            var image: GraphicsContext.ResolvedImage = symbol(node.kind, symbols: &symbols, layer)
            image.shading = .color(FlockTints.ink(node.kind))
            let box: CGFloat = rect.width * 0.46
            let natural: CGSize = image.size
            let scale: CGFloat = natural.width > 0 && natural.height > 0 ? min(box / natural.width, box / natural.height) : 1
            let drawn = CGSize(width: natural.width * scale, height: natural.height * scale)
            layer.draw(image, in: CGRect(x: rect.midX - drawn.width / 2, y: rect.midY - drawn.height / 2, width: drawn.width, height: drawn.height))
        }
        ring(spot, rect: rect, &layer)
        mark(spot, rect: rect, &layer)
        if looks.hovered == node.id {
            context.stroke(Path(ellipseIn: rect.insetBy(dx: -9 * zoom - 2, dy: -9 * zoom - 2)), with: .color(Palette.accent.opacity(0.7)), lineWidth: 2)
        }
    }

    func ring(_ spot: FlockSpot, rect: CGRect, _ context: inout GraphicsContext) {
        let node: FlockNode = spot.node
        guard node.status == .running || node.status == .queued || node.status == .waiting else { return }
        let color: Color = tone(node)
        let outer: CGRect = rect.insetBy(dx: -4.5 * zoom, dy: -4.5 * zoom)
        context.stroke(Path(ellipseIn: outer), with: .color(color.opacity(moving ? 0.22 : 0.9)), lineWidth: max(1.2, 2.2 * zoom))
    }

    func mark(_ spot: FlockSpot, rect: CGRect, _ context: inout GraphicsContext) {
        let node: FlockNode = spot.node
        let side: CGFloat = max(7, rect.width * 0.34)
        let center = CGPoint(x: rect.midX + rect.width * 0.36, y: rect.midY + rect.width * 0.36)
        let badge = CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side)
        switch node.status {
        case .done, .failed, .stopped:
            let color: Color = node.status == .failed ? Palette.urgent : Palette.quiet
            context.fill(Path(ellipseIn: badge.insetBy(dx: -1.5, dy: -1.5)), with: .color(Palette.canvas))
            context.fill(Path(ellipseIn: badge), with: .color(color))
            var glyph = context.resolve(Image(systemName: node.status == .done ? "checkmark" : (node.status == .failed ? "xmark" : "stop.fill")))
            glyph.shading = .color(Color.white)
            context.draw(glyph, in: badge.insetBy(dx: side * 0.26, dy: side * 0.26))
        default:
            if node.isBird { return }
            let dot: CGFloat = side * 0.62
            context.fill(Path(ellipseIn: CGRect(x: center.x - dot / 2 - 1.5, y: center.y - dot / 2 - 1.5, width: dot + 3, height: dot + 3)), with: .color(Palette.canvas))
            context.fill(Path(ellipseIn: CGRect(x: center.x - dot / 2, y: center.y - dot / 2, width: dot, height: dot)), with: .color(tone(node)))
        }
    }

    func label(_ spot: FlockSpot, _ context: inout GraphicsContext) {
        let node: FlockNode = spot.node
        let hovered: Bool = looks.hovered == node.id
        let scale = CGFloat(camera.textScale)
        var lines: [(Text, CGFloat)] = []
        if node.isBird {
            let nameSize: CGFloat = max(10, 15 * scale)
            let name: String = looks.names[node.agentId] ?? node.title
            lines.append((Text(FlockText.wrap(name, width: 18, lines: 1).first ?? name).font(.system(size: nameSize, weight: .bold)).foregroundColor(Palette.text), nameSize * 1.22))
            if camera.zoom >= 0.4 || hovered {
                let stateSize: CGFloat = max(9, 12 * scale)
                let line: FlockLine = looks.lines[node.agentId] ?? FlockLine(text: FlockText.state(node, now: now), color: toneText(node))
                lines.append((Text(FlockText.wrap(line.text, width: 24, lines: 1).first ?? "").font(.system(size: stateSize, weight: .medium)).foregroundColor(line.color), stateSize * 1.3))
            }
        } else {
            guard camera.showsTitles || hovered else { return }
            let titleSize: CGFloat = max(hovered ? 11 : 0, 13 * scale)
            let title: String = node.title.isEmpty ? FlockText.kind(node.kind) : node.title
            let ink: Color = node.status.isFinished ? Palette.text2 : Palette.text
            for line in FlockText.wrap(title, width: camera.titleChars(layout.geometry.titleChars), lines: 2) {
                lines.append((Text(line).font(.system(size: titleSize, weight: .semibold)).foregroundColor(ink), titleSize * 1.22))
            }
            if camera.showsStates || hovered {
                let stateSize: CGFloat = max(hovered ? 9.5 : 0, 11 * scale)
                let color: Color = toneText(node)
                lines.append((Text(FlockText.state(node, now: now)).font(.system(size: stateSize, weight: .medium)).foregroundColor(color), stateSize * 1.32))
            }
            if camera.showsDetails, let activity = node.activity {
                let detailSize: CGFloat = 10.5 * scale
                for line in FlockText.wrap(activity, width: 26, lines: 2) {
                    lines.append((Text(line).font(.system(size: detailSize)).foregroundColor(Palette.text2), detailSize * 1.3))
                }
            }
        }
        guard !lines.isEmpty else { return }
        let resolved: [(GraphicsContext.ResolvedText, CGFloat)] = lines.map { (context.resolve($0.0), $0.1) }
        let height: CGFloat = resolved.reduce(0) { $0 + $1.1 }
        let width: CGFloat = resolved.map { $0.0.measure(in: CGSize(width: 2000, height: 400)).width }.max() ?? 0
        let center: CGPoint = point(spot.center)
        let gap: CGFloat = CGFloat(spot.radius) * zoom + 6 * zoom + (node.isBird ? 7 * zoom : 0)
        let top: CGFloat = spot.labelAbove ? center.y - gap - height : center.y + gap
        let plate = CGRect(x: center.x - width / 2 - 6, y: top - 2, width: width + 12, height: height + 4)
        var layer: GraphicsContext = context
        if looks.faded(node.id) { layer.opacity = 0.35 }
        layer.fill(Path(roundedRect: plate, cornerRadius: min(8, plate.height / 2)), with: .color(Palette.canvas.opacity(hovered ? 0.95 : 0.84)))
        var y: CGFloat = top
        for (text, lineHeight) in resolved {
            layer.draw(text, at: CGPoint(x: center.x, y: y + lineHeight / 2), anchor: .center)
            y += lineHeight
        }
    }

    func badge(_ arrow: FlockArrow, _ context: inout GraphicsContext) {
        guard !looks.faded(from: arrow.from, to: arrow.to) else { return }
        let color: Color = arrowColor(arrow.kind)
        let side: CGFloat = max(15, 18 * zoom)
        let text = context.resolve(Text("\(arrow.count)").font(.system(size: side * 0.6, weight: .bold, design: .rounded)).foregroundColor(arrowInk(arrow.kind)))
        let width: CGFloat = max(side, text.measure(in: CGSize(width: 200, height: 100)).width + side * 0.6)
        let center: CGPoint = point(arrow.badge)
        let rect = CGRect(x: center.x - width / 2, y: center.y - side / 2, width: width, height: side)
        context.fill(Path(roundedRect: rect.insetBy(dx: -1.5, dy: -1.5), cornerRadius: side / 2 + 1.5), with: .color(Palette.canvas))
        context.fill(Path(roundedRect: rect, cornerRadius: side / 2), with: .color(color))
        context.draw(text, at: center, anchor: .center)
    }

    func motion(_ context: inout GraphicsContext, phase: Double) {
        let seen: FlockRect = self.seen
        for edge in layout.edges where seen.intersects(edge.curve.bounds) && !looks.faded(from: edge.from, to: edge.to) {
            if edge.style.flows {
                let live: Bool = edge.style == .live
                let color: Color = live ? Palette.work : Palette.refresh
                let unit: CGFloat = max(zoom, 0.4)
                let dash: [CGFloat] = live ? [3 * unit, 8 * unit] : [2 * unit, 9 * unit]
                let speed: Double = (live ? 26 : 12) * Double(unit)
                context.stroke(shaft(edge.curve, head: branchHead), with: .color(color), style: StrokeStyle(lineWidth: max(1, 2.4 * zoom), lineCap: .round, dash: dash, dashPhase: CGFloat(-phase * speed)))
            } else if edge.style == .waiting {
                let pulse: Double = 0.5 + 0.5 * sin(phase * 3)
                context.stroke(shaft(edge.curve, head: branchHead), with: .color(Palette.wait.opacity(0.35 * pulse)), style: StrokeStyle(lineWidth: max(2, 5 * zoom), lineCap: .round))
            }
        }
        for spot in layout.spots where seen.intersects(spot.circle) && !looks.faded(spot.id) {
            let node: FlockNode = spot.node
            let rect: CGRect = circle(spot.center, spot.radius, grow: 4.5 * zoom)
            let color: Color = tone(node)
            if node.status == .running || node.status == .queued {
                let period: Double = node.background || node.status == .queued ? 2.4 : 1.1
                let start: Double = (phase / period).truncatingRemainder(dividingBy: 1) * 2 * Double.pi
                var arc = Path()
                arc.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: rect.width / 2, startAngle: .radians(start), endAngle: .radians(start + 1.9), clockwise: false)
                context.stroke(arc, with: .color(color), style: StrokeStyle(lineWidth: max(1.4, 2.4 * zoom), lineCap: .round))
            } else if node.status == .waiting {
                let wave: Double = 0.5 + 0.5 * sin(phase * 4)
                let grow: CGFloat = CGFloat(wave) * 5 * zoom
                context.stroke(Path(ellipseIn: rect.insetBy(dx: -grow, dy: -grow)), with: .color(color.opacity(1 - 0.6 * wave)), lineWidth: max(1.4, 2.4 * zoom))
            }
        }
        for arrow in layout.arrows where seen.intersects(arrow.curve.bounds) && FlockText.isFresh(arrow.link, now: now) && !looks.faded(from: arrow.from, to: arrow.to) {
            let color: Color = arrowColor(arrow.kind)
            let t: Double = (phase * 0.45).truncatingRemainder(dividingBy: 1)
            let at: CGPoint = point(arrow.curve.point(at: t))
            let glow: CGFloat = max(5, 7 * zoom)
            let dot: CGFloat = max(2.5, 3.5 * zoom)
            context.fill(Path(ellipseIn: CGRect(x: at.x - glow, y: at.y - glow, width: 2 * glow, height: 2 * glow)), with: .color(color.opacity(0.22)))
            context.fill(Path(ellipseIn: CGRect(x: at.x - dot, y: at.y - dot, width: 2 * dot, height: 2 * dot)), with: .color(color))
        }
    }
}

struct FlockWheel: ViewModifier {
    let pan: (CGSize) -> Void
    let zoom: (CGFloat, CGPoint) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.gesture(FlockWheelGesture(pan: pan, zoom: zoom))
        } else {
            content
        }
    }
}

@available(iOS 18.0, *)
struct FlockWheelGesture: UIGestureRecognizerRepresentable {
    let pan: (CGSize) -> Void
    let zoom: (CGFloat, CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.allowedScrollTypesMask = .all
        recognizer.allowedTouchTypes = []
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        guard recognizer.state == .began || recognizer.state == .changed, let view = recognizer.view else { return }
        let step: CGPoint = recognizer.translation(in: view)
        recognizer.setTranslation(.zero, in: view)
        if recognizer.modifierFlags.contains(.command) || recognizer.modifierFlags.contains(.control) {
            zoom(CGFloat(exp(Double(step.y) * 0.01)), FlockWheelGesture.point(context.converter.localLocation))
        } else {
            pan(CGSize(width: step.x, height: step.y))
        }
    }

    static func point(_ p: CGPoint) -> CGPoint { p }
    static func point(_ p: CGPoint?) -> CGPoint { p ?? .zero }
}

enum FlockTints {
    static func tone(_ tone: FlockTone) -> Color {
        switch tone {
        case .work: return Palette.work
        case .background: return Palette.refresh
        case .wait: return Palette.wait
        case .quiet: return Palette.text3
        case .error: return Palette.urgent
        }
    }

    static func toneText(_ tone: FlockTone) -> Color {
        switch tone {
        case .work: return Palette.workText
        case .background: return Palette.refreshText
        case .wait: return Palette.waitText
        case .quiet: return Palette.text2
        case .error: return Palette.urgentText
        }
    }

    static func symbol(_ kind: FlockKind) -> String {
        switch kind {
        case .sub: return "bird.fill"
        case .bg: return "bolt.fill"
        case .linked: return "link"
        case .delegate: return "arrow.triangle.branch"
        case .helper: return "sparkles"
        case .task: return "terminal.fill"
        case .outside: return "bubble.left.and.bubble.right.fill"
        default: return "circle.fill"
        }
    }

    static func fill(_ kind: FlockKind, tint: Color) -> Color {
        switch kind {
        case .helper: return Palette.accent
        case .delegate: return Palette.actWeb
        case .task: return Palette.actTools
        case .outside: return Palette.muted
        default: return tint
        }
    }

    static func ink(_ kind: FlockKind) -> Color {
        switch kind {
        case .outside: return Palette.text2
        case .helper: return Palette.onAccent
        default: return Color.white
        }
    }
}

struct FlockIcon: View {
    let node: FlockNode
    let tint: Color
    let size: CGFloat
    var animated: Bool = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let tone: Color = FlockTints.tone(FlockTone.of(node))
        ZStack {
            if node.kind == .outside {
                Circle()
                    .strokeBorder(Palette.text3, style: StrokeStyle(lineWidth: 1.4, dash: [3, 3]))
                    .background(Circle().fill(Palette.muted))
            } else {
                Circle()
                    .fill(FlockTints.fill(node.kind, tint: tint).gradient)
            }
            Image(systemName: FlockTints.symbol(node.kind))
                .font(.system(size: size * 0.44, weight: .semibold))
                .foregroundStyle(FlockTints.ink(node.kind))
            if node.status == .running || node.status == .queued {
                FlockSpinner(color: tone, size: size + 7, period: node.background || node.status == .queued ? 2.4 : 1.1, still: reduceMotion || !animated)
            } else if node.status == .waiting {
                FlockPulse(color: tone, size: size + 7, still: reduceMotion || !animated)
            }
            badge(tone: tone)
                .offset(x: size * 0.36, y: size * 0.36)
        }
        .frame(width: size, height: size)
    }

    @ViewBuilder
    private func badge(tone: Color) -> some View {
        let side: CGFloat = max(9, size * 0.34)
        switch node.status {
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: side, weight: .bold))
                .symbolRenderingMode(.palette)
                .foregroundStyle(Color.white, Palette.quiet)
                .background(Circle().fill(Palette.cell).padding(-1.5))
        case .failed, .stopped:
            Image(systemName: node.status == .failed ? "xmark.circle.fill" : "stop.circle.fill")
                .font(.system(size: side, weight: .bold))
                .symbolRenderingMode(.palette)
                .foregroundStyle(Color.white, node.status == .failed ? Palette.urgent : Palette.quiet)
                .background(Circle().fill(Palette.cell).padding(-1.5))
        default:
            Circle()
                .fill(tone)
                .frame(width: side * 0.8, height: side * 0.8)
                .padding(1.8)
                .background(Circle().fill(Palette.cell))
        }
    }
}

struct FlockSpinner: View {
    let color: Color
    let size: CGFloat
    let period: Double
    let still: Bool
    @State private var turned: Bool = false

    var body: some View {
        Circle()
            .trim(from: 0, to: still ? 1 : 0.3)
            .stroke(color, style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(turned ? 360 : 0))
            .onAppear {
                guard !still else { return }
                withAnimation(.linear(duration: period).repeatForever(autoreverses: false)) {
                    turned = true
                }
            }
    }
}

struct FlockPulse: View {
    let color: Color
    let size: CGFloat
    let still: Bool
    @State private var out: Bool = false

    var body: some View {
        Circle()
            .stroke(color, lineWidth: 2.2)
            .frame(width: size, height: size)
            .scaleEffect(out ? 1.14 : 1)
            .opacity(out ? 0.35 : 1)
            .onAppear {
                guard !still else { return }
                withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) {
                    out = true
                }
            }
    }
}

struct FlockNodeCard: View {
    let node: FlockNode
    let tint: Color
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if node.isBird {
                    AgentAvatar(agentId: node.agentId, name: node.title, size: 40)
                } else {
                    FlockIcon(node: node, tint: tint, size: 34, animated: false)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(node.title.isEmpty ? FlockText.kind(node.kind) : node.title)
                        .font(.crew(.headline))
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(FlockText.kind(node.kind))
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                }
            }
            Text(FlockText.state(node, now: now))
                .font(.crew(.subheadline).weight(.semibold))
                .foregroundStyle(FlockTints.tone(FlockTone.of(node)))
            if let activity = node.activity {
                Text(activity)
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if node.more > 0 {
                Text(FlockText.more(node.more))
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text3)
            }
        }
        .padding(16)
        .frame(width: 320, alignment: .leading)
        .background(Palette.cell)
    }
}

struct FlockLegend: View {
    private let kinds: [FlockKind] = [.sub, .helper, .delegate, .task, .bg, .linked, .outside]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("How to read it")
                .font(.crew(.sectionHeader))
                .foregroundStyle(Palette.text2)
            Text("The birds sit in the middle; everything they started grows outward from them.")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            FlockFlow(spacing: 8, lineSpacing: 8) {
                ForEach(kinds, id: \.rawValue) { (kind: FlockKind) in
                    HStack(spacing: 6) {
                        FlockIcon(node: FlockNode(id: kind.rawValue, agentId: "", kind: kind, title: ""), tint: Palette.quiet, size: 18, animated: false)
                        Text(FlockText.kind(kind))
                            .font(.crew(.caption))
                            .foregroundStyle(Palette.text2)
                    }
                }
                chip(color: Palette.work, text: "Running")
                chip(color: Palette.refresh, text: "In the background")
                chip(color: Palette.wait, text: "Needs you")
                chip(color: Palette.accent, text: "Messages between agents", dashed: true)
                chip(color: Palette.actWeb, text: "Messages between threads", dashed: true)
                HStack(spacing: 6) {
                    Text("+2")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .foregroundStyle(Palette.text2)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(Palette.cell))
                        .overlay(Capsule().stroke(Palette.text3.opacity(0.6), lineWidth: 1))
                    Text("Finished, not shown")
                        .font(.crew(.caption))
                        .foregroundStyle(Palette.text2)
                }
            }
            Text(FlockText.hint(desk: FlockView.desk))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func chip(color: Color, text: String, dashed: Bool = false) -> some View {
        HStack(spacing: 6) {
            HStack(spacing: 0) {
                Capsule()
                    .stroke(color, style: StrokeStyle(lineWidth: 2.4, lineCap: .round, dash: dashed ? [4, 3] : []))
                    .frame(width: 18, height: 1)
                if dashed {
                    Image(systemName: "arrowtriangle.right.fill")
                        .font(.system(size: 7))
                        .foregroundStyle(color)
                }
            }
            Text(text)
                .font(.crew(.caption))
                .foregroundStyle(Palette.text2)
        }
    }
}

struct FlockFlow: Layout {
    var spacing: CGFloat
    var lineSpacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = proposal.width ?? 600
        let rows = arrange(width: width, subviews: subviews)
        let height: CGFloat = rows.reduce(0) { $0 + $1.height } + lineSpacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y: CGFloat = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x: CGFloat = bounds.minX
            for index in row.items {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: .unspecified)
                x += size.width + spacing
            }
            y += row.height + lineSpacing
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [(items: [Int], height: CGFloat)] {
        var rows: [(items: [Int], height: CGFloat)] = []
        var items: [Int] = []
        var x: CGFloat = 0
        var height: CGFloat = 0
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if !items.isEmpty && x + size.width > width {
                rows.append((items, height))
                items = []
                x = 0
                height = 0
            }
            items.append(index)
            x += size.width + spacing
            height = max(height, size.height)
        }
        if !items.isEmpty { rows.append((items, height)) }
        return rows
    }
}
