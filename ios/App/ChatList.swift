import SwiftUI
import UIKit
import CrewKit

struct ChatListInput {
    var agentId: String
    var rows: [ChatRow]
    var flashId: Int?
    var actions: ChatActions
    var active: Bool
    var opening: Int
    var searching: Bool = false
    var find: ChatListFind? = nil
    var focus: ChatFocus? = nil
    var history: Int? = nil
    var top: CGFloat = 0
    var bottom: CGFloat = 0
    var beside: CGFloat = 0
    var barInset: CGFloat = 0
}

@MainActor
final class ChatListHandle {
    weak var controller: ChatListController?

    var untouched: Bool { controller?.untouched ?? true }

    func toBottom() {
        controller?.toBottom()
    }

    func jump(to id: String) -> Bool {
        controller?.jump(to: id) ?? false
    }

    func step(_ side: ChatHistorySide) -> Bool {
        controller?.step(side) ?? false
    }
}

struct ChatList: View {
    let input: ChatListInput
    let handle: ChatListHandle
    let onFollow: (Bool) -> Void
    let onUnseen: (Int) -> Void
    let onPage: (ChatHistorySide) -> Void
    let onSettled: () -> Void
    let onUnmarked: (Int) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router: MacRouter?
    #endif

    var body: some View {
        GeometryReader { (proxy: GeometryProxy) in
            ChatListHost(input: placed(proxy.safeAreaInsets), handle: handle, model: model, router: rowRouter, openURL: openURL, onFollow: onFollow, onUnseen: onUnseen, onPage: onPage, onSettled: onSettled, onUnmarked: onUnmarked)
                .ignoresSafeArea(.all, edges: .vertical)
        }
    }

    private var rowRouter: ChatRowRouter? {
        #if targetEnvironment(macCatalyst)
        return router
        #else
        return nil
        #endif
    }

    private func placed(_ insets: EdgeInsets) -> ChatListInput {
        var next: ChatListInput = input
        next.top = insets.top
        next.bottom = insets.bottom
        #if targetEnvironment(macCatalyst)
        let files: Bool = router?.filesShown == true
        next.beside = files ? 0 : MacWidth.page
        next.barInset = input.active && router?.pageSettled == true && !files ? MacWidth.page : 0
        #endif
        return next
    }
}

#if targetEnvironment(macCatalyst)
typealias ChatRowRouter = MacRouter
#else
final class ChatRowRouter {}
#endif

struct ChatListHost: UIViewControllerRepresentable {
    let input: ChatListInput
    let handle: ChatListHandle
    let model: CrewModel
    let router: ChatRowRouter?
    let openURL: OpenURLAction
    let onFollow: (Bool) -> Void
    let onUnseen: (Int) -> Void
    let onPage: (ChatHistorySide) -> Void
    let onSettled: () -> Void
    let onUnmarked: (Int) -> Void

    func makeUIViewController(context: Context) -> ChatListController {
        ChatListController(model: model, router: router)
    }

    func updateUIViewController(_ controller: ChatListController, context: Context) {
        handle.controller = controller
        controller.links.openURL = openURL
        controller.onFollow = onFollow
        controller.onUnseen = onUnseen
        controller.onPage = onPage
        controller.onSettled = onSettled
        controller.onUnmarked = onUnmarked
        controller.take(input)
    }

    static func dismantleUIViewController(_ controller: ChatListController, coordinator: ()) {
        controller.close()
    }
}

@MainActor
final class ChatRowLinks {
    var openURL: OpenURLAction?

    var action: OpenURLAction {
        OpenURLAction { [weak self] (url: URL) -> OpenURLAction.Result in
            guard let openURL = self?.openURL else { return .systemAction }
            openURL(url)
            return .handled
        }
    }
}

@MainActor
final class ChatRowHold {
    private(set) var count: Int = 0

    func begin() {
        count += 1
    }

    func end() {
        count -= 1
    }
}

private struct ChatRowHoldKey: EnvironmentKey {
    static let defaultValue: ChatRowHold? = nil
}

extension EnvironmentValues {
    var chatRowHold: ChatRowHold? {
        get { self[ChatRowHoldKey.self] }
        set { self[ChatRowHoldKey.self] = newValue }
    }
}

