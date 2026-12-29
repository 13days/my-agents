import SwiftUI

/// Run under a logged-in macOS WindowServer. The views stay offscreen and
/// talk only to an unused loopback port. No panel, account or model is used.
@main struct WindowChecks {
    @MainActor static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        checkRing(running: false)
        checkRing(running: true)
        checkTableText()
        checkWideViewport()
        checkScroll()
        checkExpansion()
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

    @MainActor static func reader(_ view: NSView) -> NativeMarkdownTable.Reader? {
        if let text = view as? NativeMarkdownTable.Reader { return text }
        return view.subviews.lazy.compactMap { reader($0) }.first
    }

    @MainActor static func checkTableText() {
        let source = "| 名称 | 说明 | 值 |\n|---|:---:|---:|\n| 链接 | [文档](https://example.com) | 8 |\n| 换行 | 文字<br>第二行 | |"
        guard case let .table(table) = MarkdownBlock.parse(source).first else { fatalError("Missing table") }
        let grid = NativeMarkdownTable(table: table, widths: [100,220,100], style: ChatStyle(dark: true))
        let window = mount(grid.frame(width:420),width:420,height:220)
        defer { window.orderOut(nil) }
        let text = reader(window.contentView!)!
        let data = text.attributedString()
        let link = (data.string as NSString).range(of:"文档")
        precondition(text.isSelectable && !text.isEditable && link.location != NSNotFound)
        precondition(data.attribute(.link, at:link.location, effectiveRange:nil) as? URL == URL(string:"https://example.com"))
        precondition(!NativeMarkdownTable.Reader.allowed(URL(string:"file:///tmp")!))
        precondition(data.string.contains("文字\u{2028}第二行"))
        let last = data.attribute(.paragraphStyle, at:data.length-1, effectiveRange:nil) as! NSParagraphStyle
        let cell = last.textBlocks.first as! NSTextTableBlock
        precondition(last.alignment == .right && cell.startingColumn == 2 && cell.startingRow == 2)
        text.setSelectedRange(link)
        precondition(text.selectedRange() == link)
        precondition(text.measured > 80 && text.measured <= 220)
    }

    @MainActor static func checkWideViewport() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = ThreadState(SessionRow(Record(["key":"test-full-width"])))
        store.selected = chat
        let table = "| 文件 | 状态 | 结果 |\n| --- | --- | ---: |\n" +
            (1...7).map { "| File\($0).swift | 已通过 | \($0) |" }.joined(separator:"\n")
        chat.history = (0..<6).map { i in
            let user = i.isMultiple(of:2)
            return ChatMessage(Record(["role":user ? "user":"assistant",
                "text":user ? "检查 \(i)" : Array(repeating:table,count:3).joined(separator:"\n\n")]),index:i)
        }
        let view = Transcript(store:store,chat:chat,column:ChatColumn(viewport:1440,limit:960))
        let window = mount(view,width:1440,height:936)
        defer { window.orderOut(nil) }
        func scrollers(_ view: NSView) -> [NSScrollView] {
            let children = view.subviews.flatMap { scrollers($0) }
            if let scroll = view as? NSScrollView { return [scroll] + children }
            return children
        }
        let initial = scrollers(window.contentView!)
        print("Wide viewport with fitting tables, scroll views:",initial.count)
        precondition(initial.count == 1, "Fitting tables must not install nested scrolling containers")
        let scroll = initial[0], clip = scroll.contentView
        for view in [scroll as NSView, clip, scroll.documentView!] {
            print("Scroll layer", type(of:view), type(of:view).isCompatibleWithResponsiveScrolling)
            precondition(type(of:view).isCompatibleWithResponsiveScrolling,
                         "Transcript must allow native responsive scrolling")
        }
        let height = scroll.documentView!.bounds.height
        precondition(height > 2 * clip.bounds.height)
        let start = clip.bounds.minY
        for _ in 0..<64 {
            clip.scroll(to:CGPoint(x:0,y:clip.bounds.minY - 30))
            scroll.reflectScrolledClipView(clip)
            settle(0.003)
        }
        settle(0.1)
        precondition(abs(start - clip.bounds.minY - 1920) <= 1, "A scroll step jumped when a reply became visible")
        // An offscreen window has no physical wheel target. Observe the
        // original event reaching the chat clip, without posting global input.
        final class WheelObserver: NSResponder {
            var received: NSEvent?
            override func scrollWheel(with event: NSEvent) { received = event }
        }
        let wheel = CGEvent(scrollWheelEvent2Source:nil, units:.pixel, wheelCount:1, wheel1:60, wheel2:0, wheel3:0)!
        let event = NSEvent(cgEvent:wheel)!
        let target = WheelObserver()
        let previous = clip.nextResponder
        clip.nextResponder = target
        reader(window.contentView!)!.scrollWheel(with:event)
        clip.nextResponder = previous
        precondition(target.received === event, "The table swallowed a vertical wheel event")
        let wide = "| " + Array(repeating:"列",count:14).joined(separator:" | ") + " |\n| " +
            Array(repeating:"---",count:14).joined(separator:" | ") + " |\n| 1 |"
        chat.history[3].text = wide
        settle(0.25)
        let overflowing = scrollers(window.contentView!)
        precondition(overflowing.contains { ($0.documentView?.bounds.width ?? 0) > $0.contentView.bounds.width + 1 },
                     "Overflowing tables still require horizontal scrolling")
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
        let extent = end()
        var sizeChanges = 0
        let center = NotificationCenter.default
        center.post(name:NSScrollView.willStartLiveScrollNotification, object:scroll)
        var times: [Double] = []
        for _ in 0..<120 {
            let start = ProcessInfo.processInfo.systemUptime
            move(clip.bounds.minY-37)
            if abs(end() - extent) > 1 { sizeChanges += 1 }
            times.append((ProcessInfo.processInfo.systemUptime - start)*1000)
        }
        // Timing includes run-loop waits and varies by host. Gate only on behavior.
        print("120 scroll steps, p95 \(times.sorted()[113].formatted()) ms")
        print("Static history extent", extent, end(), "steps at a changed extent", sizeChanges)
        precondition(sizeChanges == 0, "Scrolling through static history changed the document extent")
        center.post(name:NSScrollView.didEndLiveScrollNotification, object:scroll)
        // AppKit may continue sending momentum after the finger is lifted.
        for delta in [32,29,24,19,15,12,9,7,5,3,2,1] {
            let next = clip.bounds.minY - CGFloat(delta)
            move(next)
            precondition(abs(clip.bounds.minY - next) <= 0.5, "Momentum was overwritten by a delayed scroll")
        }
        let doc = scroll.documentView!
        let visible = doc.subviews.first { $0.frame.intersects(clip.bounds) }!
        let visualOffset = visible.frame.minY - clip.bounds.minY
        settle(0.35)
        precondition(abs(visible.frame.minY - clip.bounds.minY - visualOffset) <= 1,
                     "Settling the measured heights moved the reader")
        precondition(doc.subviews.count < chat.history.count / 2, "Offscreen rows should be reused or retired")
        // Check both ends, after dropping and remounting the corresponding views.
        move(0)
        settle(0.3)
        precondition(doc.subviews.contains { abs($0.frame.minY - 40) < 1 && $0.frame.height > 1 })
        chat.jumpToReply = "history-100"
        settle(0.4)
        precondition(doc.subviews.contains { abs($0.frame.midY - clip.bounds.midY) <= 1 })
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

