import AppKit
import Observation
import UniformTypeIdentifiers

enum SessionGroup: String {
    case pinned = "置顶"
    case recent = "最近对话"
}

struct ProjectScope: Hashable {
    let machine: String
    let path: String
    var label: String { path.lastFolder.or(path) + (machine == "local" ? "" : " · " + machine) }
}

extension SessionRow {
    var group: SessionGroup { pin > 0 ? .pinned : .recent }
    var projectScope: ProjectScope { ProjectScope(machine:machine,path:repository.or(cwd)) }
}

private struct PageKey: Hashable {
    let session: String, machine: String, engine: String, job: String, message: String
    init(_ row: SessionRow) {
        session = row.id; machine = row.machine; engine = row.engine
        job = row.target?.job ?? ""; message = row.target?.message ?? ""
    }
}

@Observable @MainActor
final class Workspace {
    let panel: Panel
    let shortcuts: ShortcutMap
    var renaming: SessionRow?
    var rows: [SessionRow] = []
    var engines = [Engine.claude]
    var routes = Record()
    var connected = false
    var loading = false
    var build = ""
    var failure = ""
    var ready = false
    var selected: ThreadState
    var folded: Set<SessionGroup> = []
    var search = "" { didSet { if !search.isEmpty { folded.removeAll() } } }
    var filter = "全部" { didSet { if filter != oldValue { folded.removeAll() } } }
    var projectFilter: ProjectScope? { didSet { folded.removeAll() } }
    var engineFilter = "" { didSet { folded.removeAll() } }
    var focusSearch = false
    var showingSwitcher = false
    var origins: [String:ForkOrigin] = [:]
    var side: ThreadState?
    private(set) var sideFocused = false
    var activeChat: ThreadState { sideFocused ? side ?? selected : selected }
    private var navigation = 0
    private var visited: [String] = []
    private var nextVisits: [String] = []
    private(set) var recents: [String] = []
    private(set) var unread: Set<String> = []
    @ObservationIgnored private var replySeen: [String:Date] = [:]
    @ObservationIgnored private let openedAt = Date()
    @ObservationIgnored private weak var viewing: ThreadState?
    @ObservationIgnored private var viewingSince = Date()
    @ObservationIgnored private var lastLeft: [String:Date] = [:]

    // Use the executor's successful reply receipts, never a spinner transition.
    func noteReplies(_ sources:[Record], foreground:Bool, now:Date = .now) {
        replySeen = replySeen.filter { now.timeIntervalSince($0.value) < 180 }
        for source in sources where !source.flag("unavailable") {
            for item in source.list("replies") {
                let id = item.string("id"), session = item.string("sessionId")
                guard !id.isEmpty, !session.isEmpty, replySeen[id] == nil,
                      let age = (item.fields["ageMs"] as? NSNumber)?.doubleValue,
                      (0...120000).contains(age),
                      rows.contains(where:{ $0.id == session && $0.engine == item.string("engine") }) else { continue }
                replySeen[id] = now
                let completed = now.addingTimeInterval(-age/1000)
                guard completed > (lastLeft[session] ?? openedAt) else { continue }
                if !foreground || activeChat.row.id != session {
                    unread.insert(session)
                } else if viewing === activeChat, completed < viewingSince {
                    // The reader returned between completion and the next status poll.
                    requestReplyStart(activeChat)
                }
            }
        }
    }

    func leaveConversation() {
        guard let chat = viewing else { return }
        if !chat.isNew {
            lastLeft[chat.row.id] = .now
            if chat.openReplySince != nil {
                unread.insert(chat.row.id)
                chat.openReplySince = nil
            }
        }
        viewing = nil
    }

    func viewConversation(_ chat: ThreadState) {
        guard isOpen(chat) else { return }
        sideFocused = side === chat
        if viewing !== chat {
            leaveConversation()
            viewing = chat
            viewingSince = .now
        }
        if unread.remove(chat.row.id) != nil { requestReplyStart(chat) }
    }

