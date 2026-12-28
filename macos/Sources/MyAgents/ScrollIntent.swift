import SwiftUI

/// A reader moving a single line up should be left alone. A jump button is
/// useful only further away. Content growth and viewport resizes aren't input.
struct ScrollIntent {
    var following = true
    private(set) var distance: CGFloat = 0
    var showJump: Bool { !following && distance > 48 }
    private(set) var sizeChanged = false
    private var last: (top: CGFloat, height: CGFloat, viewport: CGFloat)?

    mutating func observe(top: CGFloat, height: CGFloat, viewport: CGFloat) {
        let previousDistance = distance
        distance = max(0, height - viewport - top)
        defer { last = (top,height,viewport) }
        sizeChanged = last?.height != height || last?.viewport != viewport
        guard let last, !sizeChanged else { return }
        if top < last.top && distance > 4 { following = false }
        if top > last.top && distance <= 4 && distance <= previousDistance { following = true }
    }
}

/// Observe the native clip view without consuming wheel events or changing
/// momentum. Only transitions (not every pixel) cross into SwiftUI state.
struct ScrollObserver: NSViewRepresentable {
    @Binding var following: Bool
    @Binding var showJump: Bool

    func makeNSView(context: Context) -> Observer { Observer() }
    func updateNSView(_ view: Observer, context: Context) {
        view.parent = self
        view.attach()
    }
    static func dismantleNSView(_ view: Observer, coordinator: ()) { view.detach() }

    final class Observer: NSView {
        var parent: ScrollObserver?
        private weak var clip: NSClipView?
        private var intent = ScrollIntent()
        private var pending = false
        private var tail: Task<Void,Never>?
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window == nil { detach() } else { attach() }
        }
        func detach() {
            NotificationCenter.default.removeObserver(self)
            tail?.cancel()
            tail = nil
            clip = nil
        }
        func attach() {
            guard let next = enclosingScrollView?.contentView, clip !== next else { return }
            detach()
            clip = next
            next.postsBoundsChangedNotifications = true
            NotificationCenter.default.addObserver(self, selector:#selector(moved), name:NSView.boundsDidChangeNotification, object:next)
            if let doc = next.documentView {
                doc.postsFrameChangedNotifications = true
                NotificationCenter.default.addObserver(self, selector:#selector(moved), name:NSView.frameDidChangeNotification, object:doc)
            }
            moved()
        }
        @objc private func moved() {
            guard let clip, let doc = clip.documentView, let parent else { return }
            // SwiftUI can also detach explicitly for a navigation jump.
            if !pending { intent.following = parent.following }
            intent.observe(top:clip.bounds.minY, height:doc.bounds.height, viewport:clip.bounds.height)
            if !intent.following {
                tail?.cancel()
                tail = nil
            } else if intent.sizeChanged && intent.distance > 1 && tail == nil {
                // Never enqueue a SwiftUI scrollTo for an estimated height change.
                // A later reader gesture must be able to cancel this update.
                tail = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for:.milliseconds(16)) } catch { return }
                    guard let self else { return }
                    self.tail = nil
                    guard self.intent.following, self.parent?.following == true,
                          let clip = self.clip, let doc = clip.documentView else { return }
                    let end = max(0,doc.bounds.height - clip.bounds.height)
                    if end - clip.bounds.minY > 1 {
                        clip.scroll(to:CGPoint(x:clip.bounds.minX,y:end))
                        clip.enclosingScrollView?.reflectScrolledClipView(clip)
                    }
                }
            }
            guard !pending, intent.following != parent.following || intent.showJump != parent.showJump else { return }
            pending = true
            DispatchQueue.main.async { [weak self] in
                guard let self, let parent = self.parent else { return }
                self.pending = false
                guard self.clip != nil else { return }
                if parent.following != self.intent.following { parent.following = self.intent.following }
                if parent.showJump != self.intent.showJump { parent.showJump = self.intent.showJump }
            }
        }
    }
}