struct ChatRowSurroundings: Equatable {
    var width: CGFloat = 0
    var beside: CGFloat = 0

    var bubbleCap: CGFloat? {
        BubbleWidth.cap(chatWidth: Double(width), gutter: Double(Spacing.gutter), sideInset: Double(Spacing.bubbleSideInset), beside: Double(beside)).map { CGFloat($0) }
    }

    var cardCap: CGFloat? {
        BubbleWidth.card(chatWidth: Double(width), sideInset: Double(Metrics.cardSideInset), beside: Double(beside)).map { CGFloat($0) }
    }

    var room: CGFloat? {
        width > 0 ? max(width - beside, 0) : nil
    }

    var textWidth: Double {
        let cap: CGFloat = bubbleCap ?? width
        return Double(max(80, min(cap, width - 2 * Spacing.gutter - Spacing.bubbleSideInset) - 24))
    }
}

struct ChatRowLook: Equatable {
    var row: ChatRow
    var flashed: Bool
    var find: ChatFind?
    var actions: ChatActions
    var surroundings: ChatRowSurroundings
}

struct ChatRowRoot: View {
    let look: ChatRowLook
    let model: CrewModel
    let router: ChatRowRouter?
    let links: OpenURLAction
    let hold: ChatRowHold
    let onHeight: (CGFloat) -> Void

    var body: some View {
        TopPinned {
            ChatRowView(row: look.row, flashed: look.flashed, actions: look.actions)
                .onGeometryChange(for: CGFloat.self) { (proxy: GeometryProxy) -> CGFloat in
                    proxy.size.height
                } action: { (height: CGFloat) in
                    onHeight(height)
                }
        }
        .font(.body)
        .foregroundStyle(Palette.text)
        .tint(Palette.accent)
        .environment(model)
        .environment(\.openURL, links)
        .environment(\.chatRowHold, hold)
        .environment(\.chatFind, look.find)
        #if targetEnvironment(macCatalyst)
        .environment(router)
        .environment(\.macBubbleCap, look.surroundings.bubbleCap)
        .environment(\.macCardCap, look.surroundings.cardCap)
        .environment(\.macBeside, look.surroundings.room)
        #endif
    }
}

struct TopPinned: Layout {
    static let measuring: CGFloat = 1_000_000

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let row = subviews.first else { return .zero }
        let natural: CGSize = row.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        let width: CGFloat = proposal.width ?? natural.width
        guard let height = proposal.height, height < TopPinned.measuring else {
            return CGSize(width: width, height: natural.height)
        }
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

struct ChatRowView: View {
    let row: ChatRow
    let flashed: Bool
    let actions: ChatActions

    var body: some View {
        switch row {
        case .intro:
            ChatIntro(agentId: actions.agentId, agentName: actions.agentName)
        case .unread:
            UnreadDividerRow()
                .padding(.top, 14)
                .padding(.bottom, 4)
        case .item(let item, let layout, let tick):
            TimelineRowView(item: item, layout: layout, tick: tick, flashed: flashed, actions: actions)
                .equatable()
                .padding(.horizontal, TimelineRowView.sideInset(item))
                .padding(.top, TimelineRowView.gap(item, layout: layout))
        case .loading(let side, let stuck):
            ChatLoadingRow(stuck: stuck) {
                actions.onLoad(side)
            }
        }
    }
}

final class ChatListScrollView: UIScrollView {
    var onLayout: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        onLayout?()
    }
}

final class ChatListController: UIViewController, UIScrollViewDelegate {
    static let margin: Double = 300
    static let kept: Int = 90
    static let opens: CFTimeInterval = 0.6
    static let unfold: TimeInterval = 0.25
    static let ahead: Double = 2
    static let clear: Double = 28

    private final class Host {
        let controller: UIHostingController<ChatRowRoot>
        let hold: ChatRowHold
        var look: ChatRowLook
        var mounted: Bool = false

        init(controller: UIHostingController<ChatRowRoot>, hold: ChatRowHold, look: ChatRowLook) {
            self.controller = controller
            self.hold = hold
            self.look = look
        }
    }

