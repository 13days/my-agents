import AppKit
import Observation
import UniformTypeIdentifiers

@Observable @MainActor
final class Workspace {
    let panel: Panel
    var rows: [SessionRow] = []
    var engines = [Engine.claude]
    var routes = Record()
    var connected = false
    var loading = false
    var build = ""
    var failure = ""
    var ready = false
    var selected: ThreadState
    var search = ""
    var filter = "全部"
    var focusSearch = false
    var tabs: [String] = []
    var origins: [String:ForkOrigin] = [:]
    var side: ThreadState?
    var sideFocused = false
    var activeChat: ThreadState { sideFocused ? side ?? selected : selected }
    private var navigation = 0
    private var activeIDs = Set<String>()
    private var chats: [String:ThreadState] = [:]
    private var newChat: ThreadState
    private var refreshing = false
    private var initialDirectory = ""
    private var fallbackEngine = "claude"
    private var lastDirectory = Date.distantPast
    private var polling = false

    init(panel: Panel = Panel()) {
        self.panel = panel
        let t = ThreadState(SessionRow(Record()))
        t.row.cwd = UserDefaults.standard.string(forKey: "directory") ?? ""
        newChat = t
        selected = t
    }

    var recentFolders: [String] {
        var found = Set<String>()
        let candidates = [initialDirectory] + rows.filter { $0.machine == "local" }.map(\.cwd)
        var folders: [String] = []
        for path in candidates where !path.isEmpty && found.insert(path).inserted {
            if FileManager.default.fileExists(atPath: path) { folders.append(path) }
            if folders.count == 8 { break }
        }
        return folders
    }

    var filtered: [SessionRow] {
        let term = search.trimmed
        return rows.filter { row in
            if filter == "运行中" && !row.running { return false }
            if filter == "收藏" && !row.favorite { return false }
            return term.isEmpty || [row.title, row.cwd, row.engine, row.branch].contains { $0.localizedCaseInsensitiveContains(term) }
        }.sorted {
            if ($0.pin > 0) != ($1.pin > 0) { return $0.pin > 0 }
            if $0.pin != $1.pin { return $0.pin > $1.pin }
            return $0.last > $1.last
        }
    }

    func engine(_ id: String) -> Engine {
        engines.first { $0.id == id } ?? Engine(id: id, label: id == "codex" ? "Codex" : id)
    }

