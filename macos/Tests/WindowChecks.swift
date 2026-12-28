import SwiftUI

/// Run under a logged-in macOS WindowServer. The views stay offscreen and
/// talk only to an unused loopback port. No panel, account or model is used.
@main struct WindowChecks {
    @MainActor static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        checkRing(running: false)
        checkRing(running: true)
        checkScroll()
    }

    @MainActor static func mount<V: View>(_ view: V, width: CGFloat, height: CGFloat) -> NSWindow {
        let window = NSWindow(contentRect: CGRect(x:-5000,y:-5000,width:width,height:height),
                              styleMask:.borderless, backing:.buffered, defer:false)
        window.contentView = NSHostingView(rootView:view.frame(width:width,height:height))
        window.orderBack(nil)
        settle(0.45)
        return window
    }

    static func settle(_ seconds: Double) {
        RunLoop.main.run(until:Date().addingTimeInterval(seconds))
    }

    @MainActor static func checkRing(running: Bool) {
        let row = SessionRow(Record(["key":"test-row","name":"示例任务","running":running]))
        let view = LibraryRow(row:row,engine:.claude,selected:false) {}
        let window = mount(view,width:272,height:54)
        defer { window.orderOut(nil) }
        let host = window.contentView!
        func snapshot() -> Data {
            let rect = CGRect(x:238,y:0,width:34,height:30)
            let rep = host.bitmapImageRepForCachingDisplay(in:rect)!
            host.cacheDisplay(in:rect,to:rep)
            return rep.representation(using:.png,properties:[:])!
        }
        let before = snapshot()
        settle(0.29)
        precondition((before != snapshot()) == (running && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion), "Only a running task should animate")
    }

    @MainActor static func checkScroll() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = ThreadState(SessionRow(Record(["key":"test-run","running":true])))
        store.selected = chat
        chat.sending = true
        chat.history = (0..<200).map { i in
            let prose = String(repeating:"参考本次提交的测试结论，正在确认构建分支和文件列表。\n", count:i%6+2)
            let text = "**检查结果 \(i)**\n\n各项检查都已完成，当前构建正常。\n\n\(prose)\n\n| 文件 | 状态 |\n| --- | --- |\n| Tests.swift | 通过 |"
            let user = i.isMultiple(of:2)
            return ChatMessage(Record(["role":user ? "user":"assistant", "text":user ? "检查 \(i)" : text,
                                       "timestamp":"2026-12-28T11:10:21Z"]), index:i)
        }
        let view = Transcript(store:store,chat:chat,column:ChatColumn(viewport:920,limit:960))
        let window = mount(view,width:920,height:660)
        defer { window.orderOut(nil) }
        func find(_ view: NSView) -> NSScrollView? {
            if let scroll = view as? NSScrollView, scroll.bounds.height > 500 { return scroll }
            return view.subviews.compactMap { find($0) }.first
        }
        let scroll = find(window.contentView!)!
        let clip = scroll.contentView
        func end() -> CGFloat { scroll.documentView!.bounds.height - clip.bounds.height }
        func move(_ y: CGFloat) {
            clip.scroll(to:CGPoint(x:0,y:y))
            scroll.reflectScrolledClipView(clip)
            settle(0.003)
        }
        precondition(end() > 10000 && abs(end() - clip.bounds.minY) <= 4)
        var times: [Double] = []
        for _ in 0..<120 {
            let start = ProcessInfo.processInfo.systemUptime
            move(clip.bounds.minY-37)
            times.append((ProcessInfo.processInfo.systemUptime - start)*1000)
        }
        // Timing includes run-loop waits and varies by host. Gate only on behavior.
        print("120 scroll steps, p95 \(times.sorted()[113].formatted()) ms")
        move(end())
        settle(0.3)
        move(end()-32)
        settle(0.12)
        let prior = clip.bounds.minY
        precondition(end() - prior > 4, "Upward scroll was undone")
        for _ in 0..<6 {
            chat.history[199].text += "\n新增内容"
            settle(0.045)
        }
        settle(0.2)
        precondition(abs(clip.bounds.minY-prior) <= 1, "New tokens moved a detached reader")
        move(end())
        settle(0.1)
        chat.history[199].text += "\n新增内容\n新增内容\n新增内容"
        settle(0.4)
        precondition(abs(end() - clip.bounds.minY) <= 4, "Returning to bottom did not resume following")
        print("Verified running ring, reading position and resumed following")
    }
}
