import SwiftUI
import UIKit
import CrewKit

struct FlockView: View {
    let openChat: (String) -> Void
    @Environment(CrewModel.self) private var model
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                TimelineView(.everyMinute) { context in
                    content(width: proxy.size.width, now: context.date)
                }
            }
            .scrollIndicators(.automatic)
        }
        .background(Palette.canvas.ignoresSafeArea())
        .navigationTitle(FlockText.title)
        .navigationBarTitleDisplayMode(.large)
        .toolbar(.visible, for: .navigationBar)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .onAppear {
            model.watchTree(true)
        }
        .onDisappear {
            model.watchTree(false)
        }
        .accessibilityIdentifier("flock")
    }

    private var metrics: FlockMetrics {
        #if targetEnvironment(macCatalyst)
        var metrics = FlockMetrics.desk
        #else
        var metrics = FlockMetrics.phone
        #endif
        let s = Double(min(max(scale, 0.85), 1.6))
        metrics.row *= s
        metrics.birdRow *= s
        metrics.avatar *= s
        metrics.icon *= s
        metrics.firstIndent *= s
        metrics.indent *= s
        metrics.moreRow *= s
        metrics.emptyRow *= s
        return metrics
    }

    @ViewBuilder
    private func content(width: CGFloat, now: Date) -> some View {
        let metrics: FlockMetrics = self.metrics
        VStack(alignment: .leading, spacing: 14) {
            if let tree = model.state.tree {
                let layout: FlockLayout = FlockLayout.make(tree: tree, order: model.state.agents.map(\.id), width: Double(width), metrics: metrics, now: now)
                Text(FlockText.summary(layout.counts))
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .padding(.horizontal, CGFloat(metrics.outer) + 4)
                    .accessibilityIdentifier("flock.summary")
                FlockCanvas(layout: layout, metrics: metrics, now: now, openChat: openChat)
                    .frame(width: width, height: CGFloat(layout.size.height), alignment: .topLeading)
                FlockLegend()
                    .padding(.horizontal, CGFloat(metrics.outer) + 4)
                    .padding(.bottom, 24)
            } else {
                VStack(spacing: 12) {
                    ProgressView()
                    Text(model.state.connection == .open ? FlockText.loading : "Waiting for the server…")
                        .font(.crew(.subheadline))
                        .foregroundStyle(Palette.text2)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 80)
            }
        }
        .frame(width: width, alignment: .topLeading)
    }
}

struct FlockCanvas: View {
    let layout: FlockLayout
    let metrics: FlockMetrics
    let now: Date
    let openChat: (String) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let tints: [String: Color] = FlockTints.of(layout: layout, model: model)
        let agentOf: [String: String] = Dictionary(layout.nodes.map { ($0.node.id, $0.node.agentId) }, uniquingKeysWith: { a, _ in a })
        ZStack(alignment: .topLeading) {
            ForEach(layout.cards) { (card: FlockCard) in
                RoundedRectangle(cornerRadius: Radius.section, style: .continuous)
                    .fill(Palette.cell)
                    .overlay {
                        RoundedRectangle(cornerRadius: Radius.section, style: .continuous)
                            .strokeBorder((tints[card.bird.node.agentId] ?? Palette.accent).opacity(0.18), lineWidth: 1)
                    }
                    .cardShadow()
                    .frame(width: CGFloat(card.frame.width), height: CGFloat(card.frame.height))
                    .position(x: CGFloat(card.frame.midX), y: CGFloat(card.frame.midY))
            }
            FlockWires(layout: layout, tints: tints, agentOf: agentOf, animate: !reduceMotion && scenePhase == .active && layout.animated)
            ForEach(layout.nodes) { (placement: FlockPlacement) in
                FlockNodeButton(placement: placement, metrics: metrics, tint: tints[placement.node.agentId] ?? Palette.accent, now: now, openChat: openChat)
                    .frame(width: CGFloat(placement.frame.width), height: CGFloat(placement.frame.height))
                    .position(x: CGFloat(placement.frame.midX), y: CGFloat(placement.frame.midY))
            }
            ForEach(layout.more) { (more: FlockMore) in
                Text(FlockText.more(more.count))
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text3)
                    .lineLimit(1)
                    .frame(width: CGFloat(more.frame.width), height: CGFloat(more.frame.height), alignment: .leading)
                    .position(x: CGFloat(more.frame.midX), y: CGFloat(more.frame.midY))
            }
            ForEach(layout.cards.filter { $0.empty != nil }) { (card: FlockCard) in
                if let empty = card.empty {
                    Label(FlockText.empty, systemImage: "moon.zzz")
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text3)
                        .lineLimit(1)
                        .frame(width: CGFloat(empty.width), height: CGFloat(empty.height), alignment: .leading)
                        .position(x: CGFloat(empty.midX), y: CGFloat(empty.midY))
                }
            }
        }
        .frame(width: CGFloat(layout.size.width), height: CGFloat(layout.size.height), alignment: .topLeading)
    }
}