    func start() async {
        guard !polling else { return }
        polling = true
        defer { polling = false }
        await reload()
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(NSApp.isActive ? 5 : 16)) } catch { return }
            if !connected || Date().timeIntervalSince(lastDirectory) > 60 {
                await reload(discover: !ready)
            } else {
                await activity()
            }
        }
    }

    private func loadProfile(discover: Bool) async {
        async let proxy = panel.json("proxy/sessions")
        if discover {
            async let folders = panel.json("workspaces")
            if let info = try? await panel.json("health") {
                build = String(info.object("build").string("gitCommit").prefix(7))
            }
            if let config = try? await folders {
                initialDirectory = config.object("config").object("defaults").string(config.string("selfId").or("local"))
            }
            if newChat.row.cwd.isEmpty { newChat.row.cwd = initialDirectory.or(NSHomeDirectory()) }
        }
        if let result = try? await proxy { routes = result }
        if discover, let result = try? await panel.json("engines") {
            let installed = result.list("engines").filter { $0.fields["cli"] is [String:Any] }
                .map { Engine(id: $0.string("id"), label: $0.string("label")) }
            if !installed.isEmpty { engines = installed }
            let preference = UserDefaults.standard.string(forKey: "engine") ?? result.string("default")
            fallbackEngine = engines.contains { $0.id == preference } ? preference : engines[0].id
            if !ready && newChat.isNew { newChat.row.engine = fallbackEngine }
        }
    }

    func reload(discover: Bool = true) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            // First paint doesn't wait for CLI detection or account discovery.
            async let library = panel.json("sessions", ["cachedPeers":"1"])
            async let profile: Void = loadProfile(discover: discover)
            let source = try await library
            var list = source.list("items").map(SessionRow.init).filter { !$0.id.isEmpty }
            for (id, chat) in chats where (chat.sending || chat === side || chat === selected) && !list.contains(where: { $0.id == id }) {
                list.append(chat.row)
            }
            activeIDs = Set(list.filter(\.running).map(\.id))
            for i in list.indices {
                if let thread = chats[list[i].id] {
                    if thread.sending { list[i].running = true }
                    thread.row = list[i]
                }
            }
            rows = list
            lastDirectory = .now
            connected = true
            failure = ""
            if !selected.isNew, !selected.sending { await load(selected) }
            if let side, !side.sending { await load(side) }
            await profile
            ready = true
        } catch {
            if !Task.isCancelled {
                failure = "无法同步本机面板 · " + error.localizedDescription
                connected = false
            }
        }
    }

    func activity() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        do {
            let status = try await panel.json("chat/status", ["cluster":"1"])
            let ids = Set(status.fields["running"] as? [String] ?? [])
            let change = activeIDs != ids
            activeIDs = ids
            if change { await reload(discover: false) }
            else {
                for chat in [selected,side].compactMap({ $0 }) where !chat.sending && ids.contains(chat.row.id) {
                    await load(chat)
                }
            }
        } catch {
            if !Task.isCancelled { connected = false; failure = "与本机面板的连接已断开" }
        }
    }

    func compose(in directory: String? = nil) {
        if newChat.sending || newChat.awaitingReceipt || !newChat.isNew {
            newChat = ThreadState(SessionRow(Record()))
            newChat.row.engine = fallbackEngine
            newChat.row.cwd = UserDefaults.standard.string(forKey: "directory") ?? initialDirectory.or(NSHomeDirectory())
        }
        if let directory { setDirectory(directory, on: newChat) }
        navigation += 1
        if selected !== newChat { release(selected) }
        selected = newChat
        focus(newChat)
    }

    func setDirectory(_ path: String, on chat: ThreadState) {
        chat.row.cwd = path
        UserDefaults.standard.set(path, forKey: "directory")
    }

    func directoryPicker(_ chat: ThreadState) {
        let dialog = NSOpenPanel()
        dialog.canChooseDirectories = true
        dialog.canChooseFiles = false
        dialog.canCreateDirectories = true
        dialog.prompt = "选择项目"
        if !chat.row.cwd.isEmpty { dialog.directoryURL = URL(fileURLWithPath: chat.row.cwd) }
        if dialog.runModal() == .OK, let url = dialog.url { setDirectory(url.path, on: chat) }
    }

    func setEngine(_ engine: String, on chat: ThreadState) {
        chat.row.engine = engine
        chat.account = nil; chat.model = ""; chat.effort = ""
        fallbackEngine = engine
        UserDefaults.standard.set(engine, forKey: "engine")
    }

    private func release(_ old: ThreadState) {
        // Retain in-flight state and per-session drafts, not a copy of every transcript.
        if !old.isNew, !old.sending, !old.awaitingReceipt {
            old.requestGeneration += 1
            old.loading = false
            old.history = []
            if old.draft.isEmpty && old.pictures.isEmpty && old.error.isEmpty && old.account == nil &&
                old.model.isEmpty && old.effort.isEmpty && old.reply == nil && old.sideDraft == nil && old.pendingFork == nil {
                chats.removeValue(forKey: old.row.id)
            }
        }
    }

    func focus(_ chat: ThreadState) {
        guard isOpen(chat) else { return }
        sideFocused = side === chat
        chat.focusInput += 1
    }

    func isOpen(_ chat: ThreadState) -> Bool { selected === chat || side === chat }

    func select(_ row: SessionRow) {
        if let side, row.id == side.row.id { focus(side); return }
        if selected.row.id == row.id { focus(selected); return }
        let thread = chats[row.id] ?? ThreadState(row)
        present(thread)
        if !thread.sending { Task { await self.load(thread) } }
    }

    private func present(_ thread: ThreadState) {
        navigation += 1
        release(selected)
        selected = thread
        chats[thread.row.id] = thread
        if !tabs.contains(thread.row.id) { tabs.append(thread.row.id) }
        focus(thread)
    }

    func closeTab(_ id: String) {
        guard let index = tabs.firstIndex(of:id) else { return }
        tabs.remove(at:index)
        guard selected.row.id == id else { return }
        if !tabs.isEmpty, let row = rows.first(where: { $0.id == tabs[min(index,tabs.count-1)] }) {
            select(row)
        } else if side != nil { promoteSide() }
        else { compose() }
    }

    func closeSide() {
        guard let side else { return }
        navigation += 1
        self.side = nil
        release(side)
        focus(selected)
    }

    func promoteSide() {
        guard let side else { return }
        self.side = nil
        present(side)
    }

    func load(_ thread: ThreadState, earlier: Bool = false) async {
        guard !thread.isNew, !thread.sending, !thread.loading else { return }
        let generation = thread.requestGeneration
        thread.loading = true
        defer { if generation == thread.requestGeneration { thread.loading = false } }
        var query = ["source":"transcript","view":"chat","limit":String(earlier ? 12 : max(6,thread.history.count))]
        if earlier { query["before"] = String(thread.before) }
        else if !thread.revision.isEmpty && !thread.history.isEmpty { query["since"] = thread.revision }
        do {
            let page = try await panel.json("sessions/\(thread.row.id)/messages", query)
            guard generation == thread.requestGeneration else { return }
            if page.flag("unchanged"), query["since"] != nil { return }
            guard page.string("id") == thread.row.id else {
                throw PanelError(message:"原生会话记录尚未同步")
            }
            let start = page.integer("historyBefore")
            let messages = page.list("messages").enumerated().map { i, row in
                var item = ChatMessage(row, index: start + i)
                if page.flag("checkpoint") || page.flag("liveReplay") { item.assistantIndex = nil }
                return item
            }
            if earlier {
                guard start + messages.count == thread.before else { throw PanelError(message:"历史位置已变化，请刷新后重试") }
                thread.history.insert(contentsOf: messages, at: 0)
            } else {
                if thread.lastLoaded == .distantPast {
                    thread.model = page.string("modelChoice")
                    thread.effort = page.string("effort")
                }
                thread.revision = page.flag("liveReplay") || page.flag("checkpoint") ? "" : page.string("revision")
                if !messages.isEmpty || thread.history.isEmpty { thread.history = messages }
            }
            thread.before = start
            thread.lastLoaded = .now
        } catch {
            if generation == thread.requestGeneration { thread.error = "读取会话失败 · " + error.localizedDescription }
        }
    }

    func expand(_ message: ChatMessage, in chat: ThreadState) async {
        let key = message.detail.string("key")
        guard !key.isEmpty else { return }
        do {
            let data = try await panel.json("sessions/\(chat.row.id)/messages", [
                "source":"transcript", "view":"chat-detail", "before":String(message.detail.integer("before")), "limit":"1"])
            guard let result = data.list("messages").first, result.object("detailRef").string("key") == key,
                  let index = chat.history.firstIndex(where: { $0.id == message.id && $0.detail.string("key") == key }) else {
                throw PanelError(message: "消息已更新，请刷新后再试")
            }
            chat.history[index] = ChatMessage(result, index: message.detail.integer("before") - 1)
        } catch { chat.error = error.localizedDescription }
    }

    func accounts(_ chat: ThreadState) -> [Record] {
        routes.list("accounts").filter {
            $0.flag("enabled") && $0.string("engine") == (chat.row.engine == "deepseek" ? "claude" : chat.row.engine)
        }
    }

    func pin(_ chat: ThreadState) -> String {
        if let value = chat.account { return value }
        let id = chat.row.id.lowercased()
        return chat.row.engine == "codex" ? routes.object("codexRouting").object("pins").string(id) : routes.object("routes").string(id)
    }

    func accountLabel(_ chat: ThreadState) -> String {
        let route = chat.row.engine == "codex" ? routes.object("codexRouting") : routes
        let selection = pin(chat).or(route.string("mode") == "manual" ? route.string("selected") : "")
        return accounts(chat).first { $0.string("id") == selection }?.string("name") ?? "跟随面板"
    }

    func update(_ row: SessionRow, action: String, value: Any) async {
        let key = action == "pin" ? "pinned" : action == "favorite" ? "favorite" : "title"
        let suffix = key == "title" ? "" : "/\(action)"
        do {
            try await panel.json("sessions/\(row.id)" + suffix, method: key == "title" ? "PATCH" : "PUT", body: [key:value])
            await reload()
        } catch { failure = error.localizedDescription }
    }
}

