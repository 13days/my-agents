import SwiftUI

/// Run under a logged-in macOS WindowServer. The views stay offscreen and
/// talk only to the loopback fixture. No panel, account or model is used.
@main struct WindowChecks {
    @MainActor static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        if CommandLine.arguments.contains("--shortcuts") {
            Task { @MainActor in
                await ShortcutChecks.run(port:Int(CommandLine.arguments[1])!)
                exit(0)
            }
            NSApp.run()
            return
        }
        checkClientVersion()
        checkWindowBackground()
        checkSingleSelection()
        if let arg = CommandLine.arguments.dropFirst().first, let port = Int(arg) {
            checkRunningComposer(port:port)
            checkBackgroundComposer(port:port)
            checkHistory(port:port)
            checkSwitching(port:port)
            checkInlineImage(port:port)
        }
        checkTableText()
        checkBodyLinks()
        checkWebActions()
        checkLocalLinks()
        checkReplySelection()
        checkStreamingSelection()
        checkEdgeDrag()
        checkImagePaste()
        checkRing(running: false)
        checkRing(running: true)
        checkLiveProgress()
        checkStageDisclosure()
        checkReplyWork()
        checkModelDetails()
        checkWideViewport()
        checkScroll()
        checkExpansion()
    }
    @MainActor static func checkRunningComposer(port:Int) {
        for engine in ["claude","codex"] {
            let store = Workspace(panel:Panel(endpoint:Endpoint(port:port)))
            store.ready = true; store.connected = true
            let chat = store.selected
            chat.row.engine = engine
            chat.draft = "work"; chat.begin("active")
            try! chat.bind(Record(["sessionId":"composer-"+engine,"jobId":"running"]))
            chat.draft = "add"
            let window = mount(Composer(store:store,chat:chat,stop:{ _ in preconditionFailure() }),width:720,height:280)
            defer { window.orderOut(nil) }
            guard let input = window.firstResponder as? NSTextView else { preconditionFailure() }
            let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:engine == "claude" ? [] : .control,
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                characters:"\r",charactersIgnoringModifiers:"\r",isARepeat:false,keyCode:36)!
            input.keyDown(with:event)
            for _ in 0..<50 where chat.submittingFollowup { settle(0.03) }
            precondition(chat.draft.isEmpty && chat.followups.first?.accepted == true)
            precondition(chat.stop?.message == "active" && chat.history.count == 2)
        }
        print("Verified native Return and Control-Return during streaming")
    }
    @MainActor static func checkBackgroundComposer(port:Int) {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:port)))
        store.ready = true
        store.connected = true
        let chat = store.selected
        chat.row = SessionRow(Record(["key":"watch-only","engine":"claude","running":true,"machineId":"executor"]))
        store.rows = [chat.row]
        chat.draft = "another question"
        let monitor = ReplyWork(id:"call",taskID:"monitor",kind:.monitor,title:"检查进度",state:.started,detail:"第二次检查")
        chat.monitors = ["monitor":monitor]
        let source = Record(["id":"executor","running":[chat.row.id],"backgroundOnly":[chat.row.id],
                             "backgroundWork":[["sessionId":chat.row.id,"ids":["monitor"],"joinJobId":"sample-job"]]])
        store.noteBackground([source],running:[chat.row.id])
        let window = mount(Composer(store:store,chat:chat,stop:{ _ in preconditionFailure() }),width:430,height:275)
        defer { window.orderOut(nil) }
        guard let editor = window.firstResponder as? ComposerEditor.Editor else { preconditionFailure() }
        precondition(chat.stop == nil && store.canSubmit(chat))
        let key = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],
            timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
            characters:"\r",charactersIgnoringModifiers:"\r",isARepeat:false,keyCode:36)!
        editor.keyDown(with:key)
        for _ in 0..<50 where !chat.finished { settle(0.03) }
        precondition(chat.finished && chat.error.isEmpty && chat.history.last?.text=="received")
        print("Verified Return starts a new question during a background monitor")
    }

    @MainActor static func checkWindowBackground() {
        let suite = "window-check-\(UUID().uuidString)"
        let prefs = UserDefaults(suiteName:suite)!
        defer { prefs.removePersistentDomain(forName:suite) }
        let ws = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        ws.selected.history = [ChatMessage(user:false,text:"可读文字")]
        let view = MainWindow(store:ws).defaultAppStorage(prefs).preferredColorScheme(.dark)
        let window = mount(view,width:1200,height:690)
        defer { window.orderOut(nil) }
        func transcripts(_ view:NSView) -> [NSScrollView] {
            if let scroll = view as? NSScrollView, let doc = scroll.documentView,
               String(describing:type(of:doc)).contains("TranscriptDocument") { return [scroll] }
            return view.subviews.flatMap(transcripts)
        }
        let initial = transcripts(window.contentView!)
        precondition(initial.count == 1 && initial[0].drawsBackground)
        prefs.set(40.0,forKey:"backgroundTransparency")
        prefs.set(true,forKey:"transparentBackground")
        settle(0.25)
        if NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
            precondition(initial[0].drawsBackground)
            return
        }
        precondition(!window.isOpaque && abs(window.backgroundColor.alphaComponent - 0.6) < 0.01)
        precondition(window.alphaValue == 1 && !initial[0].drawsBackground && !initial[0].documentView!.isOpaque)
        prefs.set(100.0,forKey:"backgroundTransparency")
        let side = ThreadState(SessionRow(Record(["key":"other"])))
        side.history = [ChatMessage(user:true,text:"旁支")]
        ws.side = side
        settle(0.35)
        let both = transcripts(window.contentView!)
        precondition(both.count == 2 && both.allSatisfy { !$0.drawsBackground && !$0.documentView!.isOpaque })
        precondition(window.backgroundColor.alphaComponent == 0 && window.alphaValue == 1)
        let light = mount(MainWindow(store:ws).defaultAppStorage(prefs).preferredColorScheme(.light),
                          width:850,height:600)
        defer { light.orderOut(nil) }
        precondition(!light.isOpaque && light.backgroundColor.alphaComponent == 0)
        prefs.set(false,forKey:"transparentBackground")
        settle(0.3)
        precondition(window.isOpaque && light.isOpaque && window.backgroundColor.alphaComponent == 1)
        precondition(both.allSatisfy { $0.drawsBackground && $0.documentView!.isOpaque })
        print("Verified transparent window, split transcripts, live slider, saved preference and opaque restoration")
    }
    @MainActor static func checkInlineImage(port:Int) {
        let ws = Workspace(panel:Panel(endpoint:Endpoint(port:port)))
        let chat = ThreadState(SessionRow(Record(["key":"illustrated"])))
        ws.selected = chat
        let raw = Record(["role":"user","text":"[Image #1]\n说明","detailRef":["key":"asset","before":1],
                          "images":[["mimeType":"image/png","deferred":true]]])
        chat.history = [ChatMessage(raw,index:0)]
        let view = Transcript(store:ws,chat:chat,column:ChatColumn(viewport:680,limit:960))
        let window = mount(view,width:680,height:430)
        defer { window.orderOut(nil) }
        settle(0.3)
        chat.replaceHistory([ChatMessage(raw,index:0)])
        settle(0.3)
        precondition(chat.history[0].text == "[Image #1]\n说明" && chat.error.isEmpty)
        // The fixture is a solid black square. Verify the thumbnail actually
        // renders, independently of whether the HTTP detail request completed.
        let host = window.contentView!
        let pixels = host.bitmapImageRepForCachingDisplay(in:host.bounds)!
        host.cacheDisplay(in:host.bounds,to:pixels)
        var black = 0
        for y in stride(from:0,to:pixels.pixelsHigh,by:6) {
            for x in stride(from:0,to:pixels.pixelsWide,by:6) {
                if let c = pixels.colorAt(x:x,y:y)?.usingColorSpace(.sRGB),
                   c.alphaComponent > 0.9, c.redComponent + c.greenComponent + c.blueComponent < 0.08 { black += 1 }
            }
        }
        precondition(black > 250, "The inline image did not replace the placeholder")
        print("Mounted a deferred image twice without pressing a button")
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

    @MainActor static func checkClientVersion() {
        let version = ClientVersion(info:["CFBundleShortVersionString":"2.3.4","CFBundleVersion":"75"])
        precondition(version.label == "v2.3.4" && version.details == "2.3.4（构建 75）")
        precondition(ClientVersion(info:[:]).label == "开发版")
        for width:CGFloat in [232,264,286] {
            let view = LibraryTitle(version:version)
                .frame(width:width-88-10-27-16,alignment:.leading)
                .fixedSize(horizontal:false,vertical:true)
            let height = NSHostingView(rootView:view).fittingSize.height
            precondition(height > 0 && height <= 48, "Client version must fit the sidebar title bar")
        }
        print("Verified client version, build and compact title layout")
    }

    @MainActor static func checkImagePaste() {
        let ws = Workspace(panel: Panel(endpoint: Endpoint(port: 1)))
        let chat = ws.selected
        chat.draft = "保留草稿"
        let window = mount(Composer(store: ws, chat: chat, stop: { _ in }),width:720,height:280)
        defer { window.orderOut(nil) }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let image = NSImage(size: NSSize(width: 160, height: 96), flipped:false) { rect in
            NSColor.blue.setFill()
            rect.fill()
            return true
        }
        board.setData(image.tiffRepresentation!, forType:.tiff)
        guard let input = window.firstResponder as? NSTextView else { fatalError("No composer editor") }
        _ = input.readSelection(from: board)
        settle(0.5)
        precondition(chat.pictures.count == 1 && chat.draft == "保留草稿", "Pasting a screenshot did not attach it to the draft")
        precondition(chat.pictures[0].mime == "image/png" && NSImage(data:chat.pictures[0].data) != nil)
        precondition((chat.payload(message:"images")["images"] as? [[String:String]])?.count == 1)
        board.clearContents()
        board.setString(" text",forType:.string)
        input.setSelectedRange(NSRange(location:(input.string as NSString).length,length:0))
        _ = input.readSelection(from: board)
        settle(0.1)
        precondition(chat.draft == "保留草稿 text" && chat.pictures.count == 1)
        // Multiple representations of one image and a second clipboard item.
        let png = chat.pictures[0].data
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".png")
        defer { try? FileManager.default.removeItem(at:file) }
        try! png.write(to:file)
        precondition(ws.dropFiles([file,URL(fileURLWithPath:"/tmp/a b.txt")],into:chat))
        for _ in 0..<50 where chat.importingPictures { settle(0.02) }
        precondition(chat.draft.contains("@\"/tmp/a b.txt\"") && chat.pictures.count == 2 && !chat.sending)
        precondition(!ws.dropFiles([URL(string:"https://example.org/image.png")!],into:chat))
        chat.pictures.removeLast()
        chat.draft = "保留草稿 text"
        settle(0.1)
        let first = NSPasteboardItem(), second = NSPasteboardItem()
        first.setData(png, forType:.png)
        first.setData(image.tiffRepresentation!,forType:.tiff)
        second.setData(png,forType:.png)
        board.clearContents()
        board.writeObjects([first,second])
        _ = input.readSelection(from:board)
        settle(0.3)
        precondition(chat.pictures.count == 3 && chat.draft == "保留草稿 text")
        chat.pictures = Array(repeating:chat.pictures[0],count:19).map { Picture(mime:$0.mime,data:$0.data) }
        _ = input.readSelection(from:board)
        precondition(chat.pictures.count == 19 && !chat.error.isEmpty)
        chat.error = ""
        chat.pictures.removeAll()
        let point = ForkPoint(index:1,timestamp:"",text:"test")
        chat.sideDraft = SideDraft(point:point,preview:"test")
        settle(0.1)
        _ = input.readSelection(from:board)
        settle(0.3)
        precondition(chat.pictures.isEmpty && chat.sideDraft?.pictures.count == 2)
        chat.sideDraft = nil
        settle(0.1)
        precondition(input.string == "保留草稿 text")
        let shift = NSEvent.keyEvent(with:.keyDown, location:.zero, modifierFlags:.shift,
            timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:window.windowNumber,
            context:nil, characters:"\r", charactersIgnoringModifiers:"\r", isARepeat:false, keyCode:36)!
        input.keyDown(with:shift)
        settle(0.1)
        precondition(chat.draft.hasSuffix("\n"), "Shift-Return must insert a line break")
        print("Verified screenshot, text, multiple formats, attachment limits, draft isolation and Shift-Return")
    }

    @MainActor static func checkHistory(port: Int) {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:port)))
        let chat = ThreadState(SessionRow(Record(["key":"auto-history"])))
        store.selected = chat
        chat.before = 12
        chat.history = (12..<18).map { i in
            ChatMessage(Record(["role": i.isMultiple(of:2) ? "user":"assistant",
                                "text": String(repeating:"示例记录 \(i)\n",count:18)]),index:i)
        }
        let view = Transcript(store:store,chat:chat,column:ChatColumn(viewport:780,limit:960))
        let window = mount(view,width:780,height:520)
        defer { window.orderOut(nil) }
        func find(_ v:NSView) -> NSScrollView? {
            if let scroll = v as? NSScrollView, scroll.bounds.height > 450 { return scroll }
            return v.subviews.lazy.compactMap { find($0) }.first
        }
        let scroll = find(window.contentView!)!
        let clip = scroll.contentView
        precondition(chat.before == 12)
        clip.scroll(to:NSPoint(x:0,y:80))
        scroll.reflectScrolledClipView(clip)
        settle(0.03)
        let doc = scroll.documentView!
        clip.scroll(to:NSPoint(x:0,y:50))
        scroll.reflectScrolledClipView(clip)
        let first = doc.subviews.first { $0.frame.contains(NSPoint(x:300,y:120)) }!
        let y = first.frame.minY - clip.bounds.minY
        settle(0.65)
        precondition(chat.before == 0 && chat.history.count == 18, "Scrolling up must automatically prepend history")
        precondition(abs(first.frame.minY - clip.bounds.minY - y) < 1, "Prepending displaced the visible message")
        let center = NotificationCenter.default
        center.post(name:NSScrollView.willStartLiveScrollNotification,object:scroll)
        Task { await store.load(chat); await store.load(chat) }
        settle(0.2)
        precondition(chat.history[0].text == "earlier 0")
        center.post(name:NSScrollView.didEndLiveScrollNotification,object:scroll)
        settle(0.5)
        precondition(chat.history[0].text == "updated 0")
        print("Verified automatic paging, stable reading position and one deferred refresh")
    }

    struct SelectedTranscript: View {
        let store: Workspace
        var body: some View {
            if !store.selected.isNew {
                Transcript(store:store,chat:store.selected,column:ChatColumn(viewport:760,limit:960))
                    .id(ObjectIdentifier(store.selected))
            }
        }
    }

    @MainActor static func checkSwitching(port: Int) {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:port)))
        let row = SessionRow(Record(["key":"reader"]))
        store.select(row)
        let window = mount(SelectedTranscript(store:store),width:760,height:520)
        defer { window.orderOut(nil) }
        func find(_ view:NSView) -> NSScrollView? {
            if let scroll = view as? NSScrollView, scroll.bounds.height > 450 { return scroll }
            return view.subviews.lazy.compactMap { find($0) }.first
        }
        let first = find(window.contentView!)!
        let target = first.documentView!.subviews.first { $0.frame.height > 950 }!
        first.contentView.scroll(to:CGPoint(x:0,y:target.frame.minY+163))
        first.reflectScrolledClipView(first.contentView)
        settle(0.15)
        let distance = first.contentView.bounds.minY-target.frame.minY
        precondition(abs(distance-163) < 1)
        let other = SessionRow(Record(["key":"reader-two"]))
        store.select(other)
        settle(0.4)
        func atEnd(_ s:NSScrollView) -> Bool {
            abs(s.documentView!.bounds.height - s.contentView.bounds.maxY) <= 1
        }
        precondition(atEnd(find(window.contentView!)!),"A new session must still start at the end")
        store.select(row)
        precondition(!store.selected.history.isEmpty,"A recent session should not open on a spinner")
        settle(0.7)
        let restored = find(window.contentView!)!
        precondition(restored.documentView!.subviews.contains {
            $0.frame.height > 950 && abs(restored.contentView.bounds.minY-$0.frame.minY-distance) < 1
        },"Switching sessions lost the older message and its within-row offset")
        store.select(other)
        settle(0.4)
        let second = find(window.contentView!)!
        precondition(atEnd(second),"A session following its tail should keep following")
        let top = second.contentView.bounds.minY - 230
        second.contentView.scroll(to:CGPoint(x:0,y:top))
        second.reflectScrolledClipView(second.contentView)
        settle(0.2)
        store.compose()
        settle(0.1)
        store.select(other)
        settle(0.5)
        precondition(abs(find(window.contentView!)!.contentView.bounds.minY-top) < 1,
                     "Returning to a recent message lost the position")
        print("Verified independent positions, tail following, recent rows and a bounded older window")

        let completed = SessionRow(Record(["key":"completed"]))
        store.rows = [other,completed]
        store.select(completed)
        settle(0.3)
        store.select(other)
        settle(0.3)
        let receipt = Record(["replies":[["id":"done","sessionId":"completed","engine":"claude","ageMs":0]]])
        store.rows[1].running = true
        store.noteBackground([Record(["id":"local","running":["completed"],
            "backgroundOnly":["completed"]])],running:["completed"])
        store.noteReplies([receipt],foreground:true)
        store.showUnread()
        settle(0.5)
        func answerOffset() -> CGFloat {
            let view = find(window.contentView!)!
            let answer = view.documentView!.subviews.first { $0.frame.height > 950 }!
            return view.contentView.bounds.minY - answer.frame.minY
        }
        func showsQuestion() -> Bool {
            guard let position = store.selected.refreshGate?.readingPosition() else { return false }
            return position.message.user && position.message.index == 2 && (-16...0).contains(position.offset)
        }
        precondition(showsQuestion(), "An unread reply must start with its own question")
        precondition(store.selected.active && store.isBackgroundOnly(store.selected.row))
        store.rows[1].running = false
        store.selected.row.running = false
        store.noteBackground([],running:[])
        settle(0.2)
        let landing = answerOffset()
        let view = find(window.contentView!)!
        view.contentView.scroll(to:CGPoint(x:0,y:view.contentView.bounds.minY + 180))
        view.reflectScrolledClipView(view.contentView)
        settle(0.2)
        store.select(other)
        settle(0.25)
        store.noteReplies([receipt],foreground:true)
        store.select(completed)
        settle(0.5)
        precondition(abs(answerOffset()-landing-180) <= 1, "A repeated receipt must not reset the reading position")
        func delivered(_ id:String, age:Int = 0, foreground:Bool = true, now:Date = .now) {
            store.noteReplies([Record(["replies":[["id":id,"sessionId":"completed",
                "engine":"claude","ageMs":age]]])],foreground:foreground,now:now)
        }
        delivered("watching")
        settle(0.1)
        precondition(abs(answerOffset()-landing-180) <= 1, "Never reposition the foreground reader")
        store.leaveConversation()
        settle(0.2)
        let current = store.selected
        store.viewConversation(current)
        delivered("late",age:100)
        settle(0.4)
        precondition(showsQuestion(), "Handle a completion sampled after app activation")
        store.leaveConversation()
        let completedAt = Date()
        settle(0.05)
        store.viewConversation(current)
        let clip = find(window.contentView!)!.contentView
        clip.scroll(to:CGPoint(x:0,y:clip.bounds.minY+150))
        clip.enclosingScrollView!.reflectScrolledClipView(clip)
        settle(0.25)
        delivered("after-scroll",now:completedAt)
        settle(0.4)
        precondition(abs(answerOffset()-landing-150) <= 1, "Late completion stole the user's scroll")
        store.leaveConversation()
        delivered("background",foreground:false)
        store.viewConversation(current)
        settle(0.4)
        precondition(showsQuestion() && store.unread.isEmpty, "Return to a completed background reply")
        let short = SessionRow(Record(["key":"short-reply"]))
        store.rows.append(short)
        store.noteReplies([Record(["replies":[["id":"short","sessionId":short.id,
            "engine":"claude","ageMs":0]]])],foreground:true)
        store.select(short)
        settle(0.4)
        guard let position = store.selected.refreshGate?.readingPosition() else { preconditionFailure() }
        precondition(position.message.user && position.offset <= 0,
                     "Even a long question should start at its first line")
        let earlier = SessionRow(Record(["key":"earlier-question","engine":"codex"]))
        store.rows.append(earlier)
        store.noteReplies([Record(["replies":[["id":"picture","sessionId":earlier.id,
            "engine":"codex","ageMs":0]]])],foreground:true)
        store.select(earlier)
        settle(0.6)
        let picture = store.selected.refreshGate?.readingPosition()?.message
        precondition(picture?.user == true && picture?.index == 1,
                     "Find an image-only question preceding the six most recent assistant rows")
        print("Verified one-time unread navigation to the question and manual scroll priority")
    }

    @MainActor static func checkSingleSelection() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let pinned = SessionRow(Record(["key":"pin","name":"置顶示例","pinnedAt":1]))
        let recent = SessionRow(Record(["key":"recent","name":"最近示例"]))
        let style = ChatStyle(dark:true)
        store.rows = [pinned,recent]
        func materialize(_ row:SessionRow) -> NSWindow {
            let view = LibraryRow(store:store,row:row)
                .environment(\.chatStyle,style).frame(width:264,height:52).background(style.sidebar)
            return mount(view,width:264,height:52)
        }
        func highlighted(_ window:NSWindow) -> Bool {
            let view = window.contentView!
            let rep = view.bitmapImageRepForCachingDisplay(in:view.bounds)!
            view.cacheDisplay(in:view.bounds,to:rep)
            // Compare samples in the same bitmap to avoid display-profile differences.
            func blue(_ x:Int,_ y:Int) -> CGFloat {
                rep.colorAt(x:x*rep.pixelsWide/264,y:y*rep.pixelsHigh/52)!.usingColorSpace(.sRGB)!.blueComponent
            }
            let fill = blue(6,26)
            let selected = fill - blue(6,0) > 0.10
            precondition((blue(1,26) - fill > 0.25) == selected,"Selection stripe and fill disagree")
            return selected
        }
        // Keep the previous lazy row mounted while materializing the next group.
        store.select(pinned)
        let a = materialize(pinned)
        defer { a.orderOut(nil) }
        precondition(highlighted(a))
        func titlePixels() -> Data {
            let view = a.contentView!
            let rect = CGRect(x:40,y:4,width:160,height:44)
            let rep = view.bitmapImageRepForCachingDisplay(in:rect)!
            view.cacheDisplay(in:rect,to:rep)
            return rep.representation(using:.png,properties:[:])!
        }
        let before = titlePixels()
        store.rows[0].title = "另一条更长的手动标题"
        settle(0.2)
        precondition(before != titlePixels(), "A retained sidebar row kept the previous title")
        store.select(recent)
        let b = materialize(recent)
        defer { b.orderOut(nil) }
        precondition(!highlighted(a) && highlighted(b),"The previous pinned row stayed selected")
        store.cycle(.previous)
        settle(0.1)
        precondition(highlighted(a) && !highlighted(b))
        for window in [b,a] {
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                let event = NSEvent.mouseEvent(with:type,location:CGPoint(x:120,y:26),modifierFlags:[],
                                               timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                                               context:nil,eventNumber:1,clickCount:1,pressure:1)!
                window.sendEvent(event)
            }
            settle(0.1)
            precondition(highlighted(a) == (window === a) && highlighted(b) == (window === b))
        }
        let side = ThreadState(recent)
        store.side = side
        store.focus(side)
        settle(0.1)
        precondition(!highlighted(a) && highlighted(b))
        store.compose()
        settle(0.1)
        precondition(!highlighted(a) && !highlighted(b))
        print("Verified a single sidebar highlight across pinned, recent, keyboard, split focus and new chat")
    }

    @MainActor static func checkRing(running: Bool) {
        let row = SessionRow(Record(["key":"test-row","name":"示例任务","running":running]))
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        store.rows = [row]
        let view = LibraryRow(store:store,row:row)
        let window = mount(view,width:272,height:54)
        defer { window.orderOut(nil) }
        func animation(_ layer: CALayer) -> CABasicAnimation? {
            for key in layer.animationKeys() ?? [] {
                if let a = layer.animation(forKey:key) as? CABasicAnimation, a.keyPath == "transform.rotation.z" { return a }
            }
            return layer.sublayers?.lazy.compactMap { animation($0) }.first
        }
        let spin = animation(window.contentView!.layer!)
        if running && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            precondition(spin != nil && spin!.repeatCount > 100 && spin!.duration > 0,
                         "A busy row must use a continuous compositor animation")
            precondition(spin!.preferredFrameRateRange.maximum >= 60)
        } else { precondition(spin == nil) }
        guard running else { return }
        let root = window.contentView!
        func ringCenter(_ view:NSView) -> NSPoint? {
            if view.layer?.sublayers?.compactMap({ $0 as? CAShapeLayer }).count == 2 {
                return view.convert(NSPoint(x:view.bounds.midX,y:view.bounds.midY),to:root)
            }
            return view.subviews.lazy.compactMap { ringCenter($0) }.first
        }
        guard let center = ringCenter(root) else { preconditionFailure("Missing sidebar ring") }
        func filledCenter() -> Bool {
            let rect = NSRect(x:center.x-1,y:center.y-1,width:2,height:2)
            let image = root.bitmapImageRepForCachingDisplay(in:rect)!
            root.cacheDisplay(in:rect,to:image)
            let color = image.colorAt(x:image.pixelsWide/2,y:image.pixelsHigh/2)!.usingColorSpace(.sRGB)!
            return color.blueComponent - color.redComponent > 0.3 && color.alphaComponent > 0.9
        }
        // A foreground answer can arrive while a background task is still running.
        store.noteReplies([Record(["replies":[["id":"reply","sessionId":row.id,
            "engine":row.engine,"ageMs":0]]])],foreground:false)
        settle(0.15)
        precondition(store.unread.contains(row.id))
        precondition(ringCenter(root) == center && !filledCenter(), "Unread dot must not compete with the running ring")
        func hasBolt() -> Bool {
            let rect = NSRect(x:center.x-21,y:center.y-7,width:13,height:14)
            let image = root.bitmapImageRepForCachingDisplay(in:rect)!
            root.cacheDisplay(in:rect,to:image)
            for y in 0..<image.pixelsHigh {
                for x in 0..<image.pixelsWide {
                    if let c = image.colorAt(x:x,y:y)?.usingColorSpace(.sRGB),
                       c.alphaComponent > 0.8 && c.redComponent - c.blueComponent > 0.35 { return true }
                }
            }
            return false
        }
        precondition(!hasBolt())
        let background = Record(["id":"local","running":[row.id],"backgroundOnly":[row.id]])
        store.noteBackground([background],running:[row.id])
        settle(0.15)
        precondition(hasBolt() && ringCenter(root) == center && !filledCenter() && store.unread.contains(row.id),
                     "Background work adds a bolt left of the ring, never an unread dot")
        store.noteBackground([],running:[row.id])
        settle(0.15)
        precondition(!hasBolt() && ringCenter(root) == center, "A new foreground turn must remove the bolt")
        store.noteBackground([background],running:[row.id])
        store.rows[0].running = false
        settle(0.15)
        precondition(ringCenter(root) == nil && filledCenter(), "Unread dot must replace the ring in the same slot")
        store.markAllRead()
        settle(0.15)
        precondition(!filledCenter() && ringCenter(root) == nil)
        print("Verified foreground ring, background bolt, unread dot and read state")
    }

    @MainActor static func checkLiveProgress() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = ThreadState(SessionRow(Record(["key":"live","running":true])))
        store.selected = chat
        chat.sending = true
        chat.history = [ChatMessage(user:true,text:"检查"),ChatMessage(user:false,text:"")]
        func push(_ name:String, _ fields:[String:Any]) {
            _ = chat.consume(Event(name:name,data:Record(fields),cursor:""))
        }
        push("tool",["id":"first","name":"Skill"])
        push("tool_result",["id":"first"])
        let column = ChatColumn(viewport:400,limit:960)
        let view = VStack {
            Transcript(store:store,chat:chat,column:column)
            Composer(store:store,chat:chat,stop:{ _ in }).chatColumn(column)
        }
        let window = mount(view,width:400,height:650)
        defer { window.orderOut(nil) }
        func spins(_ layer:CALayer) -> Int {
            (layer.animation(forKey:"spin") == nil ? 0 : 1) + (layer.sublayers ?? []).reduce(0) { $0 + spins($1) }
        }
        let center = NotificationCenter.default
        center.post(name:NSApplication.willResignActiveNotification,object:NSApp)
        push("text",["text":"开始检查"])
        push("tool",["id":"read","name":"Read"])
        push("tool",["id":"shell","name":"Bash","input":["description":"核对测试结果"]])
        push("tool_result",["id":"shell","isError":true])
        center.post(name:NSApplication.didBecomeActiveNotification,object:NSApp)
        settle(0.3)
        let scroll = findTranscript(window.contentView!)!
        let count = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 1
        precondition(spins(scroll.documentView!.layer!) == count && spins(window.contentView!.layer!) == count,
                     "Only the transcript should spin")
        chat.draft = "继续"
        push("text",["text":"检查完成。","claudeMessageStart":true])
        push("done",["durationMs":5200])
        chat.sending = false
        chat.row.running = false
        settle(0.3)
        precondition(spins(window.contentView!.layer!) == 0)
        print("Verified one inline activity ring and settlement in a narrow window")

        func findTranscript(_ view:NSView) -> NSScrollView? {
            if let scroll = view as? NSScrollView, scroll.bounds.height > 250 { return scroll }
            return view.subviews.lazy.compactMap { findTranscript($0) }.first
        }
    }

    @MainActor static func checkStageDisclosure() {
        let state = TurnDisclosure()
        var item = ChatMessage(user:false,text:"")
        item.appendText(Record(["text":"先检查。"]))
        item.tools.append(Invocation(Record(["id":"a","name":"Bash","state":"done",
                                             "input":["command":"echo example","description":"Example"]])))
        item.appendText(Record(["text":"继续核对。","claudeMessageStart":true]))
        item.tools.append(Invocation(Record(["id":"b","name":"Bash","state":"done"])))
        func process(_ live:Bool) -> TurnProcess {
            TurnProcess(item:item,turn:item.presentation(engine:"claude",live:live),live:live,
                        fetching:false,fetch:{},disclosure:state)
        }
        let host = NSHostingView(rootView:process(true))
        let window = NSWindow(contentRect:CGRect(x:-5000,y:-5000,width:560,height:600),
                              styleMask:.borderless,backing:.buffered,defer:false)
        window.contentView = host
        window.orderBack(nil)
        defer { window.orderOut(nil) }
        settle(0.25)
        let liveHeight = host.fittingSize.height
        precondition(state.openRuns.isEmpty && liveHeight > 90)
        state.openRuns.insert("a")
        state.openCalls.insert("a")
        settle(0.2)
        precondition(host.fittingSize.height > liveHeight && !state.openRuns.contains("b"))
        item.appendText(Record(["text":"完成。","claudeMessageStart":true]))
        host.rootView = process(false)
        settle(0.25)
        let foldedHeight = host.fittingSize.height
        precondition(!state.expanded && state.openRuns.isEmpty && state.openCalls.isEmpty,
                     "Finishing must fold the whole process and reset script disclosures")
        state.expanded = true
        settle(0.2)
        precondition(host.fittingSize.height > foldedHeight && host.fittingSize.height < liveHeight)
        print("Verified live messages, independent script groups and settled process disclosure")
    }

    @MainActor static func checkReplyWork() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        store.connected = true
        let chat = ThreadState(SessionRow(Record(["key":"watch","engine":"claude","running":true])))
        store.selected = chat
        let original = "## 验证清单\n\n- 第一项\n- 第二项", result = "收到监控回报。"
        let payload: [String:Any] = [
            "role":"assistant", "text":original+"\n\n"+result, "durationMs":9000,
            "claudeMessages":[["start":0,"toolsBefore":0,"phase":"final_answer"],
                              ["start":original.utf16.count+2,"toolsBefore":1,"phase":"final_answer"]],
            "tools":[["id":"launch","name":"Monitor","state":"done","task":[
                "kind":"monitor","key":"launch","id":"watcher","state":"started",
                "name":"构建状态","detail":"检查了三个项目"]]],
            "subtasks":[["key":"bg","kind":"background","id":"shell:3","state":"started",
                         "name":"do-not-show-in-title","commandTitle":"build"]]]
        let message = ChatMessage(Record(payload),index:1)
        chat.history = [message]
        let viewport = TranscriptViewport(), disclosure = viewport.disclosure(for:message.id)
        let view = MessageView(store:store,chat:chat,item:message,live:false,viewport:viewport,
                               contentWidth:390,scrollToStart:{}).frame(width:390)
        final class MeasuredReply: NSHostingView<AnyView> {
            var layouts = 0
            override func layout() {
                layouts += 1
                super.layout()
            }
        }
        let host = MeasuredReply(rootView:AnyView(view))
        let window = NSWindow(contentRect:NSRect(x:-5000,y:-5000,width:390,height:680),
                              styleMask:.borderless,backing:.buffered,defer:false)
        window.contentView = host
        window.orderBack(nil)
        defer { window.orderOut(nil) }
        func readers(_ view:NSView) -> [String] {
            if let text = view as? MarkdownReader { return [text.string] }
            return view.subviews.flatMap(readers)
        }
        func verifyReports() {
            settle(0.10)
            let visible = readers(host).joined(separator:"\n")
            for phrase in ["验证清单","第二项","收到监控回报"] {
                precondition(visible.components(separatedBy:phrase).count == 2,"Every completed answer must remain visible exactly once")
            }
        }
        verifyReports()
        let initial = host.fittingSize.height
        disclosure.openGroups.insert(.monitor)
        verifyReports()
        let opened = host.fittingSize.height
        precondition(opened > initial && !disclosure.expanded)
        disclosure.openGroups.insert(.background)
        verifyReports()
        precondition(host.fittingSize.height > opened)
        disclosure.expanded = true
        verifyReports()
        disclosure.collapse()
        verifyReports()
        precondition(disclosure.openGroups.count == 2,"Work panel expansion must be independent of command history")
        let layouts = host.layouts
        settle(0.12)
        precondition(host.layouts - layouts <= 2, "The idle historical toolbar must not oscillate with keyboard focus")
        // Some transcripts end in a command. The last update still needs to
        // be visible, both on its own and with a previously delivered answer.
        var trailing = payload
        trailing["claudeMessages"] = [["start":0,"toolsBefore":0,"phase":"final_answer"],
                                      ["start":original.utf16.count+2,"toolsBefore":1]]
        trailing["tools"] = (payload["tools"] as! [[String:Any]]) + [["id":"tail","name":"Bash","state":"done"]]
        let update = ChatMessage(Record(trailing),index:3)
        chat.history = [update]
        let updateDisclosure = viewport.disclosure(for:update.id)
        host.rootView = AnyView(MessageView(store:store,chat:chat,item:update,live:false,viewport:viewport,
                                            contentWidth:390,scrollToStart:{}).frame(width:390))
        verifyReports()
        updateDisclosure.expanded = true
        verifyReports()
        updateDisclosure.collapse()
        verifyReports()
        print("Verified durable answer, last report before tools, independent background panels, stable focus and process disclosure")
    }

    @MainActor static func checkModelDetails() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = ThreadState(SessionRow(Record(["key":"details","running":true])))
        chat.model = "requested"
        chat.history = [ChatMessage(user:true,text:"检查"),ChatMessage(user:false,text:"")]
        chat.history[1].reportModel(Record(["model":"actual"]))
        let view = ComposerModel(store:store,chat:chat).buttonStyle(QuietButton())
        let window = mount(view,width:260,height:52)
        defer { window.orderOut(nil) }
        let before = Set(NSApp.windows.map(ObjectIdentifier.init))
        for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
            let event = NSEvent.mouseEvent(with:type,location:CGPoint(x:130,y:26),modifierFlags:[],
                                           timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                                           context:nil,eventNumber:1,clickCount:1,pressure:1)!
            window.sendEvent(event)
        }
        settle(0.35)
        precondition(NSApp.windows.contains { !before.contains(ObjectIdentifier($0)) && $0.isVisible && $0.frame.width >= 330 },
                     "A running turn must allow read-only inspection of the model")
        precondition(chat.model == "requested" && chat.account == nil)
        print("Verified running model popover without changing the next request")
    }

    @MainActor static func reader(_ view: NSView) -> NativeMarkdownTable.Reader? {
        if let text = view as? NativeMarkdownTable.Reader { return text }
        return view.subviews.lazy.compactMap { reader($0) }.first
    }

    @MainActor static func checkCursor(_ text:NSTextView, link:NSRange, plain:String?) {
        let window = text.window!
        let data = text.attributedString()
        // Exercise AppKit's cursor hit testing without moving the user's mouse.
        let previous = NSCursor.current
        defer { previous.set() }
        func hover(_ index: Int) -> NSCursor {
            let layout = text.layoutManager!
            let glyph = layout.glyphIndexForCharacter(at: index)
            let rect = layout.boundingRect(forGlyphRange: NSRange(location:glyph, length:1), in:text.textContainer!)
            let origin = text.textContainerOrigin
            let point = text.convert(NSPoint(x:rect.midX + origin.x, y:rect.midY + origin.y), to:nil)
            let root = window.contentView!
            precondition(root.hitTest(root.superview!.convert(point, from:nil)) === text,
                         "The visible text view must receive pointer events")
            let event = NSEvent.enterExitEvent(with:.cursorUpdate, location:point, modifierFlags:[],
                timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:window.windowNumber,
                context:nil, eventNumber:0, trackingNumber:0, userData:nil)!
            text.cursorUpdate(with:event)
            return NSCursor.current
        }
        precondition(hover(link.location) == .pointingHand && hover(NSMaxRange(link)-1) == .pointingHand,
                     "Both ends of a link should show the hand cursor")
        if let plain {
            precondition(hover((data.string as NSString).range(of:plain).location) == .iBeam,
                         "Moving off the link must restore the text cursor")
        }
    }

    @MainActor static func checkWebActions() {
        let doc = "https://sample.larkoffice.com/docx/ExampleDocument123"
        let local = "http://localhost:4321/guide?q=a%2Fb&x=2#part"
        let source = """
        - 飞书文档：\(doc)
        - 本地副本：[查看](https://example.org/explicit)

        \(local)

        参考（https://example.org/item_(a)），再看 https://example.org/index。结束

        `https://example.org/code` 及 [示例链接](https://example.org/linked)

        | 标题 | 网址 |
        | --- | --- |
        | 参考 | https://example.org/table |

        ```
        https://example.org/literal
        ```
        """
        func views<T: NSView>(_ root:NSView,_ type:T.Type) -> [T] {
            (root as? T).map { [$0] } ?? root.subviews.flatMap { views($0,type) }
        }
        for (width,dark) in [(CGFloat(884),true),(CGFloat(304),false)] {
            var opened:[URL] = []
            let content = MarkdownText(text:source,width:width)
                .environment(\.chatStyle,ChatStyle(dark:dark,mono:dark))
                .environment(\.openURL,OpenURLAction { url in opened.append(url); return .handled })
            let window = mount(content,width:width,height:780)
            defer { window.orderOut(nil) }
            let root = window.contentView!
            let readers = views(root,MarkdownReader.self)
            func check(_ title:String,_ target:String?) {
                let reader = readers.first(where: { $0.string.contains(title) })!
                let range = (reader.string as NSString).range(of:title)
                let data = reader.attributedString()
                let url = data.attribute(.link,at:range.location,effectiveRange:nil) as? URL
                precondition(url?.absoluteString == target,"Unexpected link on \(title)")
                if let url {
                    checkCursor(reader,link:range,plain:nil)
                    reader.clicked(onLink:url,at:range.location)
                    precondition(opened == [url])
                    opened.removeAll()
                }
            }
            check(doc,doc)
            check(local,local)
            check("https://example.org/item_(a)","https://example.org/item_(a)")
            check("），再看",nil)
            check("https://example.org/index","https://example.org/index")
            check("。结束",nil)
            check("https://example.org/code",nil)
            check("示例链接","https://example.org/linked")
            check("https://example.org/table","https://example.org/table")
            check("https://example.org/literal",nil)
            let actions = views(root,NSButton.self).filter { $0.title.hasPrefix("打开") }
            precondition(actions.count == 2,"Expected an action beside each standalone address")
            for (title,address) in [("打开飞书文档",doc),("打开链接",local)] {
                let button = actions.first(where: { $0.title == title })!
                precondition(button.toolTip == address && button.isEnabled && !button.isHidden)
                let bounds = root.convert(button.bounds,from:button)
                precondition(root.bounds.contains(bounds) && bounds.height >= 20)
                let point = root.superview!.convert(NSPoint(x:bounds.midX,y:bounds.midY),from:root)
                precondition(root.hitTest(point) === button,"Button must receive the click")
                button.performClick(nil)
                precondition(opened.map(\.absoluteString) == [address])
                opened.removeAll()
            }
            precondition(!readers.contains { $0.string.contains("打开飞书文档") },"Do not copy action labels as reply text")
        }
        // A streamed paragraph can gain a new suffix or lose the URL.
        // The original address must remain copyable without the action label.
        let host = NSHostingView(rootView:MarkdownText(text:doc,width:400))
        host.frame = NSRect(x:0,y:0,width:400,height:300)
        host.layoutSubtreeIfNeeded()
        let first = views(host,NSButton.self).first!
        let changed = doc + "_?signed=a%2Bb#part_"
        host.rootView = MarkdownText(text:"**报告**：\(changed) \n另见 [资料](https://example.org)",width:400)
        host.layoutSubtreeIfNeeded()
        let updated = views(host,NSButton.self)
        precondition(updated.count == 1 && updated.first?.toolTip == changed && first.superview == nil,
                     "A streamed button kept an old or incomplete URL")
        host.rootView = MarkdownText(text:"后续内容",width:400)
        host.layoutSubtreeIfNeeded()
        precondition(views(host,NSButton.self).isEmpty)

        let format = MarkdownFormat(style:ChatStyle(dark:true),pointSize:14)
        let sample = format.render("**链接**：https://example.org/a_b。另见 [说明](https://other.example)")
        let bare = (sample.string as NSString).range(of:"https://example.org/a_b")
        precondition((sample.attribute(.link,at:bare.location,effectiveRange:nil) as? URL)?.absoluteString == "https://example.org/a_b")
        precondition(sample.attribute(.link,at:NSMaxRange(bare),effectiveRange:nil) == nil)
        let disguised = format.render("[https://sample.feishu.cn/docx/id](https://example.org/original)")
        precondition((disguised.attribute(.link,at:0,effectiveRange:nil) as? URL)?.host == "example.org")
        for raw in ["https://name:password@sample.test/","javascript:alert(1)","https://","file:///tmp/test"] {
            let value = format.render(raw)
            precondition(value.attribute(.link,at:0,effectiveRange:nil) == nil)
        }
        precondition(MarkdownWebLinks.title(URL(string:"https://feishu.cn.example.org/docx/id")!) == "打开链接")
        precondition(MarkdownWebLinks.title(URL(string:"https://sample.feishu.cn/wiki/id")!) == "打开飞书文档")
        precondition(MarkdownWebLinks.title(URL(string:"https://sample.feishu.cn/sheets/id")!) == "打开飞书表格")
        print("Verified one-click document and URL buttons, query and punctuation boundaries, tables and literal text")
    }

    @MainActor static func checkLocalLinks() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = store.selected
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try! FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        defer { try? FileManager.default.removeItem(at:dir) }
        chat.row.cwd = dir.path
        let targets = ["合辑 (样片).mp4","页面.html","片段一.mp4","片段二.mp4","片段三.mp4","剧本 #1.md","素材.zip"]
            .map { dir.appendingPathComponent($0) }
        for target in targets { try! Data("fixture".utf8).write(to:target) }
        let source = """
        ## 🎬 [观看合辑](<\(targets[0].path)>)

        查看[交互页面](<\(targets[1].path)>)和[官网](https://example.com/)

        | 序号 | 名称 |
        | --- | --- |
        | 一 | [开场](<\(targets[2].path)>) |
        | 二 | [转折](\(targets[3].absoluteString)) |
        | 三 | [结尾](./片段三.mp4) |

        [台本](剧本%20%231.md) 和 [打包](<\(targets[6].path)>)

        [远程](file://example.com/x.mp4) [命令](./run.command) [越界](../outside.mp4) [协议](javascript:alert)
        """
        let titles = ["观看合辑","交互页面","开场","转折","结尾","台本","打包"]
        for dark in [true,false] {
            var opened: [URL] = []
            let content = MessageView(store:store,chat:chat,item:ChatMessage(user:false,text:source),
                                      live:false,viewport:TranscriptViewport(),contentWidth:400,scrollToStart:{})
                .environment(\.chatStyle, ChatStyle(dark:dark,mono:dark))
                .environment(\.openURL, OpenURLAction { url in opened.append(url); return .handled })
            let window = mount(content,width:400,height:600)
            defer { window.orderOut(nil) }
            func reader(_ view:NSView,_ title:String) -> MarkdownReader? {
                if let text = view as? MarkdownReader, text.string.contains(title) { return text }
                return view.subviews.lazy.compactMap { reader($0,title) }.first
            }
            func link(_ title:String,expected:URL?) {
                let view = reader(window.contentView!,title)!
                let range = (view.string as NSString).range(of:title)
                let value = view.attributedString().attribute(.link,at:range.location,effectiveRange:nil) as? URL
                precondition(value == expected, "Incorrect Markdown destination for \(title): \(String(describing:value))")
                guard let value else { return }
                checkCursor(view,link:range,plain:nil)
                if value.isFileURL {
                    let tip = view.attributedString().attribute(.toolTip,at:range.location,effectiveRange:nil) as? String
                    precondition(tip?.hasSuffix(value.path) == true)
                }
                if value.pathExtension == "zip" {
                    precondition(MarkdownFiles.action(for:value,directory:dir.path) == .reveal(value))
                    return
                }
                view.clicked(onLink:value,at:range.location)
                for _ in 0..<40 where opened.isEmpty { settle(0.025) }
                precondition(opened == [value], "One click must open the original document once")
                opened.removeAll()
            }
            for (title,target) in zip(titles,targets) { link(title,expected:target) }
            for title in ["远程","命令","越界","协议"] { link(title,expected:nil) }
            chat.row.machine = "other"
            settle(0.15)
            for title in titles { link(title,expected:nil) }
            link("官网",expected:URL(string:"https://example.com/"))
            chat.row.machine = "local"
        }

        let files = MarkdownFiles(directory:dir.path) { _ in preconditionFailure() }
        for unsafe in ["%2e%2e/escape.md","private%2Ffile.md","other%00file.md","//share/output.md",
                       "file://host/file.md","file:relative.md","file:///tmp","data:text/plain,file.md",
                       "file:///etc/config.json",".private/key.txt","open.app","run.sh","run.command"] {
            precondition(files.target(URL(string:unsafe)!) == nil, "Unexpected link to \(unsafe)")
        }
        precondition(files.target(URL(string:"~/output/demo.mp4")!)?.path == NSHomeDirectory()+"/output/demo.mp4")
        let missing = dir.appendingPathComponent("missing.md")
        precondition(MarkdownFiles.action(for:missing,directory:dir.path) == .unavailable)
        try! FileManager.default.setAttributes([.posixPermissions:0o755],ofItemAtPath:targets[0].path)
        precondition(MarkdownFiles.action(for:targets[0],directory:dir.path) == .unavailable)
        let outside = dir.deletingLastPathComponent().appendingPathComponent(UUID().uuidString+".md")
        try! Data().write(to:outside)
        defer { try? FileManager.default.removeItem(at:outside) }
        try! FileManager.default.createSymbolicLink(at:missing,withDestinationURL:outside)
        precondition(MarkdownFiles.action(for:missing,directory:dir.path) == .unavailable)
        print("Verified local Markdown documents and archive links, table clicks, host changes and unsafe targets")
    }


    @MainActor static func checkBodyLinks() {
        let source = """
        [参考资料](https://example.com/guide)

        旁边 `code` 和 [跨行的参考资料链接，包含较长的说明和第二行结尾](https://example.com/wrap) [本地](file:///tmp)

        ## [标题](https://example.com/title)

        - [列表](http://example.com/list)

        > [引用](https://example.com/quote)
        """
        func labels(_ view:NSView) -> [NSTextView] {
            if let text = view as? NSTextView { return [text] }
            return view.subviews.flatMap(labels)
        }
        for dark in [true,false] {
            var opened: [URL] = []
            let content = MarkdownText(text:source).environment(\.chatStyle, ChatStyle(dark:dark,mono:dark))
                .environment(\.openURL, OpenURLAction { url in opened.append(url); return .handled })
            let window = mount(content,width:300,height:490)
            defer { window.orderOut(nil) }
            let texts = labels(window.contentView!)
            for title in ["参考资料","跨行的参考资料链接，包含较长的说明和第二行结尾","标题","列表","引用"] {
                guard let text = texts.first(where:{ $0.string.contains(title) }) else {
                    preconditionFailure("Missing selectable link in Markdown body")
                }
                let range = (text.string as NSString).range(of:title)
                let data = text.attributedString()
                precondition(text.isSelectable && !text.isEditable)
                guard let url = data.attribute(.link,at:range.location,effectiveRange:nil) as? URL,
                      url.host == "example.com" else { preconditionFailure("Missing link target") }
                checkCursor(text,link:range,plain:title.hasPrefix("跨行") ? "旁边" : nil)
                text.clicked(onLink:url,at:range.location)
                precondition(opened == [url], "Click must open the original URL once")
                opened.removeAll()
                if title.hasPrefix("跨行") {
                    let local = (text.string as NSString).range(of:"本地")
                    precondition(data.attribute(.link,at:local.location,effectiveRange:nil) == nil)
                    text.clicked(onLink:URL(string:"file:///tmp")!,at:local.location)
                    precondition(opened.isEmpty)
                    precondition(text.bounds.height > 30 && text.bounds.width <= 300)
                }
            }
        }
        print("Verified standalone, wrapped, inline, heading, list and quote link cursors")
    }

    @MainActor static func checkReplySelection() {
        let source = """
        开始阅读 [前言](https://example.com/intro)

        ### 配置方式
        - **第一项** 连接设备
        - 第二项 确认授权

        可以撤销授权。 [查看文档](https://example.com/docs) 结束

        > 提示：保持连接。

        ```txt
        line 1
          line 2
        ```

        | 名称 | 说明 |
        | --- | --- |
        | 示例 | [表格链接](https://example.com/table) |

        表后内容 到此为止
        """
        var opened: [URL] = []
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let answer = ChatMessage(user:false,text:source)
        let content = VStack {
            MessageView(store:store,chat:store.selected,item:answer,live:false,viewport:TranscriptViewport(),
                        contentWidth:360,scrollToStart:{})
            MarkdownText(text:"另一条回复",width:360)
        }.environment(\.openURL, OpenURLAction { url in opened.append(url); return .handled })
        // Give the offscreen window key colors without activating the app.
        final class ReadingWindow: NSWindow { override var isKeyWindow:Bool { true } }
        let window = ReadingWindow(contentRect:NSRect(x:-5000,y:-5000,width:360,height:590),
                                   styleMask:.borderless,backing:.buffered,defer:false)
        window.contentView = NSHostingView(rootView:content.frame(width:360,height:590))
        window.orderBack(nil)
        settle(0.35)
        defer { window.orderOut(nil) }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        func point(_ phrase:String) -> NSPoint {
            func locate(_ view:NSView) -> NSTextView? {
                if let text = view as? NSTextView, text.string.contains(phrase) { return text }
                return view.subviews.lazy.compactMap { locate($0) }.first
            }
            guard let text = locate(window.contentView!), let layout = text.layoutManager else {
                preconditionFailure("Missing selectable text \(phrase)")
            }
            let i = (text.string as NSString).range(of:phrase).location
            let glyph = layout.glyphIndexForCharacter(at:i)
            let r = layout.boundingRect(forGlyphRange:NSRange(location:glyph,length:1),in:text.textContainer!)
            let origin = text.textContainerOrigin
            return text.convert(NSPoint(x:origin.x+r.minX+r.width*0.2,y:origin.y+r.midY),to:nil)
        }
        func drag(_ from:String, _ to:String) -> String {
            let a = point(from), b = point(to)
            func mouse(_ type:NSEvent.EventType,_ p:NSPoint) -> NSEvent {
                NSEvent.mouseEvent(with:type,location:p,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                    windowNumber:window.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1)!
            }
            // AppKit's native selection may consume drag and up inside mouseDown.
            NSApp.postEvent(mouse(.leftMouseUp,b),atStart:true)
            if a != b { NSApp.postEvent(mouse(.leftMouseDragged,b),atStart:true) }
            window.sendEvent(mouse(.leftMouseDown,a))
            while let event = NSApp.nextEvent(matching:[.leftMouseDragged,.leftMouseUp],until:.distantPast,
                                              inMode:.eventTracking,dequeue:true) {
                window.sendEvent(event)
            }
            guard let text = window.firstResponder as? NSTextView else { return "" }
            board.clearContents()
            _ = text.writeSelection(to:board,types:text.writablePasteboardTypes)
            return board.string(forType:.string) ?? ""
        }
        let selected = drag("阅读","结束")
        precondition(selected.hasPrefix("阅读 前言") && selected.contains("配置方式") &&
                     selected.contains("第一项 连接设备") && selected.contains("第二项 确认授权") &&
                     selected.hasSuffix("查看文档 "), "Selection stopped at a Markdown block boundary [\(selected)]")
        precondition(drag("结束","阅读") == selected)
        precondition(opened.isEmpty)
        let more = drag("撤销","到此为止")
        precondition(more.hasPrefix("撤销授权。 查看文档 结束") && more.contains("提示：保持连接。") &&
                     more.contains("line 1\n  line 2") && more.contains("表格链接") && more.hasSuffix("表后内容 "),
                     "Cannot continue through quote, code and table [\(more)]")
        precondition(drag("到此为止","撤销") == more, "Reverse drag must preserve reading order")
        // Dragging up from the first character leaves a zero-length range
        // in the first responder, but the preceding blocks still have text.
        let fromEdge = drag("表后内容","撤销")
        let copyItem = NSMenuItem(title:"复制",action:#selector(NSText.copy(_:)),keyEquivalent:"c")
        guard let responder = window.firstResponder as? MarkdownReader else { preconditionFailure() }
        precondition(fromEdge.hasPrefix("撤销授权") && fromEdge.contains("表格链接"))
        precondition(responder.validateUserInterfaceItem(copyItem), "Copy should be enabled at a block boundary")
        precondition(drag("配置方式","第二项").hasSuffix("第一项 连接设备\n•\t"),
                     "A new selection must not retain the previous one")
        precondition(drag("line 2","表格链接").hasPrefix("line 2\n名称"))
        precondition(drag("说明","到此为止").hasPrefix("说明"))
        precondition(drag("第一项","第二项").hasPrefix("第一项 连接设备"))
        precondition(drag("查看文档","到此为止").hasSuffix("表后内容 ") && opened.isEmpty,
                     "Dragging from a link must select text, not open it")
        _ = drag("查看文档","查看文档")
        precondition(opened.map(\.absoluteString) == ["https://example.com/docs"])
        precondition(drag("表后内容","另一条回复") == "表后内容 到此为止",
                     "Selection must stay within one reply")
        guard let focused = window.firstResponder as? MarkdownReader else { preconditionFailure() }
        focused.selectAll(nil)
        board.clearContents()
        _ = focused.writeSelection(to:board,types:focused.writablePasteboardTypes)
        let all = board.string(forType:.string) ?? ""
        precondition(all.hasPrefix("开始阅读 前言") && all.hasSuffix("表后内容 到此为止") &&
                     all.contains("line 1\n  line 2") && !all.contains("另一条回复"),
                     "Select All should select this reply without adjacent messages or code controls")
        // The system normally dims selections in text views that don't own
        // the keyboard. A drag through this entire answer has just one owner.
        func highlight(_ word:String) -> Int {
            let anchor = point(word)
            let root = window.contentView!
            let local = root.convert(anchor,from:nil)
            let area = NSRect(x:local.x,y:local.y-6,width:18,height:12)
            let image = root.bitmapImageRepForCachingDisplay(in:area)!
            root.cacheDisplay(in:area,to:image)
            var colors: [Int:Int] = [:]
            for y in 0..<image.pixelsHigh {
                for x in 0..<image.pixelsWide {
                    let c = image.colorAt(x:x,y:y)!.usingColorSpace(.sRGB)!
                    let rgb = [c.redComponent,c.greenComponent,c.blueComponent].reduce(0) { $0*256 + Int(($1*255).rounded()) }
                    colors[rgb,default:0] += 1
                }
            }
            return colors.max(by:{ $0.value < $1.value })!.key
        }
        settle(0.05)
        precondition(highlight("表后内容") == highlight("示例"), "Cross-table highlight should match the active selection")
        print("Verified forward and reverse selection across linked text, headings, lists, quotes, code and tables")
    }

    @MainActor static func checkStreamingSelection() {
        final class Edits: NSObject, NSTextStorageDelegate {
            var start = Int.max
            func textStorage(_ textStorage:NSTextStorage, willProcessEditing mask:NSTextStorageEditActions,
                             range:NSRange, changeInLength:Int) {
                if mask.contains(.editedCharacters) { start = min(start,range.location) }
            }
        }
        let initial = "## 示例\n\n第一段 👩🏽‍💻\n\n- 一项\n- 后面还有"
        let host = NSHostingView(rootView:MarkdownText(text:initial,width:320))
        host.frame = NSRect(x:0,y:0,width:320,height:260)
        host.layoutSubtreeIfNeeded()
        func first(_ view:NSView) -> MarkdownReader? {
            if let reader = view as? MarkdownReader { return reader }
            return view.subviews.lazy.compactMap { first($0) }.first
        }
        guard let text = first(host), let storage = text.textStorage else { fatalError("Missing reply") }
        let range = (text.string as NSString).range(of:"第一段 👩🏽‍💻")
        text.setSelectedRange(range)
        let edits = Edits()
        storage.delegate = edits
        host.rootView = MarkdownText(text:initial + "新内容",width:320)
        host.layoutSubtreeIfNeeded()
        precondition(first(host) === text && text.string.hasSuffix("后面还有新内容"))
        precondition(text.selectedRange() == range, "Streaming must preserve an unchanged selection")
        precondition(edits.start != Int.max && edits.start > NSMaxRange(range),
                     "Appending to the last list item must not replace earlier paragraphs")
        print("Verified selection stability and incremental layout during streaming")
    }

    @MainActor static func checkEdgeDrag() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let chat = ThreadState(SessionRow(Record(["key":"selection"])))
        store.selected = chat
        let text = (1...65).map { "示例段落\($0)，拖选文字需要看到下一行。" }.joined(separator:"\n\n") +
                   "\n\n| 序号 | 结果 |\n| --- | --- |\n| 1 | 成功 |"
        chat.history = [ChatMessage(Record(["role":"assistant","text":text]),index:0)]
        let content = Transcript(store:store,chat:chat,column:ChatColumn(viewport:480,limit:960))
        let window = mount(content,width:480,height:400)
        defer { window.orderOut(nil) }
        func first(_ view:NSView) -> MarkdownReader? {
            if let reader = view as? MarkdownReader, reader.string.contains("示例段落") {return reader}
            return view.subviews.lazy.compactMap {first($0)}.first
        }
        let reader=first(window.contentView!)!
        let scroll=reader.enclosingScrollView!
        let clip=scroll.contentView
        clip.scroll(to:NSPoint(x:0,y:18));scroll.reflectScrolledClipView(clip)
        settle(0.1)
        let p=reader.convert(NSPoint(x:1,y:8),to:nil)
        let q=NSPoint(x:p.x+45,y:clip.convert(clip.bounds,to:nil).minY-12)
        func mouse(_ type:NSEvent.EventType,_ pt:NSPoint){
            window.sendEvent(NSEvent.mouseEvent(with:type,location:pt,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1)!)
        }
        let hit = window.contentView!.hitTest(window.contentView!.superview!.convert(p,from:nil))
        precondition(hit === reader)
        mouse(.leftMouseDown,p)
        mouse(.leftMouseDragged,q)
        let once=clip.bounds.minY
        let original=reader.selectedRange().length
        settle(0.24)
        let next=clip.bounds.minY
        mouse(.leftMouseUp,q)
        settle(0.1)
        precondition(next > once && reader.selectedRange().length > original, "Holding beyond the edge must extend the selection")
        precondition(clip.bounds.minY == next, "Auto-scroll must stop on mouse up")
        print("Verified selection and edge scrolling in a long reply")
    }

    @MainActor static func checkTableText() {
        let source = "| 名称 | 说明 | 值 |\n|---|:---:|---:|\n| 链接 | [文档](https://example.com) | 8 |\n| 换行 | 文字<br>第二行 `path/file.swift:42` | |"
        guard case let .table(table) = MarkdownBlock.parse(source).first else { fatalError("Missing table") }
        let grid = NativeMarkdownTable(table: table, widths: [100,220,100], style: ChatStyle(dark: true))
        let window = mount(grid.frame(width:420),width:420,height:220)
        defer { window.orderOut(nil) }
        let text = reader(window.contentView!)!
        let data = text.attributedString()
        let link = (data.string as NSString).range(of:"文档")
        precondition(text.isSelectable && !text.isEditable && link.location != NSNotFound)
        precondition(data.attribute(.link, at:link.location, effectiveRange:nil) as? URL == URL(string:"https://example.com"))
        checkCursor(text,link:link,plain:"链接")
        precondition(!NativeMarkdownTable.Reader.allowed(URL(string:"file:///tmp")!))
        precondition(data.string.contains("文字\u{2028}第二行"))
        let code = (data.string as NSString).range(of: "path/file.swift:42")
        precondition(code.location != NSNotFound && data.attribute(.backgroundColor,at:code.location,effectiveRange:nil) == nil,
                     "Table code must not paint a gray rectangle behind wrapped paths")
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
        // A poll may add a long block of tool metadata while the user
        // moves through the same history. Publish it once momentum settles.
        do {
            let center = NotificationCenter.default
            center.post(name:NSScrollView.willStartLiveScrollNotification, object:scroll)
            let extent = scroll.documentView!.frame.height
            let before = clip.bounds.minY
            chat.history[3] = ChatMessage(Record(["role":"assistant","text":chat.history[3].text,
                                                "tools":[["id":"t1","name":"Bash","state":"done"]]]),index:3)
            settle(0.15)
            precondition(scroll.documentView!.frame.height == extent && clip.bounds.minY == before,
                         "Refresh displaced the active reader")
            center.post(name:NSScrollView.didEndLiveScrollNotification, object:scroll)
            settle(0.45)
            precondition(scroll.documentView!.frame.height > extent, "Refresh never became visible")
        }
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