    private func requestReplyStart(_ chat: ThreadState) {
        chat.openReplySince = viewingSince
        // Newly mounted conversations already fetch the latest page in select().
        if chat.refreshGate != nil, chat.lastLoaded < viewingSince, !chat.sending {
            Task { if self.activeChat === chat && chat.openReplySince != nil { await self.load(chat) } }
        }
    }
    func markAllRead() {
        unread.removeAll()
        viewing?.openReplySince = nil
    }
    func showUnread() {
        if let row = rows.first(where:{unread.contains($0.id)}) { select(row) }
    }
    private var activeIDs = Set<String>()
    private var backgroundByMachine: [String:Set<String>] = [:]
    private struct BackgroundWork: Equatable {
        let ids: Set<String>
        let job: String
        let schedules: [SessionSchedule]
    }
    private var backgroundWork: [String:[String:BackgroundWork]] = [:]

    // Only the execution node can distinguish a handle kept alive by a
    // monitor from a user turn. A missing stop target says nothing about it.
    @discardableResult
    func noteBackground(_ sources:[Record], running:Set<String>) -> Bool {
        var next: [String:Set<String>] = [:]
        var work: [String:[String:BackgroundWork]] = [:]
        for source in sources where !source.flag("unavailable") {
            let machine = source.string("id")
            guard !machine.isEmpty, let active = source.fields["running"] as? [String] else { continue }
            let known = Set(active).intersection(running)
            let only = Set(source.fields["backgroundOnly"] as? [String] ?? []).intersection(known)
            if !only.isEmpty { next[machine] = only }
            for entry in source.list("backgroundWork") {
                let id = entry.string("sessionId")
                guard known.contains(id), let tasks = entry.fields["ids"] as? [String], !tasks.isEmpty else { continue }
                let job = only.contains(id) ? entry.string("joinJobId") : ""
                let ids = Set(tasks)
                let schedules = SessionSchedule.read(entry.list("schedules"),active:ids)
                work[machine,default:[:]][id] = BackgroundWork(ids:ids,job:job,schedules:schedules)
            }
        }
        if work != backgroundWork { backgroundWork = work }
        guard next != backgroundByMachine else { return false }
        backgroundByMachine = next
        return true
    }

    func isBackgroundOnly(_ row:SessionRow) -> Bool {
        row.running && row.target == nil && backgroundByMachine[row.machine]?.contains(row.id) == true &&
            chats[row.id]?.sending != true
    }

    func activeTaskIDs(_ row:SessionRow) -> Set<String> {
        guard row.running, connected else { return [] }
        return backgroundWork[row.machine]?[row.id]?.ids ?? []
    }

    func activeSchedules(_ row:SessionRow) -> [SessionSchedule] {
        guard row.running, connected, row.engine == "claude" else { return [] }
        return backgroundWork[row.machine]?[row.id]?.schedules ?? []
    }

    func canAskDuringBackground(_ chat:ThreadState) -> Bool { backgroundJob(chat) != nil }

    private func backgroundJob(_ chat:ThreadState) -> String? {
        let row = chat.row
        guard connected, row.engine == "claude", !chat.nativeAttached, !chat.sending, isBackgroundOnly(row),
              let work = backgroundWork[row.machine]?[row.id], !work.job.isEmpty else { return nil }
        return work.job
    }

    private var chats: [String:ThreadState] = [:]
    @ObservationIgnored private(set) var positions: [String:ReadingPosition] = [:]
    private var newChat: ThreadState
    private var refreshing = false
    private var initialDirectory = ""
    private var fallbackEngine = "claude"
    private var lastDirectory = Date.distantPast
    private var polling = false
    // Only compact, revisioned transcript pages. Never store a live controller,
    // a draft, expanded tool results or an entire paginated conversation here.
    @ObservationIgnored private var recentPages: [(key:PageKey, page:ChatPage, date:Date)] = []
    @ObservationIgnored private var warming: [PageKey:Task<ChatPage?,Error>] = [:]
    private var didWarm = false

    private func remember(_ page: ChatPage, for key: PageKey) {
        recentPages.removeAll { $0.key == key }
        guard !page.revision.isEmpty, !page.messages.isEmpty, page.messages.count <= 24,
              page.byteCount <= 2 * 1024 * 1024 else { return }
        recentPages.insert((key,page,.now), at:0)
        if recentPages.count > 6 { recentPages.removeLast() }
    }