extension Workspace {
    func send(_ chat: ThreadState) {
        guard ready, connected, !chat.sending, !chat.awaitingReceipt, !chat.draft.trimmed.isEmpty || !chat.pictures.isEmpty else { return }
        if chat.isNew && !FileManager.default.fileExists(atPath: chat.row.cwd) {
            chat.error = "请先选择可用的工作目录"
            return
        }
        if chat.row.running && chat.row.target == nil {
            chat.error = "当前运行任务无法在这里追加，请打开面板确认"
            return
        }
        let id = UUID().uuidString.lowercased()
        let content = chat.payload(message: id)
        let draft = chat.draft
        let reply = chat.reply
        chat.begin(id)
        Task {
            do {
                try await panel.events("chat", body: content) { try self.receive($0, chat) }
                if !chat.finished { await self.recover(chat) }
            } catch let error as PanelError where error.rejected {
                chat.error = error.message
                if chat.history.count >= 2 {
                    let pending = chat.history[chat.history.count - 2]
                    if chat.draft.isEmpty { chat.draft = draft }
                    else if !draft.isEmpty { chat.draft = draft + "\n\n" + chat.draft }
                    if chat.reply == nil { chat.reply = reply }
                    chat.pictures = pending.images
                    chat.history.removeLast(2)
                }
            } catch {
                chat.error = error.localizedDescription
                await self.recover(chat)
            }
            await self.complete(chat)
        }
    }