enum FlockTints {
    @MainActor
    static func of(layout: FlockLayout, model: CrewModel) -> [String: Color] {
        var tints: [String: Color] = [:]
        let catalog: LookCatalog? = model.state.newAgent?.looks
        for card in layout.cards {
            let agentId: String = card.bird.node.agentId
            tints[agentId] = Color.hex(FlockTint.rgb(agent: model.state.agent(agentId), agentId: agentId, catalog: catalog))
        }
        return tints
    }

    static func tone(_ tone: FlockTone) -> Color {
        switch tone {
        case .work: return Palette.work
        case .background: return Palette.refresh
        case .wait: return Palette.wait
        case .quiet: return Palette.text3
        case .error: return Palette.urgent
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
}

struct FlockWires: View {
    let layout: FlockLayout
    let tints: [String: Color]
    let agentOf: [String: String]
    let animate: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !animate)) { (timeline: TimelineViewDefaultContext) in
            let phase: Double = animate ? timeline.date.timeIntervalSinceReferenceDate : 0
            Canvas { (context: inout GraphicsContext, _: CGSize) in
                for branch in layout.branches {
                    draw(branch, phase: phase, in: &context)
                }
                for route in layout.routes {
                    draw(route, phase: phase, in: &context)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func color(_ style: FlockBranchStyle, tint: Color) -> Color {
        switch style {
        case .live: return Palette.work
        case .background: return Palette.refresh
        case .waiting: return Palette.wait
        case .quiet: return tint.opacity(0.45)
        case .finished: return Palette.text3.opacity(0.35)
        }
    }

    private func stroke(_ path: Path, style: FlockBranchStyle, tint: Color, dotted: Bool, phase: Double, in context: inout GraphicsContext) {
        let base: Color = color(style, tint: tint)
        let width: CGFloat = style == .finished ? 1.4 : (style == .quiet ? 1.8 : 2.4)
        if style.flows {
            context.stroke(path, with: .color(base.opacity(0.28)), style: StrokeStyle(lineWidth: width + 1, lineCap: .round, lineJoin: .round))
            let speed: Double = style == .live ? 26 : 12
            let dash: [CGFloat] = style == .live ? [3, 8] : [2, 9]
            context.stroke(path, with: .color(base), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: dash, dashPhase: CGFloat(-phase * speed)))
        } else if style == .waiting {
            let pulse: Double = 0.55 + 0.45 * (0.5 + 0.5 * sin(phase * 3))
            context.stroke(path, with: .color(base.opacity(pulse)), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
        } else {
            context.stroke(path, with: .color(base), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: dotted ? [2, 4] : []))
        }
    }

    private func draw(_ branch: FlockBranch, phase: Double, in context: inout GraphicsContext) {
        let agentId: String = agentOf[branch.childId] ?? agentOf[String(branch.childId.dropFirst(5))] ?? ""
        let tint: Color = tints[agentId] ?? Palette.accent
        let x = CGFloat(branch.trunkX)
        let bend = CGFloat(branch.bend)
        let top = CGFloat(branch.trunkTop)
        let radius: CGFloat = min(10, max(0, bend - top))
        if bend - radius > top {
            var trunk = Path()
            trunk.move(to: CGPoint(x: x, y: top))
            trunk.addLine(to: CGPoint(x: x, y: bend - radius))
            stroke(trunk, style: branch.trunk, tint: tint, dotted: false, phase: phase, in: &context)
        }
        var twig = Path()
        twig.move(to: CGPoint(x: x, y: bend - radius))
        twig.addQuadCurve(to: CGPoint(x: x + radius, y: bend), control: CGPoint(x: x, y: bend))
        twig.addLine(to: CGPoint(x: CGFloat(branch.end.x), y: CGFloat(branch.end.y)))
        stroke(twig, style: branch.twig, tint: tint, dotted: branch.dotted, phase: phase, in: &context)
    }

    private func path(_ route: FlockRoute) -> Path {
        var path = Path()
        switch route.shape {
        case .bracket(let points):
            guard let first = points.first else { return path }
            path.move(to: point(first))
            if points.count > 2 {
                for i in 1..<(points.count - 1) {
                    path.addArc(tangent1End: point(points[i]), tangent2End: point(points[i + 1]), radius: 7)
                }
            }
            if let last = points.last { path.addLine(to: point(last)) }
        }
        return path
    }

    private func point(_ p: FlockPoint) -> CGPoint {
        CGPoint(x: CGFloat(p.x), y: CGFloat(p.y))
    }

    private func draw(_ route: FlockRoute, phase: Double, in context: inout GraphicsContext) {
        let color: Color = route.kind == FlockLink.peer ? Palette.accent : Palette.actWeb
        let line = path(route)
        context.stroke(line, with: .color(color.opacity(route.fresh ? 0.85 : 0.55)), style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round, dash: [5, 4]))
        for (end, other, arrow) in [(route.end, route.point(at: 0.97), route.forward), (route.start, route.point(at: 0.03), route.backward)] {
            let tip = point(end)
            context.fill(Path(ellipseIn: CGRect(x: tip.x - 3, y: tip.y - 3, width: 6, height: 6)), with: .color(color))
            if arrow {
                let from = point(other)
                let angle = atan2(tip.y - from.y, tip.x - from.x)
                let base = CGPoint(x: tip.x - cos(angle) * 9, y: tip.y - sin(angle) * 9)
                var head = Path()
                head.move(to: CGPoint(x: base.x + cos(angle) * 6, y: base.y + sin(angle) * 6))
                head.addLine(to: CGPoint(x: base.x - cos(angle - .pi / 2) * 4 - cos(angle) * 2, y: base.y - sin(angle - .pi / 2) * 4 - sin(angle) * 2))
                head.addLine(to: CGPoint(x: base.x + cos(angle - .pi / 2) * 4 - cos(angle) * 2, y: base.y + sin(angle - .pi / 2) * 4 - sin(angle) * 2))
                head.closeSubpath()
                context.fill(head, with: .color(color))
            }
        }
        if route.fresh {
            let cycle: Double = (phase * 0.45).truncatingRemainder(dividingBy: 1)
            var stops: [Double] = []
            if route.forward { stops.append(cycle) }
            if route.backward { stops.append(1 - cycle) }
            for t in stops {
                let p = point(route.point(at: t))
                context.fill(Path(ellipseIn: CGRect(x: p.x - 7, y: p.y - 7, width: 14, height: 14)), with: .color(color.opacity(0.22)))
                context.fill(Path(ellipseIn: CGRect(x: p.x - 3.5, y: p.y - 3.5, width: 7, height: 7)), with: .color(color))
            }
        }
        let mid = point(route.middle)
        let label = Text("\(route.count)").font(.system(size: 10, weight: .bold, design: .rounded)).foregroundColor(.white)
        let resolved = context.resolve(label)
        let size = resolved.measure(in: CGSize(width: 60, height: 20))
        let badge = CGRect(x: mid.x - max(size.width + 8, 16) / 2, y: mid.y - 8, width: max(size.width + 8, 16), height: 16)
        context.fill(Path(roundedRect: badge, cornerRadius: 8), with: .color(color))
        context.draw(resolved, at: mid, anchor: .center)
    }
}

struct FlockNodeButton: View {
    let placement: FlockPlacement
    let metrics: FlockMetrics
    let tint: Color
    let now: Date
    let openChat: (String) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL

