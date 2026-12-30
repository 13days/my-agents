import SwiftUI

/// All events stay in this process. No system event tap, live account or user defaults.
@MainActor enum ShortcutChecks {
    private static func settle(_ ms:Int = 260) async {
        try? await Task.sleep(for:.milliseconds(ms))
    }

    private static func key(_ code:UInt16, _ flags:NSEvent.ModifierFlags, _ window:NSWindow) -> NSEvent {
        let cg = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:true)!
        cg.flags = CGEventFlags(rawValue:UInt64(flags.rawValue))
        let converted = NSEvent(cgEvent:cg)!
        return NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,
            timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
            characters:converted.characters ?? "",charactersIgnoringModifiers:converted.charactersIgnoringModifiers ?? "",
            isARepeat:false,keyCode:code)!
    }

    private static func mount<V:View>(_ view:V) async -> NSWindow {
        let window = NSWindow(contentRect:CGRect(x:-5000,y:-5000,width:1300,height:720),
                              styleMask:.borderless,backing:.buffered,defer:false)
        // The recorder's dismiss action closes its standalone test window.
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView:view.frame(width:1300,height:720))
        window.setFrameOrigin(CGPoint(x:-5000,y:-5000))
        window.orderBack(nil)
        await settle(400)
        return window
    }

    private static func targets(_ view:NSView) -> [ConversationTitleTarget.Target] {
        if let target = view as? ConversationTitleTarget.Target { return [target] }
        return view.subviews.flatMap(targets)
    }

    private static func click(_ target:ConversationTitleTarget.Target, twice:Bool) async {
        let window = target.window!
        let location = target.convert(CGPoint(x:target.bounds.midX,y:target.bounds.midY),to:nil)
        for index in 1...(twice ? 2 : 1) {
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                let event = NSEvent.mouseEvent(with:type,location:location,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                    context:nil,eventNumber:index,clickCount:index,pressure:type == .leftMouseDown ? 1 : 0)!
                NSApp.postEvent(event,atStart:false)
            }
            await settle(50)
        }
        await settle()
    }

    static func run(port:Int) async {
        let suite = "shortcut-window-\(UUID().uuidString)"
        let prefs = UserDefaults(suiteName:suite)!
        defer { prefs.removePersistentDomain(forName:suite) }
        let map = ShortcutMap(defaults:prefs)
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:port)),shortcuts:map)
        let left = SessionRow(Record(["key":"keys-left","name":"左侧会话"]))
        let right = SessionRow(Record(["key":"keys-right","name":"右侧会话","running":true,"pinnedAt":9]))
        store.rows = [left,right]
        precondition(!store.canPerform(.rename))
        store.select(left)
        store.select(right,beside:true)
        store.selected.draft = "left"
        store.side!.draft = "right"
        let main = await mount(MainWindow(store:store).defaultAppStorage(prefs))
        defer { main.orderOut(nil) }
        let rename = key(15,[.command,.shift],main)
        precondition(KeyChord(event:rename) == KeyChord("r",[.shift,.command]))
        precondition(KeyChord(event:key(33,[.command,.shift],main)) == KeyChord("[",[.command,.shift]))
        precondition(main.performKeyEquivalent(with:rename))
        await settle()
        precondition(store.renaming?.id == right.id && main.attachedSheet != nil)
        store.renaming = nil
        await settle()
        precondition(map.set([KeyChord("g",[.shift,.command]),.function(2)],for:.rename))
        precondition(!main.performKeyEquivalent(with:rename))
        precondition(main.performKeyEquivalent(with:key(120,[.function],main)))
        await settle()
        precondition(store.renaming?.id == right.id)
        store.renaming = nil
        await settle()
        store.switchPane()
        await settle()
        precondition(main.performKeyEquivalent(with:key(5,[.command,.shift],main)))
        await settle()
        precondition(store.renaming?.id == left.id)
        store.renaming = nil
        await settle()
        func target(_ row:SessionRow, sidebar:Bool = false) -> ConversationTitleTarget.Target {
            targets(main.contentView!).first {
                let x = $0.convert($0.bounds,to:nil).midX
                return $0.toolTip?.hasPrefix(row.title) == true && (x < 286) == sidebar
            }!
        }
        await click(target(left,sidebar:true),twice:false)
        precondition(store.renaming == nil && store.activeChat.row.id == left.id)
        await click(target(right,sidebar:true),twice:true)
        precondition(store.renaming?.id == right.id)
        store.renaming = nil
        await settle()
        await click(target(left),twice:true)
        precondition(store.renaming?.id == left.id)
        store.renaming = nil
        await settle()
        await click(target(right),twice:true)
        precondition(store.renaming?.id == right.id)
        guard let sheet = main.attachedSheet, let editor = sheet.firstResponder as? NSTextView else {
            preconditionFailure("Focus the title before typing")
        }
        precondition(editor.selectedRange().length == right.title.utf16.count)
        editor.insertText(" 新的标题 ",replacementRange:editor.selectedRange())
        await settle()
        precondition(sheet.performKeyEquivalent(with:key(36,[],sheet)))
        await settle(420)
        precondition(store.rows[1].title == "新的标题" && store.side?.row.title == "新的标题")
        precondition(store.side?.row.running == true && store.side?.row.pin == 9)
        precondition(store.selected.row.title == left.title && store.selected.draft == "left" && store.side?.draft == "right")
        if let input = main.firstResponder as? ComposerEditor.Editor {
            input.setMarkedText("测试", selectedRange:NSRange(location:0,length:2),
                                replacementRange:NSRange(location:NSNotFound,length:0))
            precondition(input.hasMarkedText() && !store.acceptsKey(.rename,in:main))
            precondition(!store.acceptsKey(.send,in:main))
            input.unmarkText()
        } else { preconditionFailure("Editing should return to the active composer") }
        print("Verified rename keys, double-click, title selection, right-pane save and draft isolation")
        await checkRecording(map)
        await checkInput(store)
        await checkActivitySampling(store.panel)
    }

    private static func checkRecording(_ map:ShortcutMap) async {
        map.resetAll()
        let recorder = await mount(ShortcutRecorder(map:map,command:.rename,index:0,lookup:{ _ in preconditionFailure() }))
        defer { recorder.orderOut(nil) }
        func record(_ code:UInt16, _ flags:NSEvent.ModifierFlags) async {
            NSApp.sendEvent(key(code,flags,recorder))
            await settle(90)
        }
        await record(45,.command)
        precondition(!map.hasChanges)
        await record(9,.command)
        await record(5,[.command,.shift])
        await record(36,[])
        precondition(map[.rename] == [KeyChord("g",[.command,.shift]),.function(2)])
        precondition(map[.newChat] == ChatCommand.newChat.defaults)
        let conflict = await mount(ShortcutRecorder(map:map,command:.quickOpen,index:0,lookup:{ _ in preconditionFailure() }))
        defer { conflict.orderOut(nil) }
        NSApp.sendEvent(key(45,.command,conflict))
        await settle(100)
        precondition(map[.newChat] == ChatCommand.newChat.defaults && map[.quickOpen] == ChatCommand.quickOpen.defaults)
        NSApp.sendEvent(key(36,[],conflict))
        await settle()
        precondition(map[.newChat].isEmpty && map[.quickOpen] == ChatCommand.newChat.defaults)
        var result: KeyChord?
        let lookup = await mount(ShortcutRecorder(map:map,command:nil,index:0) { result = $0 })
        defer { lookup.orderOut(nil) }
        NSApp.sendEvent(key(45,.command,lookup))
        await settle()
        precondition(result == KeyChord("n") && map.owner(of:KeyChord("n")) == .quickOpen)
        let cancel = await mount(ShortcutRecorder(map:map,command:.refresh,index:0,lookup:{ _ in preconditionFailure() }))
        defer { cancel.orderOut(nil) }
        NSApp.sendEvent(key(5,.command,cancel))
        await settle(100)
        NSApp.sendEvent(key(53,[],cancel))
        await settle()
        precondition(!map.modified(.refresh))
        print("Verified recording, explicit reassignment, reverse lookup and Escape")
    }

    private static func checkInput(_ store:Workspace) async {
        let map = store.shortcuts
        map.resetAll()
        store.closeSide()
        let chat = store.selected
        store.focus(chat)
        store.connected = true
        store.ready = true
        chat.row.engine = "codex"
        chat.draft = "work"
        chat.begin("active")
        try! chat.bind(Record(["sessionId":chat.row.id,"jobId":"running"]))
        chat.draft = "add"
        let window = await mount(Composer(store:store,chat:chat,stop:{ _ in preconditionFailure() }))
        defer { window.orderOut(nil) }
        guard let input = window.firstResponder as? ComposerEditor.Editor else { preconditionFailure() }
        precondition(map.set([KeyChord("\r")],for:.send))
        precondition(map.set([KeyChord("g",[.option,.command])],for:.steer))
        input.setSelectedRange(NSRange(location:3,length:0))
        input.keyDown(with:key(36,[],window))
        await settle(100)
        precondition(chat.draft == "add\n" && chat.followups.isEmpty)
        input.keyDown(with:key(36,.control,window))
        await settle(100)
        precondition(chat.followups.isEmpty && chat.draft.hasPrefix("add"))
        chat.draft = "add"
        await settle(100)
        input.keyDown(with:key(5,[.option,.command],window))
        for _ in 0..<40 where chat.submittingFollowup { await settle(40) }
        precondition(chat.followups.count == 1 && chat.followups.first?.mode == "steer" &&
                     chat.followups.first?.accepted == true && chat.draft.isEmpty)
        print("Verified remapped Return and steer, including disabled old keys")
    }

    private static func checkActivitySampling(_ panel:Panel) async {
        let store = Workspace(panel:panel)
        for step in 1...4 {
            await store.activity()
            guard let row = store.rows.first(where: { $0.id == "watch" }) else { fatalError("Missing activity row") }
            precondition(row.running == (step < 4))
            precondition(store.isBackgroundOnly(row) == (step == 2))
            precondition((row.target != nil) == (step == 1 || step == 3))
        }
        print("Verified activity polling through foreground, background, next turn and idle")
    }
}