    @MainActor static func checkExpansion() {
        let viewport = TranscriptViewport()
        let item = ChatMessage(Record(["role":"assistant", "text":"完成",
                                       "tools":[["name":"Bash","state":"done","id":"tool"]]]),index:0)
        let state = viewport.disclosure(for:item.id)
        let row = TranscriptRow(id:item.id, estimate:80) {
            TurnProcess(item:item, turn:item.presentation(engine:"claude",live:false), live:false,
                        fetching:false, fetch:{}, disclosure:state)
        }
        let rows = [row] + (1...90).map { i in
            TranscriptRow(id:"history-\(i)", estimate:90) {
                Text("占位 \(i)").frame(height:90)
            }
        }
        let view = TranscriptScrollView(viewport:viewport,
                                        column:ChatColumn(viewport:850,limit:960),style:ChatStyle(dark:true),rows:rows)
        let window = mount(view,width:850,height:600)
        defer { window.orderOut(nil) }
        func find(_ v: NSView) -> NSScrollView? {
            if let scroll = v as? NSScrollView { return scroll }
            return v.subviews.lazy.compactMap { find($0) }.first
        }
        let scroll = find(window.contentView!)!
        let doc = scroll.documentView!
        func firstRow() -> NSView { doc.subviews.first { $0.frame.minY == 40 }! }
        viewport.scrollTo(item.id,anchor:.top)
        settle(0.2)
        let original = firstRow().frame.height
        state.expanded = true
        state.openRuns.insert("tool")
        settle(0.2)
        let expanded = firstRow().frame.height
        print("Disclosure height", original, expanded)
        precondition(expanded > original, "Expanding tool details did not reflow the transcript")
        viewport.scrollTo("last",anchor:.bottom)
        settle(0.25)
        precondition(!doc.subviews.contains { $0.frame.minY == 40 })
        viewport.scrollTo(item.id,anchor:.top)
        settle(0.2)
        precondition(firstRow().frame.height == expanded && viewport.disclosure(for:item.id).openRuns.contains("tool"))
        state.expanded = false
        settle(0.2)
        precondition(firstRow().frame.height == original)
    }
}