    private var node: FlockNode { placement.node }

    var body: some View {
        Button {
            open()
        } label: {
            Group {
                if node.isBird {
                    FlockBirdRow(node: node, metrics: metrics, now: now)
                } else {
                    FlockNodeRow(node: node, metrics: metrics, tint: tint, now: now)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .contextMenu {
            if FlockLegend.desk {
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

struct FlockBirdRow: View {
    let node: FlockNode
    let metrics: FlockMetrics
    let now: Date
    @Environment(CrewModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let agent: AgentView? = model.state.agent(node.agentId)
        let name: String = agent?.name ?? node.title
        let busy: Bool = node.status == .running && !reduceMotion
        HStack(spacing: 12) {
            let avatar = AgentAvatar(agentId: node.agentId, name: name, size: CGFloat(metrics.avatar), dot: agent.map { model.state.dot(for: $0) } ?? FlockBirdRow.dot(node.status), ring: Palette.cell)
            if busy {
                avatar.modifier(FlockBob())
            } else {
                avatar
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                if let line = model.state.statusLine(agentId: node.agentId) {
                    StatusLabel(line: line, style: .tinted, role: .footnote)
                        .lineLimit(1)
                } else {
                    Text(FlockText.state(node, now: now))
                        .font(.crew(.footnote))
                        .foregroundStyle(FlockTints.tone(FlockTone.of(node)))
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if node.linkURL != nil {
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Palette.text3)
            }
        }
    }

    static func dot(_ status: FlockStatus) -> StatusDot {
        switch status {
        case .running: return .work
        case .waiting: return .wait
        case .queued: return .refresh
        case .failed: return .error
        default: return .quiet
        }
    }
}

struct FlockNodeRow: View {
    let node: FlockNode
    let metrics: FlockMetrics
    let tint: Color
    let now: Date

    var body: some View {
        HStack(spacing: 10) {
            FlockIcon(node: node, tint: tint, size: CGFloat(metrics.icon))
            VStack(alignment: .leading, spacing: 1) {
                Text(node.title.isEmpty ? FlockText.kind(node.kind) : node.title)
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                detail
                    .font(.crew(.footnote))
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .opacity(node.status.isFinished ? 0.6 : 1)
    }

    private var detail: Text {
        let state = Text(FlockText.state(node, now: now)).foregroundColor(FlockTints.tone(FlockTone.of(node)))
        guard let activity = node.activity else { return state }
        return state + Text(" · \(activity)").foregroundColor(Palette.text2)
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
                .foregroundStyle(node.kind == .outside ? Palette.text2 : Color.white)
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

struct FlockBob: ViewModifier {
    @State private var up: Bool = false

    func body(content: Content) -> some View {
        content
            .offset(y: up ? -2.5 : 0)
            .onAppear {
                withAnimation(.easeInOut(duration: 0.6).repeatForever(autoreverses: true)) {
                    up = true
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

    static var desk: Bool {
        #if targetEnvironment(macCatalyst)
        return true
        #else
        return false
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("How to read it")
                .font(.crew(.sectionHeader))
                .foregroundStyle(Palette.text2)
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
            }
            Text(FlockText.hint(desk: FlockLegend.desk))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
        .accessibilityElement(children: .combine)
    }

    private func chip(color: Color, text: String, dashed: Bool = false) -> some View {
        HStack(spacing: 6) {
            Capsule()
                .stroke(color, style: StrokeStyle(lineWidth: 2.4, lineCap: .round, dash: dashed ? [4, 3] : [3, 5]))
                .frame(width: 22, height: 1)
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
