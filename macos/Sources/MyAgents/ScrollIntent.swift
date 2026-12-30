import SwiftUI

// Retire the views of distant replies without losing their expansion state.
@Observable final class TurnDisclosure {
    var expanded = false
    var openRuns: Set<String> = []
    var openCalls: Set<String> = []
    var openGroups: Set<ReplyWork.Kind> = []
    var openWork: Set<String> = []
    var summaryVisibility: [String:Bool] = [:]

    func collapse() {
        expanded = false
        openRuns.removeAll()
        openCalls.removeAll()
        summaryVisibility.removeAll()
    }
}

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

/// Saved on navigation only. Keep no transcript, hosting view or tool output.
struct ReadingPosition {
    struct Message {
        let index: Int
        let user: Bool
        let timestamp: String

        func matches(_ item: ChatMessage) -> Bool {
            user == item.user && (timestamp.isEmpty || item.rawTimestamp == timestamp)
        }
    }

    let message: Message
    let offset: CGFloat
    let width: CGFloat
    let height: CGFloat
    let disclosure: TurnDisclosure?
}

/// One coalesced, read-only refresh may wait for a gesture to finish.
@MainActor protocol HistoryRefreshGate: AnyObject {
    func deferRefresh(_ resume: @escaping @MainActor () -> Void) -> Bool
    func readingPosition() -> ReadingPosition?
}