    private struct Mark {
        let view: UIView
        let rect: CGRect
        let part: ClosedRange<Double>
    }

    private struct Rest: Equatable {
        let history: Int
        let searching: Bool
    }

    private final class Ticker {
        weak var owner: ChatListController?

        init(_ owner: ChatListController) {
            self.owner = owner
        }

        @MainActor @objc func tick(_ link: CADisplayLink) {
            guard let owner else {
                link.invalidate()
                return
            }
            owner.tick(link)
        }
    }

    let links: ChatRowLinks = ChatRowLinks()
    var onFollow: ((Bool) -> Void)?
    var onUnseen: ((Int) -> Void)?
    var onPage: ((ChatHistorySide) -> Void)?
    var onSettled: (() -> Void)?
    var onUnmarked: ((Int) -> Void)?
    private(set) var untouched: Bool = true

    private let model: CrewModel
    private let router: ChatRowRouter?
    private let list: ChatListScrollView = ChatListScrollView()
    private let content: UIView = UIView()
    private var scroll: ChatScroll = ChatScroll()
    private var coming: ChatListInput?
    private var shown: ChatListInput?
    private var hosts: [String: Host] = [:]
    private var leaving: [Host] = []
    private var grown: [String: Double] = [:]
    private var surroundings: ChatRowSurroundings = ChatRowSurroundings()
    private var applied: CGFloat = 0
    private var openedAt: CFTimeInterval?
    private var arranging: Bool = false
    private var unfolding: Bool = false
    private var followed: Bool?
    private var steady: [ChatScroll.Place]?
    private var sought: Int = 0
    private var rested: Rest?
    private var link: CADisplayLink?
    private var lastTick: CFTimeInterval = 0
    private var watching: Bool = false
    private var opened: Bool = false

    init(model: CrewModel, router: ChatRowRouter?) {
        self.model = model
        self.router = router
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        list.backgroundColor = .clear
        list.contentInsetAdjustmentBehavior = .never
        list.automaticallyAdjustsScrollIndicatorInsets = false
        list.alwaysBounceVertical = true
        list.keyboardDismissMode = .interactive
        list.delegate = self
        list.frame = view.bounds
        list.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        content.backgroundColor = .clear
        list.addSubview(content)
        view.addSubview(list)
        list.onLayout = { [weak self] in
            self?.laidOut()
        }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (owner: ChatListController, _: UITraitCollection) in
            owner.scroll.forgetAll()
            owner.list.setNeedsLayout()
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        rest()
    }

    func take(_ input: ChatListInput) {
        coming = input
        if !input.active {
            rest()
        }
        viewIfLoaded?.accessibilityElementsHidden = !input.active
        list.setNeedsLayout()
    }

    func close() {
        stopLink()
        list.onLayout = nil
    }

    func toBottom() {
        guard opened else { return }
        let sight: [ChatScroll.Place] = scroll.sight
        halt()
        scroll.follow()
        untouched = false
        arrange(from: sight)
        glide()
    }

    func jump(to id: String) -> Bool {
        guard opened, scroll.index(of: id) != nil else { return false }
        let sight: [ChatScroll.Place] = scroll.sight
        halt()
        busy {
            var moved: ChatScroll = scroll
            moved.center(id) { (index: Int) -> Double in measure(index) }
            scroll = moved
        }
        untouched = false
        arrange(from: sight)
        glide()
        return true
    }

    func step(_ side: ChatHistorySide) -> Bool {
        guard opened, let current = shown?.find?.current else { return false }
        let id: String = ChatDay.messageId(current)
        guard let index = scroll.index(of: id), hosts[id]?.mounted == true else { return false }
        let from: Double = scroll.offset - scroll.slide + scroll.top - scroll.rowTop(index)
        let to: Double = from + scroll.visibleHeight
        guard to > 0, from < scroll.rowHeight(index) else { return false }
        let marks: [Mark] = self.marks(id)
        let next: Mark? = side == .older ? marks.last { $0.part.lowerBound < from - 0.5 } : marks.first { $0.part.upperBound > to + 0.5 }
        guard let next else { return false }
        let sight: [ChatScroll.Place] = scroll.sight
        halt()
        uncover(next)
        scroll.reveal(id, next.part)
        untouched = false
        arrange(from: sight)
        glide()
        return true
    }