    private func warmRunningSessions() {
        guard !didWarm else { return }
        didWarm = true
        for row in filtered.lazy.filter({ $0.running && $0.machine == "local" }).prefix(2) {
            let key = PageKey(row)
            guard chats[row.id] == nil, warming[key] == nil else { continue }
            warming[key] = Task(priority:.utility) { [weak self, panel] in
                defer { self?.warming[key] = nil }
                let page = try await panel.chatPage(session:key.session, query:["source":"transcript","view":"chat","limit":"6"])
                if let self, let page, self.chats[key.session] == nil,
                   self.rows.contains(where:{ PageKey($0) == key }) {
                    self.remember(page,for:key)
                }
                return page
            }
        }
    }

    init(panel: Panel = Panel(), shortcuts: ShortcutMap? = nil) {
        self.panel = panel
        self.shortcuts = shortcuts ?? ShortcutMap()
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

    var scopes: [ProjectScope] {
        Set(rows.map(\.projectScope).filter { !$0.path.isEmpty }).sorted {
            ($0.label,$0.path) < ($1.label,$1.path)
        }
    }
    var scopedRows: [SessionRow] {
        let term = search.trimmed
        return rows.filter { row in
            if let projectFilter, row.projectScope != projectFilter { return false }
            if !engineFilter.isEmpty && row.engine != engineFilter { return false }
            return term.isEmpty || [row.title,row.repository,row.cwd,row.engine,row.branch].contains { $0.localizedCaseInsensitiveContains(term) }
        }
    }
    var filtered: [SessionRow] {
        scopedRows.filter { row in
            if filter == "运行中" && !row.running { return false }
            if filter == "收藏" && !row.favorite { return false }
            return true
        }.sorted {
            if ($0.pin > 0) != ($1.pin > 0) { return $0.pin > 0 }
            if $0.pin != $1.pin { return $0.pin > $1.pin }
            return $0.last > $1.last
        }
    }

    // Quick open is independent of the sidebar's current group and filters.
    func quickMatches(_ query:String) -> [SessionRow] {
        let tokens = query.split(whereSeparator:\.isWhitespace).map(String.init)
        let rank = Dictionary(uniqueKeysWithValues:recents.enumerated().map { ($0.element,$0.offset) })
        func score(_ row:SessionRow) -> Int {
            tokens.reduce(0) { $0 + (row.title.localizedCaseInsensitiveContains($1) ? 1 : 0) }
        }
        let matches = rows.filter { row in
            tokens.allSatisfy { word in
                [row.title,row.cwd,row.branch,row.engine,row.machine].contains { $0.localizedCaseInsensitiveContains(word) }
            }
        }
        return matches.sorted { left,right in
            let a = score(left), b = score(right)
            if a != b { return a > b }
            if tokens.isEmpty && (left.id == activeChat.row.id) != (right.id == activeChat.row.id) {
                return right.id == activeChat.row.id
            }
            let x = rank[left.id] ?? Int.max, y = rank[right.id] ?? Int.max
            if x != y { return x < y }
            return left.last > right.last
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
        if !activeIDs.isEmpty { await activity() }
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(NSApp.isActive ? 5 : 16)) } catch { return }
            if !connected || Date().timeIntervalSince(lastDirectory) > 60 {
                await reload(discover: !ready)
            } else {
                await activity()
            }
            // Resume only the visible chat's existing read. Never replay the original POST.
            if connected && NSApp.isActive {
                for chat in [selected,side].compactMap({$0}) where chat.awaitingReceipt && !chat.sending && chat.nextReceiptCheck <= Date() {
                    chat.nextReceiptCheck = Date().addingTimeInterval(30)
                    Task { if self.isOpen(chat) { await self.checkReceipt(chat) } }
                }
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
            // A directory read can have started before a successful PATCH.
            let previous = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            for i in list.indices {
                if let old = previous[list[i].id], old.titleUpdatedAt > list[i].titleUpdatedAt {
                    list[i].title = old.title
                    list[i].titleUpdatedAt = old.titleUpdatedAt
                }
            }
            for (id, chat) in chats where (chat.sending || chat === side || chat === selected) && !list.contains(where: { $0.id == id }) {
                list.append(chat.row)
            }
            activeIDs = Set(list.filter(\.running).map(\.id))
            for i in list.indices {
                if let thread = chats[list[i].id] {
                    if thread.sending { list[i].running = true }
                    if thread.row != list[i] { thread.row = list[i] }
                }
            }
            if rows != list { rows = list }
            unread.formIntersection(list.map(\.id))
            lastLeft = lastLeft.filter { Date().timeIntervalSince($0.value) <= 120 }
            recentPages.removeAll { previousPage in !list.contains { PageKey($0) == previousPage.key } }
            warmRunningSessions()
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
                backgroundWork = [:]
                backgroundByMachine = [:]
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
            let sources = status.list("sources")
            noteReplies(sources,foreground:NSApp.isActive)
            let ids = Set(status.fields["running"] as? [String] ?? [])
            // The ID can stay running while the foreground turn and its
            // stop target change. Refresh the directory at that boundary.
            let phaseChanged = noteBackground(sources,running:ids)
            let change = activeIDs != ids || phaseChanged
            activeIDs = ids
            if change { await reload(discover: false) }
            else {
                for chat in [selected,side].compactMap({ $0 }) where !chat.sending && ids.contains(chat.row.id) {
                    await load(chat)
                }
            }
        } catch {
            if !Task.isCancelled {
                backgroundByMachine = [:]
                backgroundWork = [:]
                connected = false
                failure = "与本机面板的连接已断开"
            }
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

    func rememberReadingPosition(_ chat: ThreadState) {
        guard !chat.isNew, let gate = chat.refreshGate, !chat.history.isEmpty else { return }
        positions[chat.row.id] = gate.readingPosition()
    }

    private func release(_ old: ThreadState) {
        if viewing === old { leaveConversation() }
        rememberReadingPosition(old)
        // In-flight state and drafts are independent of the small read-only page cache.
        if !old.isNew, !old.sending, !old.awaitingReceipt {
            old.requestGeneration += 1
            old.loading = false
            old.history = []
            if !old.importingPictures && old.draft.isEmpty && old.pictures.isEmpty && old.error.isEmpty && old.account == nil &&
                old.model.isEmpty && old.effort.isEmpty && old.reply == nil && old.sideDraft == nil && old.pendingFork == nil {
                chats.removeValue(forKey: old.row.id)
            }
        }
    }

    func focus(_ chat: ThreadState) {
        guard isOpen(chat) else { return }
        viewConversation(chat)
        chat.focusInput += 1
    }

    func rename(_ row: SessionRow) {
        guard !row.id.isEmpty, renaming == nil else { return }
        renaming = rows.first(where: { $0.id == row.id }) ?? row
    }

    func isOpen(_ chat: ThreadState) -> Bool { selected === chat || side === chat }

    enum Direction { case previous, next }

    func canTravel(_ direction:Direction) -> Bool {
        let candidates = direction == .previous ? visited : nextVisits
        return candidates.contains { id in id != activeChat.row.id && rows.contains { $0.id == id } }
    }

    func travel(_ direction:Direction) {
        let back = direction == .previous
        while let id = back ? visited.popLast() : nextVisits.popLast() {
            let current = activeChat.row.id
            guard id != current, let row = rows.first(where: { $0.id == id }) else { continue }
            if !current.isEmpty {
                if back { nextVisits.append(current) } else { visited.append(current) }
            }
            select(row, traversing:true)
            return
        }
    }

    private func rememberVisit(_ next:String, traversing:Bool = false) {
        let current = activeChat.row.id
        guard next != current else { return }
        if !next.isEmpty {
            recents.removeAll { $0 == next }
            recents.insert(next,at:0)
            if recents.count > 30 { recents.removeLast() }
        }
        guard !traversing else { return }
        nextVisits.removeAll()
        if !current.isEmpty, visited.last != current {
            visited.append(current)
            if visited.count > 80 { visited.removeFirst() }
        }
    }

    func cycle(_ direction: Direction) {
        let visible = filtered.filter { !folded.contains($0.group) }
        guard !visible.isEmpty else { return }
        let current = activeChat.row.id
        let target: Int
        if let i = visible.firstIndex(where: { $0.id == current }) {
            let step = direction == .next ? 1 : -1
            target = (i + step + visible.count) % visible.count
        } else {
            // New drafts and sessions outside the filter enter at the nearest end.
            target = direction == .next ? 0 : visible.count - 1
        }
        select(visible[target])
    }

    func select(_ row: SessionRow, beside: Bool = false, traversing:Bool = false) {
        guard !row.id.isEmpty else { return }
        rememberVisit(row.id,traversing:traversing)
        if let side, row.id == side.row.id { focus(side); return }
        if selected.row.id == row.id { focus(selected); return }
        let thread = chats[row.id] ?? ThreadState(row)
        if thread.history.isEmpty, !thread.sending, !thread.awaitingReceipt, !unread.contains(row.id),
           let i = recentPages.firstIndex(where: { $0.key == PageKey(row) && Date().timeIntervalSince($0.date) < 300 }) {
            let cached = recentPages.remove(at:i)
            recentPages.insert(cached,at:0)
            thread.before = cached.page.start
            thread.history = cached.page.messages
            thread.monitors = cached.page.monitors
            thread.revision = cached.page.revision
            if thread.lastLoaded == .distantPast {
                thread.model = cached.page.model
                thread.effort = cached.page.effort
                thread.lastLoaded = cached.date
            }
        }
        if beside {
            navigation += 1
            if let side { release(side) }
            side = thread
            chats[row.id] = thread
            focus(thread)
        } else {
            present(thread)
        }
        if !thread.sending {
            Task {
                guard self.isOpen(thread) else { return }
                await self.load(thread)
            }
        }
    }

    private func present(_ thread: ThreadState) {
        navigation += 1
        release(selected)
        selected = thread
        chats[thread.row.id] = thread
        focus(thread)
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

    func switchPane() {
        guard let side else { return }
        focus(sideFocused ? selected : side)
    }

    func load(_ thread: ThreadState, earlier: Bool = false) async {
        guard !thread.isNew, !thread.loading, !thread.awaitingReceipt, (earlier ? thread.before > 0 : !thread.sending) else { return }
        let generation = thread.requestGeneration
        // Keep a poll from re-projecting every tool result during momentum.
        // Pagination, opening an empty thread and incoming SSE stay independent.
        if !earlier, !thread.history.isEmpty,
           thread.refreshGate?.deferRefresh({ [weak self, weak thread] in
               guard let self, let thread, self.isOpen(thread), thread.requestGeneration == generation else { return }
               Task { await self.load(thread) }
           }) == true { return }
        thread.loading = true
        let requestedAt = Date()
        defer {
            if generation == thread.requestGeneration {
                thread.loading = false
                // A page already in flight when the reader returned can predate the reply.
                if let since = thread.openReplySince, since > requestedAt, isOpen(thread) {
                    Task { if self.isOpen(thread) { await self.load(thread) } }
                }
            }
        }
        var query = ["source":"transcript","view":"chat","limit":String(earlier ? 12 : max(6,thread.history.count))]
        if earlier { query["before"] = String(thread.before) }
        else if !thread.revision.isEmpty && !thread.history.isEmpty { query["since"] = thread.revision }
        do {
            let id = thread.row.id
            let key = PageKey(thread.row)
            let result: ChatPage?
            if !earlier, thread.history.isEmpty, thread.openReplySince == nil, let task = warming[key] {
                result = try await task.value
            } else {
                result = try await panel.chatPage(session:id, query:query)
            }
            guard !Task.isCancelled, generation == thread.requestGeneration else { return }
            if let since = thread.openReplySince, since > requestedAt { return }
            guard PageKey(thread.row) == key else {
                // A task can finish during a slow first read. The directory's
                // own load was skipped while this request held the loading flag.
                if isOpen(thread), !earlier, !thread.sending {
                    Task { if self.isOpen(thread) { await self.load(thread) } }
                }
                return
            }
            guard let page = result else {
                if !earlier { thread.lastLoaded = .now }
                return
            }
            let start = page.start
            let messages = page.messages
            if earlier {
                guard !messages.isEmpty, start < thread.before, messages.count == thread.before - start else {
                    throw PanelError(message:"历史位置已变化，请刷新后重试")
                }
                thread.history.insert(contentsOf: messages, at: 0)
            } else {
                remember(page,for:key)
                if thread.lastLoaded == .distantPast {
                    thread.model = page.model
                    thread.effort = page.effort
                }
                thread.revision = page.revision
                thread.monitors = page.monitors
                if !messages.isEmpty || thread.history.isEmpty { thread.replaceHistory(messages) }
            }
            thread.before = start
            if !earlier { thread.lastLoaded = .now }
        } catch {
            if !Task.isCancelled, generation == thread.requestGeneration { thread.error = "读取会话失败 · " + error.localizedDescription }
        }
    }

    func expand(_ message: ChatMessage, in chat: ThreadState) async {
        let key = message.detail.string("key")
        guard !key.isEmpty else { return }
        do {
            let data = try await panel.json("sessions/\(chat.row.id)/messages", [
                "source":"transcript", "view":"chat-detail", "replyProxies":"1", "before":String(message.detail.integer("before")), "limit":"1"])
            guard let result = data.list("messages").first, result.object("detailRef").string("key") == key,
                  let index = chat.history.firstIndex(where: { $0.id == message.id && $0.detail.string("key") == key }) else {
                throw PanelError(message: "消息已更新，请刷新后再试")
            }
            chat.history[index] = ChatMessage(result,index:message.detail.integer("before") - 1,
                                                monitors:ReplyWork.index(data,session:chat.row.id))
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
            let saved = try await panel.json("sessions/\(row.id)" + suffix, method: key == "title" ? "PATCH" : "PUT", body: [key:value])
            guard action == "rename" else { await reload(); return }
            let title = saved.string("title").trimmed
            let stamp = saved.integer("titleUpdatedAt")
            guard !title.isEmpty else { throw PanelError(message:"未收到保存后的标题，请刷新核对") }
            func apply(_ target: inout SessionRow) {
                guard target.id == row.id, target.titleUpdatedAt <= stamp else { return }
                target.title = title
                target.titleUpdatedAt = stamp
            }
            if let i = rows.firstIndex(where:{ $0.id == row.id }) { apply(&rows[i]) }
            if let thread = chats[row.id] { apply(&thread.row) }
            else if selected.row.id == row.id { apply(&selected.row) }
            else if let side, side.row.id == row.id { apply(&side.row) }
        } catch { failure = error.localizedDescription }
    }
}

extension Workspace {
    func send(_ chat: ThreadState, steer:Bool = false) {
        guard ready, connected, !chat.importingPictures, !chat.sending, !chat.awaitingReceipt, !chat.draft.trimmed.isEmpty || !chat.pictures.isEmpty else { return }
        recentPages.removeAll { $0.key.session == chat.row.id }
        if chat.isNew && !FileManager.default.fileExists(atPath: chat.row.cwd) {
            chat.error = "请先选择可用的工作目录"
            return
        }
        let background = backgroundJob(chat)
        if chat.row.running && chat.row.target == nil && background == nil {
            chat.error = "当前运行任务无法在这里追加，请打开面板确认"
            return
        }
        let id = UUID().uuidString.lowercased()
        var content = chat.payload(message:id,steer:steer)
        if let background {
            // Join the original managed CLI. No completed message ID is a stop target.
            content["joinRunning"] = true
            content["jobId"] = background
            content["mode"] = "insert"
        }
        chat.pendingStartup = (id, chat.draft, chat.reply)
        chat.begin(id)
        Task {
            do {
                try await panel.events("chat", body: content) { try self.receive($0, chat) }
                if chat.recoveryID != nil { await self.recover(chat) }
            } catch let error as PanelError where error.rejected {
                self.rejectStartup(chat, id:id, reason:error.message)
            } catch {
                chat.error = error.localizedDescription
                await self.recover(chat)
            }
            await self.complete(chat)
        }
    }

    private func rejectStartup(_ chat:ThreadState, id:String, reason:String) {
        guard let pending = chat.pendingStartup, pending.id == id, chat.messageID == id, chat.job.isEmpty else { return }
        chat.pendingStartup = nil
        chat.awaitingReceipt = false
        chat.error = reason
        guard chat.history.count >= 2, chat.history.last?.turnID == id else { return }
        // Never replace a new draft or attachments while recovering a lost rejection.
        guard chat.draft.isEmpty, chat.pictures.isEmpty, chat.reply == nil, !chat.importingPictures else {
            chat.history[chat.history.count - 1].text = reason
            return
        }
        chat.draft = pending.draft
        chat.reply = pending.reply
        chat.pictures = chat.history[chat.history.count - 2].images
        chat.history.removeLast(2)
    }

    private func receive(_ event: Event, _ chat: ThreadState) throws -> Bool {
        if event.name == "meta" {
            try chat.bind(event.data)
            chat.pendingStartup = nil
            chats[chat.row.id] = chat
            if let index = rows.firstIndex(where: { $0.id == chat.row.id }) { rows[index] = chat.row }
            else { rows.insert(chat.row, at: 0) }
            return false
        }
        return chat.consume(event)
    }

    private func complete(_ chat: ThreadState) async {
        if !chat.followups.isEmpty && !chat.awaitingReceipt {
            chat.error = "连接已结束，暂时无法获取追加消息的结果。"
            chat.followups.removeAll()
        }
        chat.sending = false
        chat.permission = nil
        chat.stage = ""
        if chat.finished { chat.row.running = false }
        if !chat.awaitingReceipt {
            await reload(discover:false)
            if chat.finished && chat.row.running && chat.row.target == nil && chat.row.engine == "claude" {
                await activity()
            }
        }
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
        chat.stage = "正在恢复连接…"
        for delay in [1, 3] {
            do {
                try await Task.sleep(for: .seconds(delay))
                guard let id = chat.recoveryID else { chat.awaitingReceipt = false; return }
                var query = ["messageId":id, "machineId":chat.row.machine]
                if !chat.isNew { query["sessionId"] = chat.row.id }
                if !chat.job.isEmpty { query["jobId"] = chat.job }
                let receipt = try await panel.json("chat/receipt", query)
                guard chat.recoveryID == id, receipt.string("messageId") == id,
                      !receipt.string("jobId").isEmpty,
                      chat.row.machine == "local" || receipt.string("machineId") == chat.row.machine,
                      chat.isNew || receipt.string("sessionId") == chat.row.id else { continue }
                if receipt.string("delivery") == "not_sent", chat.job.isEmpty, chat.pendingStartup?.id == id {
                    rejectStartup(chat, id:id, reason:"消息未发送：执行机未能启动此次请求。")
                    return
                }
                guard receipt.string("delivery") == "accepted" else { continue }
                try chat.bind(receipt)
                chat.pendingStartup = nil
                chat.acceptFollowup(id)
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
                if chat.recoveryID == nil { return }
            } catch { continue }
        }
        if chat.awaitingReceipt {
            chat.error = "连接中断，等待恢复发送状态。"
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
        if picker.runModal() == .OK { importPictures(picker.urls.map(ImageInput.file),into:chat) }
    }
}

extension Workspace {
    func quote(_ text: String, item: ChatMessage, in chat: ThreadState) {
        guard !text.trimmed.isEmpty else { return }
        chat.reply = ReplyQuote(itemID:item.id, agent:item.user ? nil : engine(chat.row.engine).label, text:text)
        focus(chat)
    }

    func askBeside(_ chat: ThreadState, at point: ForkPoint, preview: String) {
        guard chat.pendingFork == nil, !chat.importingPictures else { return }
        if let draft = chat.sideDraft, draft.point.index != point.index && (!draft.text.trimmed.isEmpty || !draft.pictures.isEmpty) {
            chat.error = "请先发送或取消已填写的旁支问题"
        } else if chat.sideDraft?.point.index != point.index {
            chat.sideDraft = SideDraft(point:point, preview:preview)
        }
        focus(chat)
    }

    func canSubmit(_ chat: ThreadState) -> Bool {
        guard ready, connected, chat.pendingFork == nil, !chat.importingPictures else { return false }
        if let draft = chat.sideDraft { return !draft.text.trimmed.isEmpty || !draft.pictures.isEmpty }
        if chat.supportsFork && ForkCommand.parse(chat.draft) != nil { return true }
        guard !chat.awaitingReceipt, !chat.submittingFollowup, !chat.draft.trimmed.isEmpty || !chat.pictures.isEmpty else { return false }
        if chat.sending { return !chat.isNew && chat.stop != nil && chat.followups.count < 20 }
        return !chat.row.running || chat.stop != nil || backgroundJob(chat) != nil
    }

    func submit(_ chat: ThreadState, steer:Bool = false) {
        guard isOpen(chat), canSubmit(chat) else { return }
        if let draft = chat.sideDraft {
            startFork(chat, at:draft.point, side:true, question:draft.text.trimmed, pictures:draft.pictures)
            return
        }
        guard ["claude","codex"].contains(chat.row.engine), let command = ForkCommand.parse(chat.draft) else {
            if chat.sending { appendInput(chat,steer:steer) }
            else { send(chat,steer:steer) }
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
                   question: String = "", pictures: [Picture] = [], command: String? = nil) {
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
                if beside {
                    if let old = side {
                        release(old)
                    }
                    navigation += 1
                    side = branch
                    chats[row.id] = branch
                    focus(branch)
                } else {
                    present(branch)
                }
                if !question.isEmpty || !pictures.isEmpty {
                    branch.draft = question
                    branch.pictures = pictures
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