    private func receive(_ event: Event, _ chat: ThreadState) throws -> Bool {
        if event.name == "meta" {
            try chat.bind(event.data)
            chats[chat.row.id] = chat
            if chat === selected && !tabs.contains(chat.row.id) { tabs.append(chat.row.id) }
            if let index = rows.firstIndex(where: { $0.id == chat.row.id }) { rows[index] = chat.row }
            else { rows.insert(chat.row, at: 0) }
            return false
        }
        return chat.consume(event)
    }

    private func complete(_ chat: ThreadState) async {
        chat.sending = false
        chat.permission = nil
        chat.stage = ""
        if chat.finished { chat.row.running = false }
        if !chat.awaitingReceipt { await reload(discover: false) }
    }

    func checkReceipt(_ chat: ThreadState) async {
        guard !chat.sending, chat.awaitingReceipt else { return }
        chat.sending = true
        await recover(chat)
        await complete(chat)
    }

    // Only the initial action may POST. Loss of a response never proves rejection.
    private func recover(_ chat: ThreadState) async {
        chat.awaitingReceipt = true
        chat.stage = "核对投递状态"
        for delay in [1, 3] {
            do {
                try await Task.sleep(for: .seconds(delay))
                var query = ["messageId":chat.messageID, "machineId":chat.row.machine]
                if !chat.isNew { query["sessionId"] = chat.row.id }
                if !chat.job.isEmpty { query["jobId"] = chat.job }
                let receipt = try await panel.json("chat/receipt", query)
                guard receipt.string("delivery") == "accepted", receipt.string("messageId") == chat.messageID else { continue }
                try chat.bind(receipt)
                chats[chat.row.id] = chat
                chat.error = ""
                chat.awaitingReceipt = false
                if chat.cursor.isEmpty {
                    // The first connection failed before the first journal event.
                    chat.cursor = chat.job + ":0"
                }
                try await panel.events("chat/\(chat.row.id)/events", query: [
                    "machineId":chat.row.machine, "jobId":chat.job, "after":chat.cursor
                ]) { try self.receive($0, chat) }
                if chat.finished { return }
            } catch { continue }
        }
        if chat.awaitingReceipt {
            chat.error = chat.error.components(separatedBy: "。投递状态待核对")[0].or("未收到回执") + "。投递状态待核对，未自动重发。"
        } else {
            chat.error = "任务已接收，实时连接中断。可刷新查看执行记录。"
        }
    }