    private func seek(_ focus: ChatFocus, from sight: [ChatScroll.Place]) -> [ChatScroll.Place] {
        let id: String = ChatDay.messageId(focus.id)
        guard let index = scroll.index(of: id) else { return sight }
        sought = focus.serial
        untouched = false
        halt()
        var marks: [Mark] = []
        busy {
            let height: Double = measure(index)
            scroll.learn(id, height: height)
            if let host = hosts[id] {
                host.controller.view.frame = frame(index)
                marks = self.marks(id)
            }
        }
        let mark: Mark? = focus.side == .older ? marks.last : marks.first
        if let mark {
            uncover(mark)
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.seekAgain(focus)
            }
        }
        let part: ClosedRange<Double> = mark?.part ?? 0...min(scroll.rowHeight(index), scroll.visibleHeight / 2)
        scroll.hold()
        guard !scroll.shows(id, part, margin: ChatListController.clear) else { return sight }
        let before: Double = scroll.offset
        scroll.reveal(id, part)
        return abs(scroll.offset - before) <= ChatScroll.travel * scroll.height ? sight : []
    }

    private func seekAgain(_ focus: ChatFocus) {
        guard opened, active, shown?.focus == focus else { return }
        let id: String = ChatDay.messageId(focus.id)
        let marks: [Mark] = self.marks(id)
        guard let mark = focus.side == .older ? marks.last : marks.first else {
            onUnmarked?(focus.id)
            return
        }
        uncover(mark)
        guard !scroll.shows(id, mark.part, margin: ChatListController.clear) else { return }
        let sight: [ChatScroll.Place] = scroll.sight
        scroll.reveal(id, mark.part)
        arrange(from: sight)
        glide()
    }

    private func marks(_ id: String) -> [Mark] {
        guard let host = hosts[id], host.mounted, let root = host.controller.view else { return [] }
        root.layoutIfNeeded()
        var found: [Mark] = []
        var views: [UIView] = [root]
        while let view = views.popLast() {
            if let marked = view as? ChatMarked {
                for rect in marked.markRects {
                    let place: CGRect = marked.convert(rect, to: root)
                    found.append(Mark(view: marked, rect: rect, part: Double(place.minY)...Double(place.maxY)))
                }
            }
            views.append(contentsOf: view.subviews)
        }
        return found.sorted { $0.part.lowerBound < $1.part.lowerBound }
    }

    private func uncover(_ mark: Mark) {
        var view: UIView? = mark.view.superview
        while let current = view, current !== list {
            if let box = current as? UIScrollView {
                box.scrollRectToVisible(mark.view.convert(mark.rect, to: box).insetBy(dx: -12, dy: 0), animated: false)
            }
            view = current.superview
        }
    }

    private func page() {
        guard opened, active, let shown, let history = shown.history, !scroll.sliding else { return }
        for side in [ChatHistorySide.older, ChatHistorySide.newer] {
            guard let index = scroll.index(of: ChatRow.loadingId(side)) else { continue }
            let away: Double = scroll.rowTop(index) - scroll.offset
            guard away > -ChatListController.ahead * scroll.height, away < (1 + ChatListController.ahead) * scroll.height else { continue }
            DispatchQueue.main.async { [weak self] in
                self?.onPage?(side)
            }
        }
        let rest: Rest? = scroll.following ? Rest(history: history, searching: shown.searching) : nil
        guard rested != rest else { return }
        rested = rest
        guard rest != nil else { return }
        DispatchQueue.main.async { [weak self] in
            self?.onSettled?()
        }
    }

    private var active: Bool { (coming ?? shown)?.active == true }

    private var fingerDown: Bool {
        #if targetEnvironment(macCatalyst)
        return false
        #else
        return list.isTracking
        #endif
    }

    private var pixel: Double {
        1 / Double(max(1, traitCollection.displayScale))
    }

    private func laidOut() {
        guard !arranging, active else { return }
        let size: CGSize = list.bounds.size
        guard size.width > 0, size.height > 0 else { return }
        let resized: Bool = Double(size.height) != scroll.height || size.width != surroundings.width
        if opened, !resized, abs(list.contentOffset.y - applied) > 0.01 {
            moved()
        }
        let sight: [ChatScroll.Place] = scroll.sight
        let fresh: Bool = absorb(size: size, sight: sight)
        let changed: Bool = absorbHeights()
        var from: [ChatScroll.Place] = fresh || resized || !opened ? [] : steady ?? sight
        steady = nil
        if let focus = shown?.focus, focus.serial != sought {
            from = seek(focus, from: from)
        }
        arrange(from: from, margin: fresh ? ChatScroll.near : ChatListController.margin)
        if fresh {
            opened = true
            widen()
        }
        if fresh || resized || changed || scroll.sliding {
            watch()
        }
        glide()
    }

    private func moved() {
        scroll.scrolled(to: Double(list.contentOffset.y))
        stopLink()
        untouched = false
        watch()
    }

    private func absorb(size: CGSize, sight: [ChatScroll.Place]) -> Bool {
        guard let input = coming ?? shown else { return false }
        let old: ChatListInput? = shown
        shown = input
        coming = nil
        let around: ChatRowSurroundings = ChatRowSurroundings(width: size.width, beside: input.beside)
        if around != surroundings {
            surroundings = around
            scroll.forgetAll()
            #if targetEnvironment(macCatalyst)
            MacPaneDiag.shared.list(input.agentId, content: Double(size.width), width: Double(size.width))
            #endif
        }
        bars(input)
        if old?.searching == true, !input.searching {
            scroll.release()
        }
        let arrival: ChatArrival? = replace(input.rows, old: old, sight: sight)
        let inset: Bool = Double(input.top) != scroll.top || Double(input.bottom) != scroll.bottom
        let jumped: Bool = abs(Double(input.bottom) - scroll.bottom) > 120
        scroll.resize(height: Double(size.height), top: Double(input.top), bottom: Double(input.bottom))
        let now: CFTimeInterval = CACurrentMediaTime()
        let reopened: Bool = !opened || old?.active != true || old?.opening != input.opening
        if reopened {
            openedAt = now
            untouched = true
            followed = nil
            rested = nil
        }
        if let focus = input.focus, focus.serial != sought {
            untouched = false
        }
        let settling: Bool = untouched && arrival?.mine != true && (openedAt.map { now - $0 < ChatListController.opens } ?? false)
        if reopened || settling {
            halt()
            scroll.open(at: input.rows.first(where: \.isUnreadLine)?.id)
            return true
        }
        if let arrival, arrival.mine {
            halt()
            scroll.follow()
        } else if inset, !fingerDown, showFocus() {
            halt()
        } else if scroll.following, !fingerDown {
            if arrival != nil || inset {
                halt()
                scroll.follow(pace: jumped ? ChatScroll.keyboardPace : ChatScroll.messagePace)
            }
        } else if let arrival, arrival.theirs > 0, !scroll.following {
            let count: Int = arrival.theirs
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.scroll.atBottom else { return }
                self.onUnseen?(count)
            }
        }
        if inset, fingerDown {
            scroll.scrolled(to: Double(list.contentOffset.y))
        }
        return false
    }

    private func replace(_ rows: [ChatRow], old: ChatListInput?, sight: [ChatScroll.Place]) -> ChatArrival? {
        if let old, old.rows == rows { return nil }
        var before: [String: ChatRow] = [:]
        for row in old?.rows ?? [] {
            before[row.id] = row
        }
        let width: Double = surroundings.textWidth
        if let old, old.history != shown?.history {
            var after: [String: ChatRow] = [:]
            for row in rows where row.message != nil {
                after[row.id] = row
            }
            steady = sight.filter { (place: ChatScroll.Place) -> Bool in
                guard case .row(let id, _) = place, let row = after[id] else { return false }
                return before[id] == row
            }
        }
        scroll.replace(rows.map { (row: ChatRow) -> ChatScroll.Row in
            ChatScroll.Row(id: row.id, estimate: before[row.id] == nil ? row.guess(width: width) : 0)
        }, holding: steady ?? sight, anchored: steady?.isEmpty == false)
        for row in rows {
            if let last = before.removeValue(forKey: row.id), last != row {
                scroll.forget(row.id)
            }
        }
        for id in before.keys {
            drop(id)
        }
        return ChatArrival.between((old?.rows ?? []).compactMap(\.item), rows.compactMap(\.item))
    }

    private func absorbHeights() -> Bool {
        guard !grown.isEmpty else { return false }
        for (id, height) in grown {
            scroll.learn(id, height: height)
        }
        grown = [:]
        unfolding = !UIAccessibility.isReduceMotionEnabled
        if scroll.following, !fingerDown {
            scroll.follow()
        }
        return true
    }

    private func grew(_ id: String, _ height: CGFloat) {
        guard let index = scroll.index(of: id), scroll.isKnown(index), hosts[id]?.mounted == true else { return }
        let next: Double = rounded(height)
        guard abs(scroll.rowHeight(index) - next) > 0.01 else {
            grown[id] = nil
            return
        }
        grown[id] = next
        list.setNeedsLayout()
    }

    private func rounded(_ height: CGFloat) -> Double {
        (Double(height) / pixel - 0.01).rounded(.up) * pixel
    }

    private func busy(_ work: () -> Void) {
        let outer: Bool = arranging
        arranging = true
        work()
        arranging = outer
    }

    private func arrange(from sight: [ChatScroll.Place] = [], margin: Double = ChatListController.margin) {
        guard !arranging else { return }
        busy {
            var moved: ChatScroll = scroll
            let range: Range<Int> = moved.settle(margin: margin, spare: 1, from: sight) { (index: Int) -> Double in
                measure(index)
            }
            scroll = moved
            mount(range)
            commit()
        }
        page()
        let following: Bool = scroll.atBottom
        guard followed != following else { return }
        followed = following
        DispatchQueue.main.async { [weak self] in
            guard let self, self.followed == following else { return }
            self.onFollow?(following)
        }
    }

    private func commit() {
        let inset: UIEdgeInsets = UIEdgeInsets(top: CGFloat(scroll.topInset), left: 0, bottom: CGFloat(scroll.bottom), right: 0)
        if list.contentInset != inset {
            list.contentInset = inset
        }
        let size: CGSize = CGSize(width: surroundings.width, height: CGFloat(scroll.contentHeight))
        if list.contentSize != size {
            list.contentSize = size
            content.frame = CGRect(origin: .zero, size: size)
        }
        let y: CGFloat = CGFloat(scroll.offset)
        if abs(list.contentOffset.y - y) > CGFloat(pixel) / 2 {
            list.contentOffset = CGPoint(x: 0, y: y)
        }
        applied = list.contentOffset.y
    }

    private func bars(_ input: ChatListInput) {
        let inset: UIEdgeInsets = UIEdgeInsets(top: input.top, left: 0, bottom: input.bottom, right: input.barInset)
        if list.verticalScrollIndicatorInsets != inset {
            list.verticalScrollIndicatorInsets = inset
        }
    }

    private func look(_ index: Int) -> ChatRowLook? {
        guard let shown, shown.rows.indices.contains(index) else { return nil }
        let row: ChatRow = shown.rows[index]
        let flashed: Bool = shown.flashId.map { ChatDay.messageId($0) == row.id } ?? false
        let find: ChatFind? = row.message.flatMap { shown.find?.mark($0.id) }
        return ChatRowLook(row: row, flashed: flashed, find: find, actions: shown.actions, surroundings: surroundings)
    }

    private func root(_ look: ChatRowLook, hold: ChatRowHold) -> ChatRowRoot {
        let id: String = look.row.id
        return ChatRowRoot(look: look, model: model, router: router, links: links.action, hold: hold, onHeight: { [weak self] (height: CGFloat) in
            self?.grew(id, height)
        })
    }

    private func host(_ index: Int) -> Host? {
        guard let look = look(index) else { return nil }
        if let host = hosts[look.row.id] {
            if host.look != look {
                host.look = look
                host.controller.rootView = root(look, hold: host.hold)
            }
            return host
        }
        let hold: ChatRowHold = ChatRowHold()
        let controller: UIHostingController<ChatRowRoot> = UIHostingController(rootView: root(look, hold: hold))
        controller.safeAreaRegions = []
        controller.view.backgroundColor = .clear
        #if targetEnvironment(macCatalyst)
        HitTestGuard.cover(host: controller.view)
        #endif
        let host: Host = Host(controller: controller, hold: hold, look: look)
        hosts[look.row.id] = host
        return host
    }

    private func measure(_ index: Int) -> Double {
        guard let host = host(index) else { return 0 }
        attach(host, at: index)
        let size: CGSize = host.controller.sizeThatFits(in: CGSize(width: surroundings.width, height: TopPinned.measuring))
        return rounded(size.height)
    }

    private func attach(_ host: Host, at index: Int) {
        guard !host.mounted else { return }
        host.mounted = true
        addChild(host.controller)
        guard let view = host.controller.view else { return }
        view.frame = frame(index)
        var place: Int = 0
        for other in hosts.values where other !== host && other.mounted {
            if let at = scroll.index(of: other.look.row.id), at < index {
                place += 1
            }
        }
        content.insertSubview(view, at: min(place, content.subviews.count))
        host.controller.didMove(toParent: self)
    }

    private func frame(_ index: Int) -> CGRect {
        CGRect(x: 0, y: CGFloat(scroll.rowTop(index)), width: surroundings.width, height: CGFloat(scroll.rowHeight(index)))
    }

    private func detach(_ host: Host) {
        guard host.mounted else { return }
        host.mounted = false
        host.controller.willMove(toParent: nil)
        host.controller.view.removeFromSuperview()
        host.controller.removeFromParent()
    }

    private func drop(_ id: String) {
        grown[id] = nil
        guard let host = hosts.removeValue(forKey: id) else { return }
        if host.mounted, presentedViewController != nil {
            host.controller.view.isHidden = true
            leaving.append(host)
        } else {
            detach(host)
        }
    }

    private func mount(_ range: Range<Int>) {
        let still: Bool = unfolding && !scroll.sliding && abs(scroll.offset - Double(applied)) < pixel
        unfolding = false
        var moves: [(view: UIView, frame: CGRect)] = []
        for index in range {
            guard let host = host(index) else { continue }
            attach(host, at: index)
        }
        let presenting: Bool = presentedViewController != nil
        if !presenting, !leaving.isEmpty {
            leaving.forEach(detach)
            leaving = []
        }
        var spare: [(id: String, away: Int)] = []
        for (id, host) in hosts {
            guard let index = scroll.index(of: id) else { continue }
            if !range.contains(index), !presenting, !stays(host) {
                detach(host)
                spare.append((id, index < range.lowerBound ? range.lowerBound - index : index - range.upperBound))
            }
            guard host.mounted, let view = host.controller.view else { continue }
            if !range.contains(index) {
                _ = self.host(index)
            }
            let frame: CGRect = self.frame(index)
            if view.frame == frame { continue }
            if still, view.frame.size == frame.size {
                moves.append((view, frame))
            } else {
                view.frame = frame
            }
        }
        if !moves.isEmpty {
            UIView.animate(withDuration: ChatListController.unfold, delay: 0, options: [.curveEaseOut, .allowUserInteraction, .beginFromCurrentState]) {
                for move in moves {
                    move.view.frame = move.frame
                }
            }
        }
        guard spare.count > ChatListController.kept else { return }
        for item in spare.sorted(by: { $0.away > $1.away }).prefix(spare.count - ChatListController.kept) {
            drop(item.id)
        }
    }

    private func stays(_ host: Host) -> Bool {
        if host.hold.count > 0 { return true }
        if case .item(.message(let message), _, _) = host.look.row, message.question?.isOpen == true || message.secret?.status == .pending {
            return true
        }
        guard let selected = CrewTextView.active, selected.selectedRange.length > 0 else { return false }
        return selected.isDescendant(of: host.controller.view)
    }

    private func widen() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            guard let self, self.opened, self.active else { return }
            self.list.setNeedsLayout()
        }
    }

    private func showFocus() -> Bool {
        for host in hosts.values where host.mounted {
            guard let view = host.controller.view, let field = view.firstResponderInside, !(field is CrewTextView), let index = scroll.index(of: host.look.row.id) else { continue }
            let frame: CGRect = field.convert(field.bounds, to: view).offsetBy(dx: 0, dy: CGFloat(scroll.rowTop(index)))
            let from: Double = scroll.following ? scroll.bottomOffset : scroll.offset
            let under: Double = Double(frame.maxY) + 16 - (from + scroll.height - scroll.bottom)
            let over: Double = from + scroll.top - (Double(frame.minY) - 16)
            guard under > 0 || over > 0 else { return false }
            let next: Double = under > 0 ? from + under : from - over
            scroll.show(host.look.row.id, below: scroll.rowTop(index) - next - scroll.top)
            return true
        }
        return false
    }

    private func halt() {
        guard list.isDecelerating else { return }
        busy {
            list.setContentOffset(list.contentOffset, animated: false)
        }
    }

    private func glide() {
        guard scroll.sliding else {
            stopLink()
            return
        }
        guard list.window != nil, UIApplication.shared.applicationState != .background else {
            scroll.stop()
            arrange()
            return
        }
        guard link == nil else { return }
        let next: CADisplayLink = CADisplayLink(target: Ticker(self), selector: #selector(Ticker.tick(_:)))
        next.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        next.add(to: .main, forMode: .common)
        link = next
        lastTick = 0
    }

    private func tick(_ link: CADisplayLink) {
        let now: CFTimeInterval = link.targetTimestamp
        let step: CFTimeInterval = lastTick > 0 ? now - lastTick : link.duration
        lastTick = now
        scroll.tick(max(0, step))
        arrange()
        if !scroll.sliding {
            stopLink()
            watch()
        }
    }

    private func stopLink() {
        link?.invalidate()
        link = nil
    }

    private func rest() {
        stopLink()
        guard scroll.sliding else { return }
        scroll.stop()
        list.setNeedsLayout()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        stopLink()
        guard scroll.sliding else { return }
        scroll.scrolled(to: Double(list.contentOffset.y))
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        guard opened, scroll.count > 0 else { return false }
        let sight: [ChatScroll.Place] = scroll.sight
        halt()
        scroll.show(scroll.id(at: 0))
        untouched = false
        arrange(from: sight)
        glide()
        return false
    }

    private func watch() {
        guard !watching else { return }
        watching = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self else { return }
            self.watching = false
            self.check()
        }
    }

    private func check() {
        guard active, opened, !scroll.sliding, scroll.count > 0, list.window != nil, let shown else { return }
        let seen: CGRect = CGRect(x: 0, y: list.contentOffset.y + shown.top, width: list.bounds.width, height: max(1, list.bounds.height - shown.top - shown.bottom))
        let rows: [Host] = hosts.values.filter { (host: Host) -> Bool in
            host.mounted && host.controller.view.window != nil && host.controller.view.frame.intersects(seen)
        }
        let line: Bool = rows.contains { $0.look.row.isUnreadLine }
        let newest: Bool = abs(list.contentOffset.y - CGFloat(scroll.bottomOffset)) < 2
        let problem: String
        if rows.isEmpty {
            problem = "empty"
        } else if untouched, !newest, !line {
            problem = "opened away from the newest message"
        } else {
            return
        }
        AppHealth.shared.log("chat-list", "\(problem) · chat \(shown.agentId) · rows \(scroll.count) · mounted \(hosts.values.filter(\.mounted).count) · offset \(Int(list.contentOffset.y)) of \(Int(scroll.bottomOffset)) · content \(Int(list.contentSize.height)) · view \(Int(list.bounds.width))x\(Int(list.bounds.height)) · insets \(Int(shown.top)) \(Int(shown.bottom)) · \(scroll.place)", dedupe: true)
    }
}

private extension UIView {
    var firstResponderInside: UIView? {
        if isFirstResponder { return self }
        for view in subviews {
            if let found = view.firstResponderInside { return found }
        }
        return nil
    }
}
