import Foundation

@main struct ClientTests {
    @MainActor static func main() async throws {
        try testEndpointIsLoopbackEvenWithBadPortOrHost()
        try testStreamFrames()
        try await testNewAndRunningRequests()
        try await testEventsBoundToOneTurn()
        await testFilteringAndDrafts()
        testSessionNavigation()
        testSplit()
        testVisitTrail()
        testShortcuts()
        testUnread()
        testBackgroundActivity()
        testSessionSchedules()
        testReplyWork()
        testMarkdownBlocks()
        testTableBoundaries()
        testProseBlocks()
        testAssistantTurns()
        testClaudeReports()
        testClaudeLastWords()
        testStreamingParts()
        testLiveCommandSequence()
        testWorkingTranscript()
        testScriptStages()
        try testRunningModel()
        testProgressSummaries()
        testCompactRuns()
        testAppearance()
        testChatColumn()
        testReplyUsage()
        testReplyProxy()
        testQuestionNavigation()
        testReplyDraft()
        testForkPoint()
        testScrollIntent()
        print("34 client checks passed")
        if let argument = CommandLine.arguments.dropFirst().first, let port = Int(argument) {
            let workspace = Workspace(panel: Panel(endpoint: Endpoint(port: port)))
            await checkObservedProgress(workspace.panel)
            let exported = try await workspace.panel.exportText(session:"export",engine:"claude",title:"示例")
            assert(exported == "# 示例\n\n## 提问\n\n（1 张图片未导出）\n\nfirst\n\n## 回复\n\nresult\n")
            do {
                _ = try await workspace.panel.exportText(session:"changing",engine:"claude",title:"示例")
                fatalError("Mixed revisions must not be saved")
            } catch is PanelError {}
            var found: [Question] = []
            let newer = ChatMessage(user:false,text:"BUILD 成功")
            try await workspace.panel.findMessages(session:"find",recent:[newer],before:2,
                terms:["build","成功"],scope:.assistant) { found += $0 }
            assert(found.map(\.id) == [2,1] && found[0].matches(newer))
            assert(!found[1].matches(ChatMessage(user:true,text:"build 成功")))
            assert(!found[1].matches(ChatMessage(user:false,text:"内容已变化")))
            try await checkFollowups(workspace.panel)
            try await checkBackgroundInput(workspace.panel)
            try await checkQueueControls(workspace.panel)
            try await checkFollowupGap(workspace.panel)
            let rejected = Workspace(panel:workspace.panel)
            rejected.ready = true; rejected.connected = true
            let pending = rejected.selected
            pending.row.cwd = NSTemporaryDirectory(); pending.draft = "startup rejected"
            rejected.send(pending)
            for _ in 0..<300 where pending.sending { try await Task.sleep(for:.milliseconds(20)) }
            assert(!pending.awaitingReceipt && !pending.sending && pending.history.isEmpty && pending.draft == "startup rejected")
            assert(pending.error.contains("未发送") && !pending.error.contains("待核对"))
            let entries = try await workspace.panel.questions(session: "outline")
            assert(entries.map(\.id) == [0,2,160,164])
            assert(entries[1].text == entries[3].text && entries[2].text == "图片消息")
            let page = try await workspace.panel.transcriptWindow(session:"outline",before:12,limit:14,target:entries[1])
            assert(page.messages[1].footerModel(engine:"claude") == "Demo Two:sample")
            assert(page.messages[2].id == "history-2" && page.messages[2].user)
            do {
                let changed = Question(index:2, text:"其他内容",sent:nil)
                _ = try await workspace.panel.transcriptWindow(session:"outline",before:12,limit:14,target:changed)
                fatalError("stale target accepted")
            } catch is PanelError {}
            do {
                _ = try await workspace.panel.questions(session:"repeated-cursor")
                fatalError("non-decreasing cursor accepted")
            } catch is PanelError {}
            workspace.connected = true
            workspace.ready = true
            let chat = workspace.selected
            chat.row.cwd = NSTemporaryDirectory()
            chat.draft = "sample"
            workspace.send(chat)
            for _ in 0..<100 where chat.sending { try await Task.sleep(for: .milliseconds(100)) }
            assert(chat.finished && !chat.sending && chat.error.isEmpty)
            assert(chat.history.last?.text == "part one plus two")
            assert(chat.history.last?.timestamp == ChatMessage.date("2026-01-02T03:04:05.123Z"))
            assert(abs((chat.history.last?.timestamp?.timeIntervalSince1970 ?? 0) - 1767323045.123) < 0.000001)
            assert(chat.history.last?.timestamp == ChatMessage.date("2026-01-02T11:04:05.123+08:00"))
            assert(chat.history.last?.usage == "90 tokens" && chat.history.last?.apiEstimate == "API 估算 $1.23")
            await testForkActions(panel: workspace.panel)
            await checkRecentSessions(workspace.panel)
            try await checkWarmSessions(workspace.panel)
        }
    }
    @MainActor static func checkFollowupGap(_ panel:Panel) async throws {
        let ws = Workspace(panel:panel)
        ws.connected = true; ws.ready = true
        let chat = ws.selected
        chat.row.engine = "codex"; chat.row.cwd = NSTemporaryDirectory()
        chat.draft = "test gap"
        ws.submit(chat)
        for _ in 0..<120 where chat.job.isEmpty { try await Task.sleep(for:.milliseconds(20)) }
        chat.draft = "test next"
        ws.submit(chat)
        for _ in 0..<260 where chat.sending { try await Task.sleep(for:.milliseconds(20)) }
        assert(chat.history.map(\.text) == ["test gap","initial","test next","resumed"])
        assert(chat.error.isEmpty && chat.finished && !chat.sending && chat.followups.isEmpty)
        print("Verified cursor recovery between two turns without repeating a queued write")
    }
    @MainActor static func checkQueueControls(_ panel:Panel) async throws {
        let ws = Workspace(panel:panel)
        ws.ready = true; ws.connected = true
        let chat = ws.selected
        chat.row.engine = "codex"
        chat.draft = "work"; chat.begin("active")
        try chat.bind(Record(["sessionId":"action","jobId":"job"]))
        chat.followups = [Followup(id:"pending",prompt:"queued",pictures:[],mode:"queue",accepted:true,activeID:"active")]
        let target = chat.stop!
        await ws.prioritize("pending",in:chat,target:StopTarget("wrong","active")!)
        await ws.prioritize("pending",in:chat,target:target)
        await ws.prioritize("pending",in:chat,target:target)
        assert(chat.followups[0].promoted && chat.messageID == "active")
        chat.followups.removeAll()
        for text in ["now","reject","lost"] {
            chat.draft = text
            ws.submit(chat,steer:true)
            for _ in 0..<150 where chat.submittingFollowup { try await Task.sleep(for:.milliseconds(20)) }
            if text == "reject" { assert(chat.draft == text && chat.followups.isEmpty) }
            else { assert(chat.draft.isEmpty && chat.followups.first?.accepted == true) }
            chat.followups.removeAll()
        }
        await ws.stop(target,in:chat)
        print("Verified explicit steer, stale job, single promotion, rejection, lost receipt and stop")
    }
    @MainActor static func checkFollowups(_ panel:Panel) async throws {
        for engine in ["claude","codex"] {
            let ws = Workspace(panel:panel)
            ws.ready = true; ws.connected = true
            let chat = ws.selected
            chat.row.engine = engine
            chat.draft = "first"
            chat.begin("initial")
            chat.draft = "follow"
            assert(!ws.canSubmit(chat))
            try chat.bind(Record(["sessionId":"stream-"+engine,"jobId":"job"]))
            assert(ws.canSubmit(chat), "a managed turn must accept follow-ups while streaming")
            ws.submit(chat)
            assert(chat.draft.isEmpty && chat.messageID == "initial")
            chat.draft = "separate draft"
            for _ in 0..<100 where !ws.canSubmit(chat) { try await Task.sleep(for:.milliseconds(15)) }
            let data = try await panel.json("next-"+engine)
            let id = data.string("id")
            assert(!id.isEmpty && chat.draft == "separate draft")
            func emit(_ name:String,_ mid:String,_ seq:Int) -> Bool {
                chat.consume(Event(name:name,data:Record(["messageId":mid,"id":mid,"text":mid]),cursor:"job:\(seq)"))
            }
            assert(!emit("text","initial",1))
            if engine == "codex" { assert(!emit("done","initial",2)) }
            assert(!emit("turn",id,3))
            assert(!emit("done","initial",4))
            assert(!emit("text",id,5))
            assert(chat.stop == StopTarget("job",id))
            assert(emit("done",id,6))
            assert(chat.history.map(\.text) == ["first","initial","follow",id])
        }
        print("Verified Claude insertion and Codex queuing without replacing the first reply")
    }
    @MainActor static func checkBackgroundInput(_ panel:Panel) async throws {
        let store = Workspace(panel:panel)
        store.ready = true; store.connected = true
        let chat = store.selected
        chat.row = SessionRow(Record(["key":"watch-only","engine":"claude","machineId":"executor","running":true]))
        store.rows = [chat.row]
        chat.draft = "another question"
        let ids = [chat.row.id]
        var snapshot: [String:Any] = ["id":"executor","running":ids,"backgroundOnly":ids]
        store.noteBackground([Record(snapshot)],running:Set(ids))
        assert(!store.canSubmit(chat), "A background badge alone cannot identify a managed writer")
        snapshot["backgroundWork"] = [["sessionId":chat.row.id,"ids":["watch"],"joinJobId":"sample-job"]]
        store.noteBackground([Record(snapshot)],running:Set(ids))
        assert(store.canSubmit(chat) && chat.stop == nil, "A managed monitor should allow another prompt without a stop target")
        chat.nativeAttached = true
        assert(!store.canSubmit(chat))
        chat.nativeAttached = false
        store.noteBackground([],running:[])
        assert(!store.canSubmit(chat))
        store.noteBackground([Record(snapshot)],running:Set(ids))
        store.submit(chat)
        for _ in 0..<100 where chat.sending { try await Task.sleep(for:.milliseconds(20)) }
        assert(chat.error.isEmpty && chat.finished && chat.draft.isEmpty)
        assert(chat.history.last?.text == "received" && chat.history.count == 2)
        print("Verified a new query on the managed background job without stopping it")
    }

