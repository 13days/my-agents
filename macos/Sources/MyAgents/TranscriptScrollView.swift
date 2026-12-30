import SwiftUI

/// Let AppKit own the wheel sequence, including its momentum and elastic edges.
/// None of the three responsive scrolling surfaces overrides scrollWheel.
private final class TranscriptDocument: NSView {
    override var isFlipped: Bool { true }
    override var isOpaque: Bool { canvas.alphaComponent == 1 }
    override var wantsUpdateLayer: Bool { true }
    var canvas = NSColor.windowBackgroundColor {
        didSet { needsDisplay = true }
    }
    override func updateLayer() {
        layer?.isOpaque = isOpaque
        layer?.backgroundColor = canvas.cgColor
    }
}

struct TranscriptRow {
    let id: String
    let estimate: CGFloat
    let position: Int?
    let message: ReadingPosition.Message?
    let snapshot: Snapshot?
    let content: () -> AnyView

    // Only immutable history rows may use the fast path. Streaming output and
    // pagination controls are always updated, even if their identity is stable.
    struct Snapshot: Equatable {
        let generation: UUID
        let text: String
        let latest: Bool
        let highlighted: Bool
    }

    init<V: View>(id: String, estimate: CGFloat, position: Int? = nil, snapshot: Snapshot? = nil,
                  message: ReadingPosition.Message? = nil,
                  @ViewBuilder content: @escaping () -> V) {
        self.id = id
        self.estimate = estimate
        self.snapshot = snapshot
        self.position = position
        self.message = message
        self.content = { AnyView(content()) }
    }
}

struct EarlierPage {
    let source: ThreadState
    let loading: Bool
    let before: Int
    let load: @MainActor () async -> Void
}

struct TranscriptScrollView: NSViewRepresentable {
    let viewport: TranscriptViewport
    let column: ChatColumn
    let style: ChatStyle
    let rows: [TranscriptRow]
    var earlier: EarlierPage? = nil

    func makeCoordinator() -> TranscriptViewport { viewport }

    func makeNSView(context: Context) -> NSScrollView {
        let scroller = NSScrollView()
        scroller.drawsBackground = !style.transparent
        scroller.hasVerticalScroller = true
        scroller.scrollerStyle = .overlay
        scroller.horizontalScrollElasticity = .none
        scroller.automaticallyAdjustsContentInsets = false
        scroller.wantsLayer = true
        let document = TranscriptDocument()
        document.wantsLayer = true
        document.layerContentsRedrawPolicy = .onSetNeedsDisplay
        scroller.documentView = document
        viewport.attach(scroller)
        return scroller
    }

    func updateNSView(_ view: NSScrollView, context: Context) {
        if let document = view.documentView as? TranscriptDocument {
            let canvas = NSColor(style.pane)
            if document.canvas != canvas {
                document.canvas = canvas
                view.backgroundColor = canvas
                view.drawsBackground = !style.transparent
            }
        }
        viewport.update(rows, column: column, style: style, earlier: earlier)
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: TranscriptViewport) {
        coordinator.detach()
    }
}

@MainActor final class TranscriptViewport: NSObject, ObservableObject, HistoryRefreshGate {
    @Published var index = Int.max
    private weak var clip: NSClipView?
    @Published private(set) var showJump = false
    private var intent = ScrollIntent()
    private var moving = false
    private var lastMotion: TimeInterval = 0
    private var settleTask: Task<Void, Never>?
    private var deferredRefresh = false
    private var pendingRead: (@MainActor () -> Void)?
    private var inset: CGFloat = 0

    var scrolling: Bool { moving || ProcessInfo.processInfo.systemUptime - lastMotion < 0.12 }
    func movedSince(_ date: Date) -> Bool {
        moving || ProcessInfo.processInfo.systemUptime - lastMotion < Date().timeIntervalSince(date)
    }

    private var queued = false
    private var layingOut = false
    private var jump: (id: String, anchor: UnitPoint, saved: ReadingPosition?, topInset: CGFloat)?
    private var rows: [TranscriptRow] = []
    private var offsets: [CGFloat] = []
    private var views: [String: NSHostingView<AnyView>] = [:]
    private var rendered: [String: TranscriptRow.Snapshot] = [:]
    private var disclosures: [String: TurnDisclosure] = [:]

    func disclosure(for id: String) -> TurnDisclosure {
        if let state = disclosures[id] { return state }
        let state = TurnDisclosure()
        disclosures[id] = state
        return state
    }