    func stop(_ target: StopTarget, in chat: ThreadState) async {
        guard chat.stop == target else { return }
        do {
            let response = try await panel.json("chat/\(chat.row.id)/stop", method: "POST", body: target.body)
            if !response.flag("stopped") { chat.error = "未确认停止，已重新读取任务状态" }
        } catch { chat.error = "停止结果未确认 · " + error.localizedDescription }
        await reload()
    }

    func answer(_ permission: Record, allow: Bool, in chat: ThreadState) async {
        let request = permission.string("id")
        guard chat.permission?.string("id") == request, !request.isEmpty, !chat.job.isEmpty else { return }
        chat.permission = nil
        do {
            try await panel.json("chat/\(chat.row.id)/permission", method:"POST",
                body:["jobId":chat.job, "id":request, "behavior":allow ? "allow" : "deny"])
        } catch { chat.error = "授权结果未确认，请打开面板核对" }
    }

    func attach(_ chat: ThreadState) {
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.png,.jpeg,.gif,.webP]
        picker.allowsMultipleSelection = true
        if picker.runModal() == .OK {
            for url in picker.urls {
                guard let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType,
                      let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 5 * 1024 * 1024,
                      let bytes = try? Data(contentsOf: url), !bytes.isEmpty else {
                    chat.error = "请使用不超过 5 MB 的 PNG、JPEG、GIF 或 WebP 图片"; break
                }
                guard chat.pictures.count < 20, chat.pictures.reduce(0, { $0 + $1.data.count }) + bytes.count <= 20 * 1024 * 1024 else {
                    chat.error = "每条消息最多 20 张图片，合计不超过 20 MB"; break
                }
                chat.pictures.append(Picture(mime: type, data: bytes))
            }
        }
    }
}

extension Workspace {
    func quote(_ text: String, item: ChatMessage, in chat: ThreadState) {
        guard !text.trimmed.isEmpty else { return }
        chat.reply = ReplyQuote(itemID:item.id, agent:item.user ? nil : engine(chat.row.engine).label, text:text)
        focus(chat)
    }

    func askBeside(_ chat: ThreadState, at point: ForkPoint, preview: String) {
        guard chat.pendingFork == nil else { return }
        if let draft = chat.sideDraft, draft.point.index != point.index && !draft.text.trimmed.isEmpty {
            chat.error = "请先发送或取消已填写的旁支问题"
        } else if chat.sideDraft?.point.index != point.index {
            chat.sideDraft = SideDraft(point:point, preview:preview)
        }
        focus(chat)
    }

    func canSubmit(_ chat: ThreadState) -> Bool {
        guard ready, connected, chat.pendingFork == nil else { return false }
        if let draft = chat.sideDraft { return !draft.text.trimmed.isEmpty }
        if chat.supportsFork && ForkCommand.parse(chat.draft) != nil { return true }
        return !chat.sending && !chat.awaitingReceipt && (!chat.draft.trimmed.isEmpty || !chat.pictures.isEmpty)
            && (!chat.row.running || chat.row.target != nil)
    }

