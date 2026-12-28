import Foundation

@main struct ClientTests {
    @MainActor static func main() async throws {
        try testEndpointIsLoopbackEvenWithBadPortOrHost()
        try testStreamFrames()
        try await testNewAndRunningRequests()
        try await testEventsBoundToOneTurn()
        await testFilteringAndDrafts()
        testMarkdownBlocks()
        testTableBoundaries()
        print("7 client checks passed")
        if let argument = CommandLine.arguments.dropFirst().first, let port = Int(argument) {
            let workspace = Workspace(panel: Panel(endpoint: Endpoint(port: port)))
            workspace.connected = true
            workspace.ready = true
            let chat = workspace.selected
            chat.row.cwd = NSTemporaryDirectory()
            chat.draft = "sample"
            workspace.send(chat)
            for _ in 0..<100 where chat.sending { try await Task.sleep(for: .milliseconds(100)) }
            assert(chat.finished && !chat.sending && chat.error.isEmpty)
            assert(chat.history.last?.text == "part one plus two")
        }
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
        thread.row.id = "session"
        thread.row.engine = "codex"
        thread.row.target = StopTarget("job-a","turn-a")
        thread.row.running = true
        let queue = thread.payload(message:"second")
        assert(queue["jobId"] as? String == "job-a")
        assert(queue["mode"] as? String == "queue")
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
        workspace.selected.draft = "unsent"
        workspace.compose()
        assert(workspace.selected.draft == "unsent")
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
}