    @MainActor static func checkWarmSessions(_ panel:Panel) async throws {
        let ws = Workspace(panel:panel)
        try await panel.json("test-warm")
        await ws.reload(discover:false)
        ws.select(ws.rows[0])
        for _ in 0..<100 where ws.selected.history.isEmpty { try await Task.sleep(for:.milliseconds(20)) }
        assert(ws.selected.history.first?.text == "first")
        try await Task.sleep(for:.milliseconds(120))
        ws.select(ws.rows[1])
        assert(ws.selected.history.first?.text == "next", "A preloaded page should be available synchronously")
        ws.compose()
        var moved = ws.rows[1]
        moved.machine = "other"
        ws.select(moved)
        assert(ws.selected.history.isEmpty,"Do not reuse a page across machines")
        ws.compose()
        let marked = ChatMessage(Record(["role":"user","text":"[Image #1]\n[Image #2]\n说明",
            "images":[["deferred":true],["deferred":true]]]),index:0)
        assert(marked.displayText == "说明" && marked.text.hasPrefix("[Image #1]"))
        assert(ChatMessage(user:true,text:"[Image #1]\n原文").displayText == "[Image #1]\n原文")
        print("Verified running session prefetch, machine isolation and attachment markers")
    }
    @MainActor static func checkRecentSessions(_ panel: Panel) async {
        let ws = Workspace(panel:panel)
        let row = SessionRow(Record(["key":"quick","pinnedAt":9,"running":true,"name":"旧标题"]))
        ws.rows = [row]
        ws.select(row)
        for _ in 0..<100 where ws.selected.history.isEmpty { try? await Task.sleep(for:.milliseconds(20)) }
        assert(ws.selected.history.first?.text == "cached")
        ws.compose()
        let start = Date()
        ws.select(row)
        let immediate = ws.selected.history.first?.text == "cached"
        print("Reselected cached session in", Date().timeIntervalSince(start) * 1000,"ms")
        ws.loading = true
        await ws.update(row,action:"rename",value:"新标题")
        let acknowledged = ws.rows.first?.title == "新标题" && ws.selected.row.title == "新标题"
        ws.loading = false
        await ws.reload(discover:false)
        print("Showed last page immediately:", immediate, "applied rename during reload:", acknowledged,
              "kept title after old response:", ws.rows.first?.title == "新标题")
        assert(immediate && acknowledged && ws.rows.first?.title == "新标题")
        for _ in 0..<100 where ws.selected.history.first?.text != "changed" { try? await Task.sleep(for:.milliseconds(20)) }
        assert(ws.selected.history.first?.text == "changed" && ws.selected.row.title == "新标题")
        assert(ws.selected.row.running && ws.selected.row.pin == 9)
    }
    static func testEndpointIsLoopbackEvenWithBadPortOrHost() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appending(path: UUID().uuidString)
        let endpoint = Endpoint.discover(home: dir, environment: ["MY_AGENTS_MAC_PORT":"//other.local"])
        assert(endpoint.base.absoluteString == "http://127.0.0.1:4321")
        let panel = Panel(endpoint: endpoint)
        let req = try panel.request("chat/receipt", query:["sessionId":"1&machineId=other"])
        assert(req.url?.host == "127.0.0.1")
        assert(req.value(forHTTPHeaderField: "Authorization") == nil)
        assert(URLComponents(url: req.url!, resolvingAgainstBaseURL: false)?.queryItems?.count == 1)
    }

    static func testStreamFrames() throws {
        var input = EventReader()
        _ = try input.feed(": keep-alive")
        _ = try input.feed("id: abc:5")
        _ = try input.feed("event: text")
        let event = try input.feed(#"data: {"text":"Hello\n你好"}"#)!
        assert(event.cursor == "abc:5")
        assert(event.data.string("text") == "Hello\n你好")
        _ = try input.feed("event: end")
        let end = try input.feed("data: {}")
        assert(end?.cursor == "")
    }

    @MainActor static func testNewAndRunningRequests() async throws {
        let thread = ThreadState(SessionRow(Record(["cwd":"/project"])))
        thread.model = "model-a"
        thread.draft = "hello"
        let first = thread.payload(message:"new")
        assert(first["sessionId"] == nil)
        assert(first["accountId"] == nil)
        assert(first["cwd"] as? String == "/project")
        assert(first["progressUpdates"] == nil && first["prompt"] as? String == "hello")
        thread.row.id = "session"
        let resumed = thread.payload(message:"resume")
        assert(resumed["progressUpdates"] == nil && resumed["prompt"] as? String == "hello")
        thread.row.engine = "codex"
        thread.row.target = StopTarget("job-a","turn-a")
        thread.row.running = true
        let queue = thread.payload(message:"second")
        assert(queue["jobId"] as? String == "job-a")
        assert(queue["mode"] as? String == "queue")
        assert(queue["progressUpdates"] == nil)
        assert(queue["model"] == nil)
        assert(queue["cwd"] == nil)
        assert(thread.stop?.body["nativeAttached"] as? Bool == false)
        thread.nativeAttached = true
        assert(thread.stop == nil)
    }

    @MainActor static func testEventsBoundToOneTurn() async throws {
        let t = ThreadState(SessionRow(Record()))
        t.draft = "test"; t.begin("user")
        try t.bind(Record(["jobId":"one","sessionId":"session"]))
        do { try t.bind(Record(["jobId":"other","sessionId":"session"])); fatalError("unexpected binding") } catch {}
        do { try t.bind(Record(["jobId":"one","sessionId":"unexpected"])); fatalError("unexpected binding") } catch {}
        var seq = 0
        func consume(_ name: String, _ fields: [String:Any]) -> Bool {
            seq += 1
            return t.consume(Event(name:name, data:Record(fields), cursor:"one:\(seq)"))
        }
        assert(!consume("text",["messageId":"stale","text":"wrong"]))
        assert(!consume("text",["messageId":"user","text":"first"]))
        assert(!consume("text",["text":"second","claudeMessageStart":true]))
        assert(!consume("tool",["id":"a","name":"Skill"]))
        assert(!consume("tool",["id":"a","name":"Skill","input":["skill":"demo"]]))
        assert(!consume("tool_result",["id":"a","output":"ok"]))
        assert(!consume("done",["messageId":"stale"]))
        assert(consume("done",["messageId":"user"]))
        assert(t.history.last?.text == "first\n\nsecond")
        assert(t.history.last?.tools.count == 1)
        assert(t.history.last?.tools.first?.output == "ok")
        assert(t.cursor == "one:8")
        assert(!t.consume(Event(name: "text", data: Record(["text":"duplicate"]), cursor: "one:2")))
        assert(t.history.last?.text == "first\n\nsecond")
    }

    @MainActor static func testRunningModel() throws {
        let ws = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        ws.routes = Record(["accounts":[["id":"a","name":"demo","engine":"claude","enabled":true]],
                            "mode":"manual","selected":"a"])
        let chat = ThreadState(SessionRow(Record(["key":"sample"])))
        chat.model = "chosen"
        chat.history = [ChatMessage(Record(["role":"assistant","claudeUsage":["model":"old","reported":true]]),index:0)]
        chat.begin("turn")
        try chat.bind(Record(["sessionId":"sample","jobId":"j","model":"launch"]))
        assert(ws.modelDisplay(chat).title == "demo - launch（请求）")
        let key = ModelLookup(chat)!
        let current = Record(["sessionId":"sample","engine":"claude","request":[
            "state":"success","at":Date.now.addingTimeInterval(5).ISO8601Format(),
            "proxyName":"fallback","requestedModel":"chosen","model":"mapped","responseModel":"upstream"]])
        assert(ws.modelDisplay(chat, request:key.request(current)).title == "fallback - upstream")
        var previous = current
        previous.fields["sessionId"] = "other"
        assert(key.request(previous) == nil)
        previous = current
        previous.fields["request"] = ["state":"success","at":"2001-01-01T00:00:00Z","model":"yesterday"]
        assert(key.request(previous) == nil)
        _ = chat.consume(Event(name:"tool",data:Record(["id":"call","name":"Bash","model":"served","modelSource":"response"]),cursor:"j:1"))
        assert(ws.modelDisplay(chat).title == "demo - served")
        _ = chat.consume(Event(name:"status",data:Record(["kind":"response_model","model":"latest"]),cursor:"j:2"))
        assert(ws.modelDisplay(chat).title == "demo - latest")
        assert(chat.model == "chosen" && chat.account == nil)
        chat.sending = false
        chat.row.running = false
        assert(ws.modelDisplay(chat).title == "demo - chosen")
    }
    @MainActor static func testProgressSummaries() {
        let chat = ThreadState(SessionRow(Record()))
        chat.begin("turn")
        func push(_ name:String, _ fields:[String:Any]) {
            _ = chat.consume(Event(name:name,data:Record(fields),cursor:""))
        }
        push("reasoning",["id":"a","text":"检查"])
        push("reasoning",["id":"a","text":"检查输入"])
        push("tool",["id":"one","name":"Bash"])
        push("reasoning",["id":"b","text":"核对输出"])
        push("tool",["id":"two","name":"Bash"])
        push("reasoning",["id":"ignored","text":"other","messageId":"elsewhere"])
        push("text",["text":"完成。"])
        let item = chat.history.last!
        let live = item.presentation(engine:"claude",live:true)
        assert(live.steps == [.summary("a","检查输入"),.tools(0..<1),.summary("b","核对输出"),.tools(1..<2),.note("完成。")])
        let final = item.presentation(engine:"claude",live:false)
        assert(final.answer == "完成。" && item.text == final.answer && final.steps == Array(live.steps.dropLast()))
        var same = item
        same.summaries = []
        chat.replaceHistory([chat.history[0],same])
        assert(chat.history.last?.summaries == item.summaries)
        chat.replaceHistory([ChatMessage(user:true,text:"新问题"),same])
        assert(chat.history.last?.summaries.isEmpty == true)
        let old = ChatMessage(Record(["role":"assistant","text":"结论","reasoning":[["id":"summary","text":"摘要"]]]),index:1)
        assert(old.presentation(engine:"codex",live:false).steps == [.summary("summary","摘要")])
    }

    @MainActor static func checkObservedProgress(_ panel: Panel) async {
        let chat = ThreadState(SessionRow(Record(["key":"observe","running":true,
            "stopTarget":["jobId":"sample-job","messageId":"watch"]])))
        let input = ChatMessage(user:true,text:"test")
        let output = ChatMessage(Record(["role":"assistant","text":"","tools":[["id":"tool","name":"Bash"]]]),index:1)
        chat.history = [input,output]
        await chat.watchSummaries(chat.summaryTarget!,panel:panel)
        assert(chat.history[1].presentation(engine:"claude",live:true).steps == [
            .summary("s1","第一步"),.tools(0..<1),.summary("s2","第二步"),.note("继续检查。")])
        assert(!chat.sending && chat.job.isEmpty && chat.cursor.isEmpty && chat.permission == nil)
        assert(chat.history[1].text == "继续检查。" && chat.history[1].tools.count == 1)
        chat.replaceHistory([input,output])
        assert(chat.history[1].text == "继续检查。","A delayed poll should not erase newer progress")
        var changed = output
        changed.text = "另一轮"
        chat.replaceHistory([ChatMessage(user:true,text:"不同问题"),changed])
        assert(chat.history[1].text == "另一轮" && chat.history[1].summaries.isEmpty)
        print("Verified read-only summary replay, turn isolation and incremental updates")
    }

    @MainActor static func testFilteringAndDrafts() async {
        let workspace = Workspace()
        workspace.rows = [
            SessionRow(Record(["key":"one", "cwd":"/repo", "name":"Alpha","last":3])),
            SessionRow(Record(["key":"two", "cwd":"/other", "name":"Beta","running":true, "pinnedAt":1,"last":1]))
        ]
        assert(workspace.filtered.map(\.id) == ["two","one"])
        workspace.filter = "运行中"
        assert(workspace.filtered.map(\.id) == ["two"])
        workspace.search = "Alpha"
        assert(workspace.filtered.isEmpty)
        workspace.filter = "全部"; workspace.search = ""
        workspace.rows.append(SessionRow(Record(["key":"other","cwd":"/repo","machineId":"peer"])))
        workspace.rows.append(SessionRow(Record(["key":"fork","cwd":"/temp","repository":"/repo","engine":"codex"])))
        workspace.projectFilter = workspace.rows[0].projectScope
        assert(Set(workspace.filtered.map(\.id)) == ["one","fork"])
        workspace.engineFilter = "codex"
        assert(workspace.filtered.map(\.id) == ["fork"])
        workspace.selected.draft = "unsent"
        workspace.compose()
        assert(workspace.selected.draft == "unsent")
    }
    @MainActor static func testShortcuts() {
        let suite = "shortcut-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName:suite)!
        defer { defaults.removePersistentDomain(forName:suite) }
        let map = ShortcutMap(defaults:defaults)
        let all = ChatCommand.allCases.flatMap { map[$0] }
        assert(all.count == Set(all).count)
        for command in ChatCommand.allCases {
            assert(map[command].allSatisfy { $0.problem(for:command) == nil && map.owner(of:$0) == command })
        }
        let rename = KeyChord("r",[.shift,.command])
        assert(map[.rename] == [rename,.function(2)])
        assert(map[.refresh] == [KeyChord("r")])
        assert(map.matches(.rename, query:"改名") && map.matches(.rename, query:"cmd+shift+r"))
        assert(map.matches(.rename, query:"F2") && map.matches(.rename, query:"⇧⌘R"))
        assert(map.matches(.newChat, query:"新建 对话") && map.matches(.rename,query:"标题"))
        assert(map.matches(.refresh,query:"⌘R") && !map.matches(.rename,query:"⌘R"))
        assert(map.menu[.send] == KeyChord("\r") && map.owner(of:KeyChord("\r",[])) == .send)
        for key in [KeyChord("v"),KeyChord(","),KeyChord("q"),KeyChord("a",[]),
                    KeyChord("b",[.option]),KeyChord("\r",[.shift]),KeyChord("\r",[])] {
            assert(!map.set([key],for:.rename) && map[.rename] == [rename,.function(2)])
        }
        assert(!map.set([rename,rename],for:.rename))
        assert(!map.set([rename],for:.quickOpen))
        assert(map.owner(of:rename) == .rename && map[.quickOpen] == [KeyChord("p")])
        assert(map.set([rename],for:.quickOpen, reassign:true))
        assert(map[.rename] == [.function(2)] && map[.quickOpen] == [rename])
        assert(ShortcutMap(defaults:defaults)[.rename] == [.function(2)])
        assert(!map.set(ChatCommand.rename.defaults,for:.rename))
        assert(map.set(ChatCommand.rename.defaults,for:.rename,reassign:true))
        assert(map[.quickOpen].isEmpty && ShortcutMap(defaults:defaults)[.quickOpen].isEmpty)
        assert(map.set([KeyChord("\r",[])],for:.send) && map.menu[.send] == nil)
        assert(map.set([],for:.steer) && map.owner(of:KeyChord("\r",.control)) == nil)
        map.resetAll()
        assert(ShortcutMap(defaults:defaults)[.quickOpen] == [KeyChord("p")])
        assert(defaults.object(forKey:ShortcutMap.storageKey) == nil)
        defaults.set(Data("broken".utf8),forKey:ShortcutMap.storageKey)
        assert(ShortcutMap(defaults:defaults)[.rename] == ChatCommand.rename.defaults)
        defaults.set(try! JSONEncoder().encode(["newChat":[rename]]),forKey:ShortcutMap.storageKey)
        assert(!ShortcutMap(defaults:defaults).hasChanges)
    }

    @MainActor static func testReplyWork() {
        let expires = 1_800_000_000_000
        let now = Date(timeIntervalSince1970:Double(expires)/1000 + 1)
        let monitor = ReplyWork.index(Record(["monitors":[
            ["id":"m1","state":"started","expiresAt":expires,"description":"Check A"],
            ["id":"m2","state":"deadline_passed","expiresAt":expires],
            ["id":"m3","state":"completed","expiresAt":expires],
            ["id":"foreign","sessionId":"elsewhere","state":"started"]]]),session:"sample")
        assert(monitor.count == 3)
        var tools: [[String:Any]] = (1...3).map { n in
            ["id":"t\(n)","name":"Monitor","state":"done",
             "task":["key":"t\(n)","kind":"monitor","id":"m\(n)","state":"started","detail":"progress \(n)"]]
        }
        for i in 1...9 {
            tools.append(["id":"cmd\(i)","name":"Bash","input":["command":"export PRIVATE=hidden\nbuild"],
              "task":["kind":"background","key":"cmd\(i)","id":"b\(i)","state":i>6 ? "completed":"started",
                      "commandTitle":"build","name":"private argument","exitCode":0]])
        }
        let item = ChatMessage(Record(["role":"assistant","tools":tools]),index:1,monitors:monitor)
        assert(item.work.count == 12)
        let groups = ReplyWork.groups(item.work)
        assert(groups.map(\.title) == ["监控 3","后台命令 6"])
        assert(groups[0].summary(active:[],now:now) == "2 已过预计期限  1 已完成")
        assert(groups[0].items[0].title == "Check A" && groups[0].items[0].detail == "progress 1")
        assert(groups[0].items[0].status(active:["m1"],now:now) == .running)
        assert(groups[0].items[2].status(active:["m3"],now:now) == .completed)
        assert(groups[1].items.allSatisfy { $0.title == "build" && $0.status(active:[],now:now) == .unconfirmed })
        let chat = ThreadState(SessionRow(Record(["key":"sample","engine":"claude"])))
        chat.monitors = monitor
        assert(chat.activeWork(["m1"]).first?.title == "Check A","An off-page monitor must stay visible")
        chat.begin("turn-1")
        func push(_ name:String, _ fields:[String:Any]) {
            _ = chat.consume(Event(name:name,data:Record(fields),cursor:""))
        }
        push("tool",["id":"call","name":"Monitor","input":["description":"Watch progress"]])
        push("status",["kind":"background_task","toolId":"call","id":"watch","state":"running"])
        push("tool_result",["id":"call","taskReceipt":["taskId":"watch","timeoutMs":60000],
                            "timestamp":"2026-01-01T00:00:00Z"])
        guard let live = chat.history.last?.work.first else { fatalError("Lost monitor") }
        assert(live.expiresAt == ChatMessage.date("2026-01-01T00:01:00Z"))
        assert(live.status(active:[],now:now,streaming:true) == .running)
        chat.begin("turn-2")
        push("status",["kind":"background_task","toolId":"call","id":"watch","state":"completed","detail":"result"])
        push("status",["kind":"background_task","id":"watch","state":"running"])
        assert(chat.history[1].work.first?.state == .completed && chat.history[1].work.first?.detail == "result")
        assert(chat.history.last?.work.isEmpty == true)
        for state in ["running","failed"] {
            push("status",["kind":"codex_task","messageId":"turn-2",
                          "task":["kind":"background","key":"c","id":"shell:42","state":state,"exitCode":1]])
        }
        assert(chat.history.last?.work.count == 1 && chat.history.last?.work.first?.state == .failed)
        assert(chat.history.last?.work.first?.exitCode == 1)
        let separate = ChatMessage(Record(["role":"assistant","subtasks":[
            ["kind":"agent","state":"completed","key":"agent","name":"Review"],
            ["kind":"background","state":"running","key":"bg","id":"shell:2"]]]),index:0)
        assert(ReplyWork.groups(separate.work).map(\.title) == ["后台命令 1","子 Agent 1"])
        assert(separate.work.last?.status(active:[],now:now) == .unconfirmed)
        assert(ReplyWork.groups(chat.history.last!.work).map(\.title) == ["后台命令 1"],
               "A command without an inline tool must keep its final report")
        push("subtask_started",["taskId":"agent-1","messageId":"turn-2","name":"Check"])
        push("subtask_finished",["taskId":"agent-1","summary":"ok"])
        assert(chat.history.last?.work.last?.state == .completed)
        assert(chat.history.last?.work.last?.detail == "ok")
        push("subtask_finished",["taskId":"agent-1","isError":true])
        assert(chat.history.last?.work.last?.state == .completed)
    }

    @MainActor static func testSessionSchedules() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let row = SessionRow(Record(["key":"schedule-session","machineId":"node","engine":"claude","running":true]))
        let chat = ThreadState(row)
        store.connected = true
        let next = 2_000_000_000_000
        let jobs:[[String:Any]] = [
            ["id":"cron-first","schedule":"*/5 * * * *","recurring":true,"nextFireAt":next,"prompt":"hidden"],
            ["id":"cron-first","recurring":true],
            ["id":"cron-later","schedule":"30 12 * * *","recurring":false,"nextFireAt":next+60000,"firing":true],
            ["id":"cron-old","recurring":true], ["id":"shell","recurring":true]
        ]
        let source = Record(["id":"node","running":[row.id],"backgroundOnly":[row.id],
            "backgroundWork":[["sessionId":row.id,"ids":["cron-later","cron-first","shell"],"joinJobId":"same-job","schedules":jobs]]])
        store.noteBackground([source],running:[row.id])
        let timers = store.activeSchedules(row)
        assert(timers.map(\.id) == ["cron-later","cron-first"],"show a running check ahead of future work")
        assert(timers.last?.frequency == "每 5 分钟" && timers.first?.frequency == "单次")
        assert(timers.last?.next == Date(timeIntervalSince1970:2_000_000_000))
        assert(store.canAskDuringBackground(chat))
        var other = row
        other.machine = "local"
        assert(store.activeSchedules(other).isEmpty)
        store.connected = false
        assert(store.activeSchedules(row).isEmpty && !store.canAskDuringBackground(chat))
        store.connected = true
        store.noteBackground([],running:[])
        assert(store.activeSchedules(row).isEmpty)
        chat.begin("new-input")
        assert(!chat.consume(Event(name:"text",data:Record(["autonomous":true,"text":"scheduled"]),cursor:"")))
        assert(!chat.consume(Event(name:"done",data:Record(["autonomous":true,"scheduled":true,"finalText":"automatic"]),cursor:"")))
        assert(chat.history.last?.text.isEmpty == true && !chat.finished)
    }

    @MainActor static func testBackgroundActivity() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let row = SessionRow(Record(["key":"job","machineId":"remote","running":true]))
        store.rows = [row]
        let running: Set<String> = [row.id]
        let source = Record(["id":"remote","running":["job"],"backgroundOnly":["job"]])
        let old = Record(["id":"remote","running":["job"]])
        assert(!store.isBackgroundOnly(row))
        assert(store.noteBackground([source],running:running))
        assert(store.isBackgroundOnly(row) && store.unread.isEmpty)
        assert(!store.noteBackground([source],running:running))
        var other = row
        other.machine = "local"
        assert(!store.isBackgroundOnly(other))
        other = row
        other.target = StopTarget("new-run","next-turn")
        assert(!store.isBackgroundOnly(other))
        other = row
        other.running = false
        assert(!store.isBackgroundOnly(other))
        assert(store.noteBackground([old],running:running) && !store.isBackgroundOnly(row))
        for bad in [Record(["id":"remote","unavailable":true,"running":["job"],"backgroundOnly":["job"]]),
                    Record(["id":"remote","running":[],"backgroundOnly":["job"]])] {
            store.noteBackground([bad],running:running)
            assert(!store.isBackgroundOnly(row))
        }
        store.noteBackground([source],running:[])
        assert(!store.isBackgroundOnly(row))
    }

    @MainActor static func testUnread() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        store.rows = ["a","b"].map { SessionRow(Record(["key":$0])) }
        store.select(store.rows[0])
        func sample(_ id:String,_ key:String,_ age:Int=0) -> Record {
            Record(["replies":[["id":id,"sessionId":key,"ageMs":age,"engine":"claude"]]])
        }
        let rows = [sample("old","b",119000),sample("here","a"),sample("fresh","b"),sample("unknown","c")]
        store.noteReplies([rows[0]],foreground:false)
        assert(store.unread.isEmpty)
        store.noteReplies(rows,foreground:true)
        assert(store.unread == ["b"])
        store.showUnread()
        store.noteReplies(rows,foreground:true)
        assert(store.activeChat.row.id == "b" && store.unread.isEmpty)
        store.noteReplies([sample("another","b")],foreground:false)
        assert(store.unread == ["b"])
        store.markAllRead()
        assert(store.unread.isEmpty)
    }

    @MainActor static func testVisitTrail() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let rows = ["a","b","c","d"].map { SessionRow(Record(["key":$0])) }
        store.rows = rows
        for row in rows.prefix(3) { store.select(row) }
        assert(store.recents == ["c","b","a"])
        assert(store.quickMatches("").first?.id == "b")
        store.rows[1].branch = "review"
        store.rows[1].cwd = "/sample"
        store.filter = "收藏"
        assert(store.quickMatches("Review sample").map(\.id) == ["b"])
        store.rows.remove(at:1)
        store.travel(.previous)
        assert(store.activeChat.row.id == "a" && store.canTravel(.next))
        store.travel(.next)
        assert(store.activeChat.row.id == "c")
        store.travel(.previous)
        store.select(rows[3])
        assert(!store.canTravel(.next))
    }

    @MainActor static func testSplit() {
        let store = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let rows = ["one","two","three"].map { SessionRow(Record(["key":$0,"name":$0])) }
        store.rows = rows
        store.select(rows[0])
        let primary = store.selected
        primary.draft = "left"
        store.select(rows[1],beside:true)
        let side = store.activeChat
        side.draft = "right"
        assert(store.selected === primary && store.side === side)
        store.switchPane()
        assert(store.activeChat === primary)
        store.select(rows[2],beside:true)
        store.select(rows[1],beside:true)
        assert(store.side === side && store.activeChat.draft == "right")
        store.closeSide()
        assert(store.activeChat === primary && primary.draft == "left" && !side.sending)
    }

    @MainActor static func testSessionNavigation() {
        let ws = Workspace(panel:Panel(endpoint:Endpoint(port:1)))
        let draft = ws.selected
        draft.draft = "新对话草稿"
        let pinned = SessionRow(Record(["key":"pin","pinnedAt":7,"running":true]))
        let recent = SessionRow(Record(["key":"recent","last":4,"name":"项目 A","favoriteAt":1]))
        let older = SessionRow(Record(["key":"older","last":2,"name":"项目 B","running":true]))
        ws.cycle(.next)
        assert(ws.selected === draft)
        ws.rows = [older, recent, pinned]
        ws.cycle(.next)
        let first = ws.selected
        assert(first.row == pinned)
        first.draft = "待发送"
        first.pictures = [Picture(mime:"image/png", data:Data([1]))]
        ws.cycle(.previous)
        assert(ws.activeChat.row == older)
        ws.cycle(.next)
        assert(ws.activeChat === first && first.draft == "待发送" && first.pictures.count == 1)
        ws.cycle(.next)
        assert(ws.activeChat.row == recent)
        ws.filter = "运行中"
        ws.cycle(.previous)
        assert(ws.activeChat.row == older)
        ws.cycle(.next)
        assert(ws.activeChat === first)
        ws.filter = "收藏"
        ws.cycle(.next)
        assert(ws.activeChat.row == recent)
        ws.filter = "全部"
        ws.search = "没有匹配"
        ws.cycle(.next)
        assert(ws.activeChat.row == recent)
        ws.search = "项目"
        ws.cycle(.next)
        assert(ws.activeChat.row == older)
        ws.search = ""
        ws.folded.insert(.pinned)
        ws.cycle(.next)
        assert(ws.activeChat.row == recent)
        let main = ws.selected
        let side = ThreadState(older)
        ws.side = side
        ws.cycle(.next)
        assert(ws.selected === main && ws.activeChat === side)
        ws.cycle(.previous)
        assert(ws.activeChat === main)
        ws.compose()
        assert(ws.activeChat === draft && draft.draft == "新对话草稿" && !draft.sending)
    }

    @MainActor static func testReplyDraft() {
        let thread = ThreadState(SessionRow(Record(["engine":"claude"])))
        thread.draft = "追问"
        let target = ReplyQuote(itemID:"history-3", agent:"Claude Code", text:"## 标题\n- 一\n\n- 二")
        thread.reply = target
        assert(thread.draft == "追问")
        let sent = thread.payload(message:"m")["prompt"] as! String
        assert(sent == "> Replying to the earlier message from Claude Code:\n> 标题\n> 一\n>\n> 二\n\n追问")
        thread.begin("m")
        assert(thread.history.first?.text == sent && thread.reply == nil)
        assert(ReplyQuote.parse(sent)?.body == "追问")
        let own = ReplyQuote(itemID:"a", agent:nil, text:sent)
        assert(own.excerpt == "追问" && ReplyQuote.parse(own.wrap("再问"))?.quote.agent == nil)
        assert(ReplyQuote(itemID:"a", agent:nil, text:String(repeating:"好",count:501)).excerpt.count == 500)
        assert(ReplyQuote.parse("> Replying to my earlier message:\n正文") == nil)
        assert(ForkCommand.parse("/btw 你好") == .side("你好"))
        assert(ForkCommand.parse("/side") == .side("") && ForkCommand.parse("/fork") == .fork)
        assert(ForkCommand.parse("/btween") == nil && ForkCommand.parse("引用 /fork") == nil)
    }

    @MainActor static func testForkPoint() {
        let chat = ThreadState(SessionRow(Record(["key":"source-01","engine":"codex"])))
        let reply = ChatMessage(Record(["role":"assistant","text":"abc","timestamp":"2026-01-01T01:02:03.000Z"]),index:81)
        chat.history = [reply]
        assert(chat.latestFork?.index == 81)
        assert(chat.latestFork?.timestamp == "2026-01-01T01:02:03.000Z")
        assert(chat.latestFork?.digest == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        chat.row.running = true
        assert(chat.latestFork == nil)
        chat.history.append(ChatMessage(user:false,text:"临时"))
        assert(chat.latestFork?.index == 81)
        chat.history[0].interrupted = true
        assert(chat.latestFork == nil)
        chat.history = [reply]
        chat.row.running = false
        chat.row.engine = "other"
        assert(chat.latestFork == nil)
    }

    @MainActor static func testForkActions(panel: Panel) async {
        let ws = Workspace(panel:panel)
        ws.ready = true; ws.connected = true
        let row = SessionRow(Record(["key":"source-01","name":"Origin","engine":"claude","cwd":"/test"]))
        let source = ThreadState(row)
        ws.selected = source; ws.rows = [row]
        await ws.load(source)
        let point = source.latestFork!
        source.draft = "原草稿"
        ws.startFork(source, at:point)
        ws.startFork(source, at:point)
        for _ in 0..<100 where source.pendingFork != nil { try? await Task.sleep(for:.milliseconds(30)) }
        assert(ws.selected.row.id == "branch-01" && !ws.selected.sending && ws.selected.draft.isEmpty)
        assert(ws.selected.history.last?.text == "过程\n\n结论" && ws.filtered.contains(where: { $0.id == "source-01" }) && ws.filtered.contains(where: { $0.id == "branch-01" }))
        ws.select(row)
        assert(ws.selected === source && source.draft == "原草稿")
        ws.startFork(source, at:point, side:true, question:"只发给旁支")
        for _ in 0..<100 where source.pendingFork != nil || ws.side?.sending == true { try? await Task.sleep(for:.milliseconds(30)) }
        assert(ws.side?.row.id == "branch-02" && ws.side?.finished == true)
        assert(ws.selected === source && source.draft == "原草稿" && !source.sending)
        ws.closeSide()
        ws.startFork(source, at:point, side:true, question:"不能发送")
        for _ in 0..<100 where source.pendingFork != nil { try? await Task.sleep(for:.milliseconds(30)) }
        assert(ws.side == nil && ws.selected === source && !source.error.isEmpty)
        ws.startFork(source, at:point, side:true, question:"切换后不能发送")
        ws.compose()
        for _ in 0..<100 where source.pendingFork != nil { try? await Task.sleep(for:.milliseconds(30)) }
        assert(ws.selected.isNew && ws.side == nil)
    }

    static func testScrollIntent() {
        var intent = ScrollIntent()
        intent.observe(top:900, height:1500, viewport:600)
        intent.observe(top:868, height:1500, viewport:600)
        assert(!intent.following && !intent.showJump)
        intent.observe(top:868, height:1550, viewport:600)
        assert(!intent.following && intent.showJump)
        intent.observe(top:947, height:1550, viewport:600)
        assert(intent.following && !intent.showJump)
        intent.observe(top:942, height:1610, viewport:640)
        assert(intent.following)
        assert(MarkdownBlock.parse("要点\n- 第一条\n- 第二条") ==
               [.text("要点"), .list([.init(marker:"•",body:"第一条",indent:0), .init(marker:"•",body:"第二条",indent:0)])])
    }
    static func testMarkdownBlocks() {
        let markdown = #"""
        **标题**

        | 名称 | 操作 |
        |---|---|
        | 测试 | 新建 `project`，绑定账号 |
        | 行内 | 使用 `x|y` 或 a\|b |
        | 空值 | |

        说明文字。

        平台 | 指标 | 日期 | 数量
        :--- | :---: | --- | ---:
        macOS | **通过** | [链接](https://example.org) | 12
        """#
        let blocks = MarkdownBlock.parse(markdown.replacingOccurrences(of: "\n", with: "\r\n"))
        assert(blocks.count == 4)
        guard case let .table(first) = blocks[1], case let .table(second) = blocks[3] else {
            fatalError("expected two tables")
        }
        assert(first.header == ["名称","操作"])
        assert(first.rows == [["测试","新建 `project`，绑定账号"],["行内","使用 `x|y` 或 a|b"],["空值",""]])
        assert(second.alignments == [.left,.center,.left,.right])
        assert(second.rows[0][2] == "[链接](https://example.org)")
        assert(blocks[2] == .text("说明文字。"))
        let widths = first.widths(available: 440)
        assert(widths[0] < widths[1] && abs(widths.reduce(0,+) - 440) < 0.1)
        assert(second.widths(available: 260).reduce(0,+) > 260)
    }

    static func testTableBoundaries() {
        let source = "| a | b |\n|---|---|\n| 1 | 2 |"
        assert(MarkdownBlock.parse("```md\n" + source + "\n```") == [.code("md",source)])
        assert(MarkdownBlock.parse("~~~\n" + source) == [.code("",source)])
        for literal in ["a | b", "x | y\n---", "| a | b |\n|---|", "a | b\n-- text | ---", "a | b\n|---|:"] {
            assert(MarkdownBlock.parse(literal) == [.text(literal)])
        }
        let parts = MarkdownBlock.parse(source + "\n\n后文")
        assert(parts.count == 2 && parts.last == .text("后文"))
        guard case let .table(t) = parts.first else { fatalError("missing table") }
        assert(t.rows == [["1","2"]])
        // When the delimiter is still arriving, do not commit a partial table.
        var live = ""
        for part in ["| a | b |\n|---|", "---|\n| 1 |", " 2 |"] {
            live += part
            if live.hasSuffix("|---|") { assert(MarkdownBlock.parse(live) == [.text(live)]) }
        }
        assert(MarkdownBlock.parse(live) == [.table(t)])
        let sample = "| a | b |\n|---|---|\n| foo |\n| 1 | 2 | 3 |"
        let parsed = MarkdownBlock.parse(sample)
        assert(parsed.count == 2 && parsed.last == .text("| 1 | 2 | 3 |"))
        guard case let .table(short) = parsed.first else { fatalError("missing table") }
        assert(short.rows == [["foo"]])
    }
    static func testProseBlocks() {
        let result = MarkdownBlock.parse("## 概览\n\n第一段\n\n第二段\n\n> 引用\n> 第二行\n\n---\n\n结尾")
        assert(result == [.heading(2,"概览"), .text("第一段"), .text("第二段"), .quote("引用\n第二行"), .rule, .text("结尾")])
        assert(MarkdownBlock.parse("#123 不是标题") == [.text("#123 不是标题")])
    }

    static func testClaudeReports() {
        let before = "准备检查。", report = "## 验证清单 👋\n\n- 检查第一项\n- 检查第二项", update = "监控已恢复。"
        let raw = [before,report,update].joined(separator:"\n\n")
        let start = before.utf16.count + 2, last = start + report.utf16.count + 2
        let labels: [[String:Any]] = [["start":0,"toolsBefore":0],["start":start,"toolsBefore":1,"phase":"final_answer"],
                                    ["start":last,"toolsBefore":2,"phase":"final_answer"]]
        let row = ChatMessage(Record(["role":"assistant","text":raw,"claudeMessages":labels,
            "tools":[["name":"Read","id":"read"],["name":"Monitor","id":"watch"]]]),index:1)
        let turn = row.presentation(engine:"claude",live:false)
        assert(turn.answer == report + "\n\n" + update,"A monitor follow-up must not hide the native answer")
        assert(turn.steps == [.note(before),.tools(0..<1),.note(report),.tools(1..<2)])
        assert(row.text == raw && row.presentation(engine:"claude",live:true).answer.isEmpty)
        let consecutive = ChatMessage(Record(["text":raw,"role":"assistant","claudeMessages":[
            ["start":0,"toolsBefore":0],["start":start,"toolsBefore":0],["start":last,"toolsBefore":0]]]),index:3)
        let words = consecutive.presentation(engine:"claude",live:false)
        assert(words.answer == raw && words.steps.isEmpty)
        let question = ChatMessage(Record(["text":report,"role":"assistant","tools":[["id":"ask","name":"AskUserQuestion"]],
                                           "claudeMessages":[["start":0,"toolsBefore":0]]]),index:4)
        assert(question.presentation(engine:"claude",live:false).answer == report)
    }

    static func testClaudeLastWords() {
        let first = "开始比对。", reply = "## 清单\n\n- A\n- B", latest = "前两项已通过，另有一项在排队。"
        let raw = [first,reply,latest].joined(separator:"\n\n")
        let labels:[[String:Any]] = [["start":0,"toolsBefore":0],
            ["start":first.utf16.count+2,"toolsBefore":1,"phase":"final_answer"],
            ["start":first.utf16.count+reply.utf16.count+4,"toolsBefore":2]]
        let tools = [["name":"Read"],["name":"Bash"],["name":"Bash"]]
        let item = ChatMessage(Record(["role":"assistant","text":raw,"claudeMessages":labels,"tools":tools]),index:1)
        let turn = item.presentation(engine:"claude",live:false)
        assert(turn.bodyText(expanded:false) == reply+"\n\n"+latest, "Keep the last words even when tools come after them")
        assert(turn.answer == reply, "A progress update must not enter the final-answer export")
        assert(turn.bodyText(expanded:true).isEmpty && turn.steps == [
            .note(first),.tools(0..<1),.note(reply),.tools(1..<2),.note(latest),.tools(2..<3)])
        let progressOnly = ChatMessage(Record(["role":"assistant","text":latest,
            "claudeMessages":[["start":0,"toolsBefore":0]],"tools":tools]),index:3)
        let report = progressOnly.presentation(engine:"claude",live:false)
        assert(report.answer.isEmpty && report.bodyText(expanded:false) == latest)
        assert(progressOnly.presentation(engine:"codex",live:false).bodyText(expanded:false).isEmpty)
        let two = [["start":0,"toolsBefore":0],["start":reply.utf16.count+2,"toolsBefore":1]]
        for name in ["Monitor","Agent","request_user_input_async"] {
            let message = ChatMessage(Record(["role":"assistant","text":reply+"\n\n"+latest,
                "claudeMessages":two,"tools":[["name":name]]]),index:4)
            let parts = message.presentation(engine:"claude",live:false)
            assert(parts.bodyText(expanded:false) == message.text, "Independent task rows and questions preserve adjacent words")
            assert(parts.bodyText(expanded:true) == latest)
        }
    }

    static func testAssistantTurns() {
        let intro = "🔎 先检查工作区。"
        let next = "继续验证。"
        let answer = "## 结果\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n下一段"
        let raw = [intro, next, answer].joined(separator:"\n\n")
        let tools: [[String:Any]] = [["id":"a", "name":"Read"], ["id":"b", "name":"Bash", "state":"error"]]
        for engine in ["claude","codex"] {
            let parts: [[String:Any]] = [
                ["start":0,"toolsBefore":0],
                ["start":intro.utf16.count + 2, "toolsBefore":1],
                ["start":intro.utf16.count + next.utf16.count + 4, "toolsBefore":2]
            ]
            let item = ChatMessage(Record(["role":"assistant","text":raw,"tools":tools,engine+"Messages":parts]),index:0)
            let turn = item.presentation(engine:engine, live:false)
            assert(turn.answer == answer)
            assert(turn.steps == [.note(intro), .tools(0..<1), .note(next), .tools(1..<2)])
            assert(item.text == raw)
        }
        let old = ChatMessage(Record(["role":"assistant","text":raw,"tools":tools]),index:1)
        assert(old.presentation(engine:"claude",live:false).answer == raw)
        let invalid = ChatMessage(Record(["text":raw,"codexMessages":[["start":0,"toolsBefore":0],["start":1,"toolsBefore":1]]]),index:2)
        assert(invalid.presentation(engine:"codex",live:false).answer == raw)
        let tag = "<oai-mem-citation>internal</oai-mem-citation>"
        assert(ReplyTurn.visibleCodexText(answer+tag) == answer)
        assert(ReplyTurn.visibleCodexText("`"+tag+"`") == "`"+tag+"`")
        assert(ReplyTurn.visibleCodexText("```xml\n"+tag+"\n```") == "```xml\n"+tag+"\n```")
        assert(ReplyTurn.duration(125400) == "2 分 5 秒")
        let pending = ChatMessage(Record(["text":intro,"codexMessages":[["start":0,"toolsBefore":0,"phase":"commentary"]]]),index:3)
        let partial = pending.presentation(engine:"codex",live:false)
        assert(partial.answer.isEmpty && partial.steps == [.note(intro)])
    }

    @MainActor static func testStreamingParts() {
        for engine in ["codex","claude"] {
            let chat = ThreadState(SessionRow(Record(["engine":engine])))
            chat.draft = "start"
            chat.begin("send")
            func push(_ name:String, _ fields:[String:Any]) {
                _ = chat.consume(Event(name:name,data:Record(fields),cursor:""))
            }
            push("text",["text":"准备检查","codexPhase":engine == "codex" ? "commentary":""])
            push("tool",["id":"a","name":"Bash"])
            push("tool_result",["id":"a","isError":false])
            let live = chat.history.last!.presentation(engine:engine,live:true)
            assert(live.answer.isEmpty && live.steps == [.note("准备检查"), .tools(0..<1)])
            push("text", ["text":"\n\n已完成","claudeMessageStart":engine=="claude","codexPhase":engine=="codex" ? "final_answer":""])
            push("text",["text":"\n\n第二段"])
            push("done",["durationMs":2900])
            let item = chat.history.last!
            assert(item.presentation(engine:engine,live:false).answer == "已完成\n\n第二段")
            assert(item.durationMs == 2900)
        }
    }
    @MainActor static func testLiveCommandSequence() {
        let source = "await tools.example({ value: 'test' })"
        assert(Invocation(Record(["name":"exec","input":["input":source]])).script == source)
        assert(Invocation(Record(["name":"functions.exec_command","input":["cmd":"pwd"]])).script == "pwd")
        for engine in ["claude", "codex"] {
            let chat = ThreadState(SessionRow(Record(["engine":engine])))
            chat.begin("native")
            _ = chat.consume(Event(name:"turn",data:Record(),cursor:""))
            func send(_ name: String, _ body: [String:Any]) {
                _ = chat.consume(Event(name: name, data: Record(body), cursor: ""))
            }
            let name = engine == "claude" ? "Bash" : "shell"
            for i in 0..<13 {
                send("tool", ["id":"t\(i)", "name":name, "partial":true])
                send("tool", ["id":"t\(i)", "name":name, "input":["description":"检查 \(i)", "command":"echo \(i)\npwd"]])
                send("tool_result", ["id":"t\(i)", "output":"done"])
            }
            let toolsOnly = chat.history.last!.presentation(engine:engine,live:true)
            assert(chat.history.last?.tools.count == 13)
            assert(toolsOnly.answer.isEmpty && toolsOnly.steps.count == 1, "consecutive calls should have one visible summary")
            assert(chat.history.last?.tools.first?.label == "检查 0")
            assert(chat.history.last?.tools.first?.script == "echo 0\npwd")
            assert(toolsOnly.steps == [.tools(0..<13)])
            assert(chat.stage.isEmpty)
            send("text", ["text":"继续核对。"])
            send("tool", ["id":"last", "name":name, "input":["command":"pwd"]])
            send("text", ["text":"完成。"])
            let pending = chat.history.last!.presentation(engine:engine,live:true)
            assert(pending.answer.isEmpty)
            assert(pending.steps.suffix(3) == [.note("继续核对。"), .tools(13..<14), .note("完成。")])
            send("done", ["durationMs":5300])
            let final = chat.history.last!.presentation(engine:engine,live:false)
            assert(final.answer == "完成。" && final.steps == [.tools(0..<13), .note("继续核对。"), .tools(13..<14)])
        }
    }
    @MainActor static func testWorkingTranscript() {
        let chat = ThreadState(SessionRow(Record(["engine":"claude","running":true])))
        var calls: [[String:Any]] = [["id":"skill","name":"Skill","state":"done"]]
        for i in 1...8 {
            calls.append(["id":"c\(i)","name":i <= 2 ? "Read":"Bash","state":i == 3 ? "error":"done",
                          "input":["description":"检查目标 \(i)", "command":"hidden"]])
        }
        let item = ChatMessage(Record(["role":"assistant","text":"我先检查。","tools":calls,
                                       "claudeMessages":[["start":0,"toolsBefore":1]],
                                       "claudeActivity":["phase":"waiting"]]),index:1)
        chat.history = [ChatMessage(user:true,text:"开始"),item]
        assert(item.presentation(engine:"claude",live:true).steps == [.tools(0..<1),.note("我先检查。"),.tools(1..<9)])
        let batch = ToolRunLabel(item.tools[1...],live:true)
        assert(batch.text == "正在读取 2 个文件 和 正在运行 6 条命令", "Mixed tool groups should match the live transcript")
        assert(batch.symbol == "wrench" && batch.failures == 1 && !batch.succeeded)
        let previous = ToolRunLabel(item.tools[..<1],live:false)
        assert(previous.text == "已使用 1 个工具" && previous.succeeded)
        assert(chat.progressText == "处理中…")
        let generic = ChatMessage(Record(["role":"assistant","text":"说明\n\n结果","tools":calls,
                                          "workMessages":[["start":0,"toolsBefore":0],["start":4,"toolsBefore":9]]]),index:1)
        assert(generic.presentation(engine:"other",live:true).steps == [.note("说明"),.tools(0..<9),.note("结果")])
        var chunk = ChatMessage(user:false,text:"")
        chunk.appendText(Record(["text":"准备"]))
        chunk.appendText(Record(["text":"\n\n完成","workMessageStart":true]))
        assert(chunk.presentation(engine:"other",live:true).steps == [.note("准备"),.note("完成")])
    }
    @MainActor static func testScriptStages() {
        let chat = ThreadState(SessionRow(Record(["engine":"claude"])))
        chat.begin("stage")
        func event(_ name:String,_ fields:[String:Any]) {
            _ = chat.consume(Event(name:name,data:Record(fields),cursor:""))
        }
        func scripts(_ count:Int) {
            for _ in 0..<count {
                let id = "action-\(chat.history.last!.tools.count)"
                event("tool",["name":"Bash","id":id,"input":["description":"internal title","command":"echo hidden"]])
                event("tool_result",["id":id,"output":"internal output"])
            }
        }
        scripts(1)
        let batch = ToolRunLabel(chat.history[1].tools[...],live:false)
        assert(batch.text == "已运行 1 条命令","A collapsed stage should show counts only")
        event("text",["text":"先检查配置。"])
        scripts(25)
        event("text",["text":"🔎 继续","claudeMessageStart":true])
        event("text",["text":"核对。"])
        scripts(25)
        let expected:[ReplyTurn.Step] = [.tools(0..<1),.note("先检查配置。"),.tools(1..<26),
                                         .note("🔎 继续核对。"),.tools(26..<51)]
        let item = chat.history[1]
        assert(item.presentation(engine:"claude",live:true).steps == expected)
        let stopped = item.presentation(engine:"claude",live:false)
        assert(stopped.answer.isEmpty && stopped.steps == expected, "A progress message before more tools is not a final answer")
        event("text",["text":"检查完成。","claudeMessageStart":true])
        let live = chat.history[1].presentation(engine:"claude",live:true)
        assert(live.steps == expected + [.note("检查完成。")] && live.answer.isEmpty)
        event("done",["finalText":"检查完成。"])
        let final = chat.history[1].presentation(engine:"claude",live:false)
        assert(final.steps == expected && final.answer == "检查完成。")
        assert(chat.history[1].tools[0].script == "echo hidden")
        assert(chat.history[1].tools[0].label == "internal title")
        assert(chat.history[1].tools[0].output == "internal output")
        chat.begin("next")
        event("text",["text":"正在检查。"])
        scripts(2)
        event("done",["finalText":"最终答复。"])
        let result = chat.history.last!.presentation(engine:"claude",live:false)
        assert(result.steps == [.note("正在检查。"),.tools(0..<2)] && result.answer == "最终答复。")
    }
    static func testCompactRuns() {
        func call(_ name: String, _ state: String = "done") -> Invocation {
            Invocation(Record(["name":name,"state":state,"input":[
                "command":"hidden-command", "description":"检查分支", "url":"https://example.org/private?key=secret"
            ]]))
        }
        let web = Array(repeating:call("WebFetch"),count:4)
        let batch = ToolRunLabel(web[...],live:false)
        assert(batch.text == "已搜索网页 4 次" && batch.succeeded)
        let live = ToolRunLabel(web.prefix(3),live:true)
        assert(live.text == "正在进行 3 次网页搜索" && !live.succeeded)
        let mixed = ToolRunLabel([call("mcp__a"),call("mcp__b"),call("WebSearch")][...],live:false)
        assert(mixed.text == "已调用 2 次集成 和 已搜索网页 1 次")
        let command = ToolRunLabel([call("Bash")][...],live:false)
        assert(command.text == "已运行 1 条命令")
        let working = ToolRunLabel([call("Bash"),call("Bash","running")][...],live:true)
        assert(working.text == "正在运行 2 条命令")
        let failed = ToolRunLabel([call("Read","error"),call("Read","interrupted")][...],live:false)
        assert(!failed.succeeded && failed.failures == 1 && failed.missing == 1)
        var item = ChatMessage(user:false,text:"")
        item.tools = [call("Bash"),call("Bash"),call("Agent"),call("Bash"),call("AskUserQuestion")]
        assert(item.presentation(engine:"claude",live:true).steps == [.tools(0..<2),.tools(2..<3),.tools(3..<4),.tools(4..<5)])
    }
    static func testAppearance() {
        let standard = ChatStyle(dark:true)
        assert(standard.size == 14 && standard.mono && standard.column == 960)
        assert(ChatStyle(dark:false,points:4, width:"full").size == 12)
        assert(ChatStyle(dark:false,points:100,width:"comfortable").column == 736)
        assert(standard.canvas != ChatStyle(dark:false).canvas)
        assert(standard.bubble != standard.canvas)
    }

    static func testChatColumn() {
        // The rail is an overlay. Loading the index cannot move the column.
        for width in ["comfortable", "wide", "full"] {
            let limit = ChatStyle(dark: true, width: width).column
            for pane: CGFloat in [450, 543, 800, 1024, 1063, 1440] {
                let column = ChatColumn(viewport: pane, limit: limit)
                let trailing = pane - column.leading - column.width
                assert(column.width == min(pane - 32, limit))
                assert(column.leading >= 16 && column.leading == trailing)
                assert(column.transcriptLeading == column.leading + 5)
                assert(pane - column.transcriptLeading - column.transcriptWidth ==
                       max(trailing, pane >= 512 ? 36 : 0) + 5)
                let welcome = ChatColumn(viewport: pane, limit: limit, welcome: true)
                assert(welcome.width == min(670, pane - 52))
                assert(2 * welcome.leading + welcome.width == pane)
            }
        }
    }

    @MainActor static func testReplyProxy() {
        let recorded = Record(["role":"assistant","proxyName":"  Demo One ",
                               "claudeUsage":["model":"sample","reported":true,"input":12,"output":3]])
        let item = ChatMessage(recorded,index:1)
        assert(item.model == "sample" && item.footerModel(engine:"claude") == "Demo One:sample")
        assert(item.footerModel(engine:"codex") == "sample")
        let old = ChatMessage(Record(["role":"assistant","claudeUsage":["model":"legacy","reported":true]]),index:3)
        assert(old.footerModel(engine:"claude") == "代理未知:legacy")
        let chat = ThreadState(SessionRow(Record(["engine":"claude"])))
        chat.begin("first")
        _ = chat.consume(Event(name:"done",data:recorded,cursor:""))
        assert(chat.history.last?.footerModel(engine:"claude") == "Demo One:sample")
        chat.account = "demo-b"
        chat.model = "next"
        assert(chat.history.last?.footerModel(engine:"claude") == "Demo One:sample")
    }

    @MainActor static func testReplyUsage() {
        for engine in ["claude","codex"] {
            let stats: [String:Any] = ["model":"sample","reported":true,"input":1200,"cached":900,
                                       "output":34,"estimateUsd":0.078351576,
                                       engine == "claude" ? "cacheWrite":"reasoning":12]
            let data = Record([engine + "Usage":stats, "timestamp":"2026-01-02T03:04:05Z",
                               "tools":[["name":"Bash","state":"done"]], "usage":["output":77777]])
            let item = ChatMessage(data,index:0)
            assert(item.usage == "\(1234.formatted()) tokens", "Include input and output exactly once")
            assert(item.apiEstimate == "API 估算 $0.0784" && item.usageDetail.contains(item.apiEstimate))
            assert(item.usageDetail.contains(engine == "claude" ? "缓存写入 12":"推理 12"))
            assert(item.model == "sample" && !item.configuredModel && item.text.isEmpty)
            let chat = ThreadState(SessionRow(Record(["engine":engine])))
            chat.begin("send")
            _ = chat.consume(Event(name:"done",data:data,cursor:""))
            let done = chat.history.last!
            assert(done.usage == item.usage && done.usageDetail == item.usageDetail)
            assert(done.timestamp == item.timestamp && done.time == item.time)
        }
        func reply(_ stats: [String:Any]) -> ChatMessage {
            ChatMessage(Record(["claudeUsage":stats]), index:0)
        }
        let partial = reply(["output":9])
        assert(partial.usage == "9 输出 tokens" && partial.apiEstimate.isEmpty)
        assert(reply(["model":"sample"]).usage.isEmpty)
        assert(reply(["input":10,"output":0,"estimateUsd":0.00001]).apiEstimate == "API 估算 < $0.0001")
        assert(reply(["input":10,"output":0,"estimateUsd":0.0]).apiEstimate == "API 估算 $0.0000")
        assert(reply(["model":"multiple","reported":true]).model == "多个模型")
        let configured = ChatMessage(Record(["codexUsage":["model":"sample"]]),index:0)
        assert(configured.configuredModel && configured.usageDetail.isEmpty)
        let unpriced = reply(["input":20,"output":8,"estimateUsd":NSNull()])
        assert(unpriced.usage == "28 tokens" && unpriced.apiEstimate.isEmpty)
        let legacy = ChatMessage(Record(["usage":["input":1000,"output":200],"cost":0.5]),index:0)
        assert(legacy.usage.isEmpty && legacy.apiEstimate.isEmpty)
    }

    @MainActor static func testQuestionNavigation() {
        for current in 0..<111 {
            let ticks = Question.ticks(count:111, height:650, active:current)
            assert(ticks.count == 20 && ticks.first == 0 && ticks.last == 110)
            assert(ticks.contains(current) && Set(ticks).count == ticks.count && ticks.sorted() == ticks)
        }
        assert(Question.ticks(count:0, height:99, active:0).isEmpty)
        let chat = ThreadState(SessionRow(Record()))
        chat.before = 124
        chat.history = [ChatMessage(user:true,text:"继续"),ChatMessage(user:false,text:"回复"),ChatMessage(user:true,text:"继续")]
        assert(Question.loaded(in:chat).map(\.id) == [124,126])
    }
}