    func submit(_ chat: ThreadState) {
        guard isOpen(chat), canSubmit(chat) else { return }
        if let draft = chat.sideDraft {
            guard !draft.text.trimmed.isEmpty else { return }
            startFork(chat, at:draft.point, side:true, question:draft.text.trimmed)
            return
        }
        guard ["claude","codex"].contains(chat.row.engine), let command = ForkCommand.parse(chat.draft) else {
            send(chat)
            return
        }
        guard chat.pictures.isEmpty else {
            chat.error = "分叉命令不能携带图片，请先移除图片"
            return
        }
        guard let point = chat.latestFork else {
            chat.error = "请等待第一条完整答复写入会话记录，再从该回复分叉"
            return
        }
        switch command {
        case .fork: startFork(chat, at:point, command:chat.draft)
        case .side(let question): startFork(chat, at:point, side:true, question:question, command:chat.draft)
        }
    }

    func startFork(_ source: ThreadState, at point: ForkPoint, side beside: Bool = false,
                   question: String = "", command: String? = nil) {
        guard isOpen(source), source.supportsFork, source.pendingFork == nil else { return }
        guard ready && connected else { source.error = "请先连接面板"; return }
        let parent = source.row
        let epoch = navigation
        let title = "⑂ " + (question.isEmpty ? parent.title : question.replacingOccurrences(of:"\n", with:" "))
        source.pendingFork = point.index
        chats[parent.id] = source
        source.error = ""
        Task {
            defer { source.pendingFork = nil }
            do {
                let row = try await panel.fork(from:parent, at:point, title:title)
                guard chats[row.id] == nil else { throw PanelError(message:"分支已在其他位置打开") }
                let branch = ThreadState(row)
                await load(branch)
                // Claude's history worker caches its file list for two seconds.
                // Only retry an empty read, never the fork or the question.
                if row.engine == "claude" {
                    for delay in [200, 500, 800, 700] {
                        guard branch.history.isEmpty, branch.error.isEmpty, navigation == epoch else { break }
                        try await Task.sleep(for:.milliseconds(delay))
                        await load(branch)
                    }
                }
                // No writes on an ambiguous receipt, a changed destination, or
                // a tab switch. Never fall back to submitting on the source.
                guard branch.error.isEmpty, let last = branch.history.last, last.assistantIndex == point.index,
                      last.rawTimestamp == point.timestamp, last.text.utf8.elementsEqual(point.text.utf8),
                      !last.interrupted, chats[row.id] == nil, !rows.contains(where: { $0.id == row.id && $0.running }) else {
                    throw PanelError(message:"分支已创建，末条回复尚未核对成功。请在会话列表查看")
                }
                if !rows.contains(where: { $0.id == row.id }) { rows.insert(row, at:0) }
                origins[row.id] = ForkOrigin(sourceID:parent.id, through:point.index)
                guard epoch == navigation, isOpen(source), source.row.id == parent.id,
                      source.row.engine == parent.engine, !Task.isCancelled,
                      command == nil || source.draft == command else {
                    source.error = "分支已创建，原窗口或草稿已变化，未发送消息"
                    return
                }
                if !tabs.contains(parent.id), selected === source { tabs.append(parent.id) }
                if beside {
                    if let old = side {
                        if !tabs.contains(old.row.id) { tabs.append(old.row.id) }
                        release(old)
                    }
                    navigation += 1
                    side = branch
                    chats[row.id] = branch
                    focus(branch)
                } else {
                    let index = tabs.firstIndex(of:parent.id).map { $0 + 1 } ?? tabs.count
                    tabs.insert(row.id,at:index)
                    present(branch)
                }
                if !question.isEmpty {
                    branch.draft = question
                    guard ready, connected else {
                        branch.error = "分支已创建，连接中断，问题保留在分支草稿中"
                        return
                    }
                    send(branch)
                }
                if let command, source.draft == command { source.draft = "" }
                if beside && command == nil { source.sideDraft = nil }
            } catch {
                source.error = error.localizedDescription + "。未发送消息，请先核对会话列表。"
                lastDirectory = .distantPast
            }
        }
    }
}