    private var heights: [String: CGFloat] = [:]
    private var style = ChatStyle(dark: false)
    private var column = ChatColumn(viewport: 0, limit: 0)
    private var warmTask: Task<Void,Never>?
    private var warmNext = false
    private var lastMarker: TimeInterval = 0
    private var dirty = false
    private var remeasure = Set<String>()
    private var lastViewport = CGSize.zero
    private var earlier: EarlierPage?
    private var requestedBefore: Int?
    private var pageTask: Task<Void, Never>?
    private var prepended: (id: String, y: CGFloat)?

    func attach(_ view: NSScrollView) {
        clip = view.contentView
        view.contentView.postsBoundsChangedNotifications = true
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(moved), name: NSView.boundsDidChangeNotification, object: clip)
        center.addObserver(self, selector: #selector(started), name: NSScrollView.willStartLiveScrollNotification, object: view)
        center.addObserver(self, selector: #selector(ended), name: NSScrollView.didEndLiveScrollNotification, object: view)
    }

    func detach() {
        NotificationCenter.default.removeObserver(self)
        warmTask?.cancel()
        warmTask = nil
        settleTask?.cancel()
        settleTask = nil
        pendingRead = nil
        deferredRefresh = false
        inset = 0
        pageTask?.cancel()
        pageTask = nil
        earlier = nil
        prepended = nil
        requestedBefore = nil
        clip = nil
        views.removeAll()
        rendered.removeAll()
        disclosures.removeAll()
        remeasure.removeAll()
        rows.removeAll()
        heights.removeAll()
        offsets.removeAll()
        jump = nil
        moving = false
    }

    func update(_ rows: [TranscriptRow], column: ChatColumn, style: ChatStyle, earlier: EarlierPage?) {
        if self.style != style || column.transcriptWidth != self.column.transcriptWidth {
            heights.removeAll()
            rendered.removeAll()
        }
        self.column = column
        self.style = style
        // A page can arrive while the finger is moving. Keep the row now
        // on screen and the offset within it, not the one at request time.
        if let first = self.rows.first, rows.first?.id != first.id, jump == nil,
           !intent.following, let clip, offsets.count == self.rows.count + 1,
           rows.contains(where: { $0.id == first.id }) {
            let old = rowAt(clip.bounds.minY)
            prepended = (self.rows[old].id, offsets[old])
        }
        if self.earlier?.source !== earlier?.source || self.earlier?.before != earlier?.before {
            requestedBefore = nil
        }
        self.earlier = earlier
        self.rows = rows
        dirty = true
        schedule()
    }

    func readingPosition() -> ReadingPosition? {
        if let jump { return jump.saved }
        guard !intent.following || rows.last?.id == "later",
              let clip, !rows.isEmpty, offsets.count == rows.count + 1 else { return nil }
        let top = max(0,clip.bounds.minY)
        // Prefer the next row when only the gap below a message is visible.
        let i = rowAt(top + 16)
        let row = rows[i]
        guard let message = row.message else { return nil }
        return ReadingPosition(message:message, offset:top - offsets[i], width:column.transcriptWidth,
                               height:heights[row.id] ?? row.estimate, disclosure:disclosures[row.id])
    }

    func scrollTo(_ id: String, anchor: UnitPoint, saved: ReadingPosition? = nil, topInset: CGFloat = 0) {
        if let disclosure = saved?.disclosure { disclosures[id] = disclosure }
        jump = (id, anchor, saved, topInset)
        schedule()
    }

    @objc private func started() {
        moving = true
        warmTask?.cancel()
        warmTask = nil
        jump = nil
    }

    @objc private func ended() {
        moving = false
        lastMotion = ProcessInfo.processInfo.systemUptime
        settleAfterMotion()
    }

    @objc private func moved() {
        guard !layingOut, let clip, let doc = clip.documentView else { return }
        if lastViewport == clip.bounds.size {
            lastMotion = ProcessInfo.processInfo.systemUptime
        }
        intent.observe(top: clip.bounds.minY, height: doc.frame.height, viewport: clip.bounds.height)
        schedule()
    }

    func deferRefresh(_ resume: @escaping @MainActor () -> Void) -> Bool {
        guard scrolling else { return false }
        pendingRead = resume
        settleAfterMotion()
        return true
    }

    // The end of the finger phase may be followed by inertial wheel events.
    // Wait for both phases to finish before settling deferred geometry.
    private func settleAfterMotion() {
        guard settleTask == nil else { return }
        settleTask = Task { @MainActor [weak self] in
            repeat {
                do { try await Task.sleep(for: .milliseconds(125)) } catch { return }
            } while self?.scrolling == true
            self?.settleTask = nil
            if self?.deferredRefresh == true {
                self?.dirty = true
                self?.deferredRefresh = false
            }
            self?.schedule()
            let read = self?.pendingRead
            self?.pendingRead = nil
            read?()
        }
    }

    private func schedule() {
        guard !queued else { return }
        queued = true
        DispatchQueue.main.async { [weak self] in self?.layout() }
    }

    private func content(_ row: TranscriptRow) -> AnyView {
        let id = row.id
        return AnyView(row.content()
            .environment(\.chatStyle, style)
            .environment(\.colorScheme, style.dark ? .dark : .light)
            .foregroundStyle(style.ink)
            .tint(style.accent)
            .frame(width: column.transcriptWidth)
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak self] height in
                guard let self, let view = self.views[id], abs(view.frame.height - ceil(height)) > 0.5 else { return }
                self.remeasure.insert(id)
                self.schedule()
            })
    }

    private func measure(_ row: TranscriptRow, in doc: NSView) -> Bool {
        let fresh = views[row.id] == nil
        let host: NSHostingView<AnyView>
        if let view = views[row.id] {
            let refresh = dirty && (row.snapshot == nil || rendered[row.id] != row.snapshot)
            // A background poll gives historical rows new generations. Keep
            // already visible text steady through the gesture. New pages,
            // selected rows, and live deltas remain immediately renderable.
            if refresh, scrolling, jump == nil, let old = rendered[row.id], let new = row.snapshot,
               old.generation != new.generation, old.text == new.text,
               old.highlighted == new.highlighted, old.latest == new.latest {
                deferredRefresh = true
                settleAfterMotion()
                return false
            }
            guard refresh || remeasure.contains(row.id) else { return false }
            host = view
            if refresh { host.rootView = content(row) }
        } else {
            host = NSHostingView(rootView: content(row))
            host.sizingOptions = [.intrinsicContentSize]
            host.wantsLayer = true
            host.layerContentsRedrawPolicy = .onSetNeedsDisplay
            doc.addSubview(host)
            views[row.id] = host
        }
        rendered[row.id] = row.snapshot
        let h = max(1, ceil(host.fittingSize.height))
        let changed = heights[row.id] != h
        heights[row.id] = h
        return fresh || changed
    }

    private func calculateOffsets() {
        offsets = [40 + inset]
        for row in rows { offsets.append(offsets.last! + (heights[row.id] ?? row.estimate) + 16) }
    }

    private func rowAt(_ y: CGFloat) -> Int {
        var a = 0, b = rows.count
        while a + 1 < b {
            let m = (a + b) / 2
            if offsets[m] <= y { a = m } else { b = m }
        }
        return a
    }

    // Between gestures, fill the nearby cache one row at a time. Keep it
    // bounded in points as well as row count for replies with very tall tables.
    private func prepareNext() {
        guard warmTask == nil, !scrolling else { return }
        warmTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
            guard let self else { return }
            self.warmTask = nil
            if !self.scrolling {
                self.warmNext = true
                self.schedule()
            }
        }
    }

    private func loadNearTop(_ clip: NSClipView, height: CGFloat) {
        guard let request = earlier, !rows.isEmpty, jump == nil else { return }
        let threshold = max(480, clip.bounds.height * 1.25)
        if clip.bounds.minY > threshold {
            requestedBefore = nil
            return
        }
        guard !intent.following || height <= clip.bounds.height + 1,
              pageTask == nil, requestedBefore != request.before, !request.loading, !request.source.loading else { return }
        requestedBefore = request.before
        pageTask = Task { @MainActor [weak self] in
            defer { self?.pageTask = nil; self?.schedule() }
            guard !Task.isCancelled, request.source.before == request.before,
                  self?.earlier?.source === request.source else { return }
            await request.load()
        }
    }

    private func layout() {
        queued = false
        guard let clip, let doc = clip.documentView, clip.bounds.height > 0, column.transcriptWidth > 0 else { return }
        layingOut = true
        defer { layingOut = false }
        let bounds = clip.bounds
        if dirty || offsets.isEmpty { calculateOffsets() }
        let retained = prepended.flatMap { point in rows.firstIndex(where: { $0.id == point.id }) }
        let anchor = retained ?? rowAt(bounds.minY)
        let oldTop = retained == nil ? offsets[anchor] : (prepended?.y ?? offsets[anchor])
        let distance = bounds.minY - oldTop
        prepended = nil
        let target = jump.flatMap { request in rows.firstIndex(where: { $0.id == request.id }) }
        if let jump { intent.following = jump.id == "last" }
        let stick = intent.following && (!moving || jump != nil)
        func top() -> CGFloat {
            if let target, let jump {
                if let position = jump.saved {
                    let height = offsets[target+1] - offsets[target] - 16
                    let rescale = position.offset > 0 && position.width != column.transcriptWidth
                    let y = rescale ? position.offset * height / max(1,position.height) : position.offset
                    return offsets[target] + min(y,max(0,height-1))
                }
                return offsets[target] - jump.topInset + (offsets[target + 1] - offsets[target] - 16 - bounds.height) * jump.anchor.y
            }
            if stick { return max(0, offsets.last! + 16 - bounds.height) }
            return offsets[anchor] + distance
        }
        let buffer = max(1100, bounds.height * 2)
        let y = top()
        var lo = rowAt(y - buffer)
        var hi = min(rows.count, rowAt(y + bounds.height + buffer) + 1)
        let limit = bounds.height * 5
        while lo > 0 && views[rows[lo-1].id] != nil && y - offsets[lo] < limit && hi - lo < 30 { lo -= 1 }
        while hi < rows.count && views[rows[hi].id] != nil && offsets[hi] - y < limit && hi - lo < 30 { hi += 1 }
        let earlier = lo > 0 && y - offsets[lo] < limit
        let later = hi < rows.count && offsets[hi] - y < limit
        if hi - lo < 30 && (earlier || later) && !scrolling {
            if warmNext {
                if earlier && (!later || y - offsets[lo] < offsets[hi] - y) { lo -= 1 }
                else { hi += 1 }
            }
            prepareNext()
        }
        warmNext = false
        let canDefer = retained == nil && jump == nil && scrolling && !stick && lo > 0 && lastViewport == bounds.size
            && bounds.minY > buffer
        var changed = dirty || lastViewport != bounds.size || !remeasure.isEmpty || (inset != 0 && !canDefer)
        for row in rows[lo..<hi] {
            if measure(row, in: doc) { changed = true }
        }
        if changed {
            calculateOffsets()
            // Measurements above the reader must not write to the clip view
            // in mid-gesture. Borrow the difference from the unrendered prefix.
            // When the prefix is about to appear (or scrolling ends), return it
            // while keeping the same message at the same on-screen coordinate.
            let adjusted = canDefer ? inset + oldTop - offsets[anchor] : 0
            if adjusted != inset {
                inset = adjusted
                calculateOffsets()
                if inset != 0 { settleAfterMotion() }
            }
            let total = max(bounds.height, offsets.last! + 16)
            let size = NSSize(width: bounds.width, height: total)
            if doc.frame.size != size { doc.setFrameSize(size) }
            for i in lo..<hi {
                let row = rows[i]
                if let host = views[row.id] {
                    let frame = CGRect(x: column.transcriptLeading, y: offsets[i], width: column.transcriptWidth,
                                       height: heights[row.id] ?? row.estimate)
                    if host.frame != frame { host.frame = frame }
                }
            }
            let keep = Set(rows[lo..<hi].map(\.id))
            for (id, view) in views where !keep.contains(id) {
                view.removeFromSuperview()
                views[id] = nil
                rendered[id] = nil
            }
            dirty = false
            remeasure.removeAll()
            lastViewport = bounds.size
            // Newly measured rows can be shorter than estimated. Replenish
            // the buffer without waiting for another event from the reader.
            if (lo > 0 && top() < offsets[lo] + bounds.height) ||
                (hi < rows.count && top() + 2 * bounds.height > offsets[hi]) {
                schedule()
            }
        }
        if changed || jump != nil {
            let offset = min(max(0, top()), max(0, doc.frame.height - bounds.height))
            if (jump != nil || stick || abs(oldTop - offsets[anchor]) > 0.5) && abs(offset - bounds.minY) > 0.5 {
                clip.scroll(to: NSPoint(x: 0, y: offset))
                clip.enclosingScrollView?.reflectScrolledClipView(clip)
            }
            intent.observe(top: clip.bounds.minY, height: doc.frame.height, viewport: bounds.height)
            if target != nil || jump?.id == "last" { jump = nil }
        }
        loadNearTop(clip, height: doc.frame.height)
        if showJump != intent.showJump { showJump = intent.showJump }
        // Only the two overlays observe these changes.
        guard !rows.isEmpty else { return }
        let marker = rowAt(clip.bounds.minY + bounds.height * 0.12)
        let position = intent.following ? Int.max : rows[marker].position ?? 0
        if position != index {
            let now = ProcessInfo.processInfo.systemUptime
            if !scrolling || now - lastMarker > 0.08 {
                index = position
                lastMarker = now
            }
            if scrolling { settleAfterMotion() }
        }
    }
}
