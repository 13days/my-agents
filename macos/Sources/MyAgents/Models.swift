import Foundation
import CoreGraphics
import Observation

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    func or(_ fallback: String) -> String { isEmpty ? fallback : self }
    var lastFolder: String { (self as NSString).lastPathComponent }
}

struct Engine: Identifiable, Hashable {
    let id: String
    let label: String
    var symbol: String {
        switch id {
        case "claude": return "sun.max.fill"
        case "codex": return "chevron.left.forwardslash.chevron.right"
        default: return "sparkles"
        }
    }
    static let claude = Engine(id: "claude", label: "Claude Code")
}

struct StopTarget: Equatable {
    let job: String
    let message: String
    init?(_ job: String, _ message: String) {
        guard !job.isEmpty, !message.isEmpty else { return nil }
        self.job = job
        self.message = message
    }
    var body: [String:Any] { ["jobId": job, "messageId": message, "nativeAttached": false] }
}

struct SessionRow: Identifiable, Equatable {
    var id: String
    var title: String
    var titleUpdatedAt: Int
    var engine: String
    var cwd: String
    var repository: String
    var machine: String
    var last: Double
    var pin: Int
    var favorite: Bool
    var running: Bool
    var target: StopTarget?
    var branch: String
    var folder: String { cwd.lastFolder.or("个人目录") }

    init(_ item: Record) {
        id = item.string("key")
        title = item.string("name").trimmed.or("未命名对话")
        titleUpdatedAt = item.integer("titleUpdatedAt")
        engine = item.string("engine").or("claude")
        cwd = item.string("cwd")
        repository = item.string("repository")
        machine = item.string("machineId").or("local")
        last = (item.fields["last"] as? NSNumber)?.doubleValue ?? 0
        pin = item.integer("pinnedAt")
        favorite = item.integer("favoriteAt") > 0
        running = item.flag("running")
        branch = item.string("gitBranch")
        let stop = item.object("stopTarget")
        target = StopTarget(stop.string("jobId"), stop.string("messageId"))
    }
}

struct Picture: Identifiable {
    let id = UUID()
    var mime: String
    var data: Data
    var thumbnail: CGImage? = nil
    var object: [String:String] { ["mimeType":mime, "data":data.base64EncodedString()] }
}

struct Invocation: Identifiable {
    var id: String
    var name: String
    var state: String
    var input: String
    var output: String
    var deferred: Bool
    var label: String
    var script = ""
    var path = ""
    var standalone: Bool
    let asksUser: Bool

    init(_ data: Record) {
        id = data.string("id").or(UUID().uuidString)
        name = data.string("name").or("工具")
        state = data.string("state").or("running")
        input = Self.describe(data.fields["input"])
        output = Self.describe(data.fields["output"])
        deferred = data.flag("outputDeferred")
        let args = data.object("input")
        let candidate = args.string("file_path").or(args.string("path")).or(args.string("directory"))
        if candidate.count <= 1024, candidate.rangeOfCharacter(from: .controlCharacters) == nil,
           !candidate.contains("\"") { path = candidate }
        let operation = name.lowercased().split(separator: ".").last
        let description = args.string("description").or(args.string("title"))
        let key = String(operation ?? "")
        asksUser = ["askuserquestion","request_user_input","request_user_input_async"].contains(key)
        standalone = asksUser || ["agent","task","collab_tool_call","monitor"].contains(key)
            || args.flag("run_in_background")
        switch ToolKind(name) {
        case .shell:
            // Codex's custom exec input can be JavaScript. Never reinterpret
            // the provider's script, strip its wrapper or run it locally.
            script = args.string("command").or(args.string("cmd")).or(args.string("input")).or(data.string("input"))
            label = description
        case .read, .edit, .list: label = description.or(path)
        default: label = operation == "skill" ? args.string("skill") : description
        }
    }

    static func describe(_ value: Any?) -> String {
        let limit = 32000
        let clipped = "\n… 输出过长，可在面板查看原文"
        if let text = value as? String {
            return text.utf8.count > limit ? String(decoding: text.utf8.prefix(limit), as: UTF8.self) + clipped : text
        }
        guard let value, JSONSerialization.isValidJSONObject(value),
              let bytes = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        else { return "" }
        return String(decoding: bytes.prefix(limit), as: UTF8.self) + (bytes.count > limit ? clipped : "")
    }
}

struct ChatMessage: Identifiable {
    // Reloading a history row may refresh tools or media without changing its
    // absolute index or text. Copies of one snapshot retain this generation.
    let generation = UUID()
    var id: String
    var user: Bool
    var text: String
    var timestamp: Date?
    var rawTimestamp = ""
    var assistantIndex: Int?
    var time: String {
        guard let timestamp else { return "" }
        let clock = timestamp.formatted(date: .omitted, time: .shortened)
        let calendar = Calendar.current
        if calendar.isDateInToday(timestamp) { return clock }
        if calendar.isDateInYesterday(timestamp) { return "昨天 " + clock }
        let sameYear = calendar.isDate(timestamp, equalTo: .now, toGranularity: .year)
        let date = sameYear ? timestamp.formatted(.dateTime.month().day()) : timestamp.formatted(date: .abbreviated, time: .omitted)
        return date + " " + clock
    }
    var startedAt: Date?
    var tools: [Invocation] = []
    var work: [ReplyWork] = []
    var turnID = ""
    var images: [Picture] = []
    var model = ""
    var configuredModel = false
    private var replyProxy = ""
    var usage = ""
    var apiEstimate = ""
    var detail = Record()
    var hasDeferredImage = false
    var attachmentCount = 0
    // Claude writes one marker before each attachment. Keep the transcript
    // intact for matching, copying the original record and forks.
    var displayText: String {
        guard user, attachmentCount > 0, text.hasPrefix("[Image #1]") else { return text }
        var rest = text[...]
        for number in 1...attachmentCount {
            let marker = "[Image #\(number)]"
            guard rest.hasPrefix(marker) else { break }
            let next = rest.dropFirst(marker.count)
            guard next.isEmpty || next.first?.isNewline == true else { break }
            rest = next.dropFirst()
        }
        return String(rest)
    }
    var interrupted = false
    var starts: [MessageStart] = []
    var summaries: [ProgressSummary] = []
    var durationMs = 0
    var usageDetail = ""

    init(user: Bool, text: String, id: String = UUID().uuidString) {
        self.id = id
        self.user = user
        self.text = text
        timestamp = .now
    }

    static func date(_ raw: String) -> Date? {
        (try? Date(raw, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ??
        (try? Date(raw, strategy: .iso8601))
    }

    init(_ data: Record, index: Int, monitors:[String:ReplyWork] = [:]) {
        self.init(user: data.string("role") == "user", text: data.string("text"), id: "history-\(index)")
        rawTimestamp = data.string("timestamp")
        timestamp = Self.date(rawTimestamp)
        if data.string("role") == "assistant" { assistantIndex = index }
        let progress = data.object("claudeActivity")
        startedAt = Self.date(progress.string("startedAt"))
        for tool in data.list("tools") {
            tools.append(Invocation(tool))
            if let task = ReplyWork.read(tool.object("task"),tool:tool,monitors:monitors) { addWork(task) }
        }
        for task in data.list("subtasks") {
            if let task = ReplyWork.read(task,monitors:monitors) { addWork(task) }
        }
        interrupted = data.flag("interrupted")
        durationMs = data.integer("durationMs")
        var markers = data.list("codexMessages")
        if markers.isEmpty { markers = data.list("workMessages") }
        if markers.isEmpty { markers = data.list("claudeMessages") }
        starts = markers.map {
            MessageStart(offset: $0.fields["start"] as? Int ?? -1,
                         toolsBefore: $0.fields["toolsBefore"] as? Int ?? -1, phase: $0.string("phase"))
        }
        // Unpositioned legacy summaries stay together ahead of the tools.
        for summary in data.list("reasoning") {
            ProgressSummary.record(summary, in:&summaries, before:summary.integer("toolsBefore"), offset:summary.integer("start"))
        }
        if let call = data.list("tools").last(where: { $0.string("modelSource") == "response" }) {
            reportModel(call)
        }
        detail = data.object("detailRef")
        let attachments = data.list("images")
        attachmentCount = attachments.count
        hasDeferredImage = attachments.contains { $0.flag("deferred") }
        images = attachments.compactMap {
            guard let bytes = Data(base64Encoded: $0.string("data")), !bytes.isEmpty else { return nil }
            return Picture(mime: $0.string("mimeType"), data: bytes)
        }
        applyUsage(data)
    }

    mutating func reportModel(_ data: Record) {
        let value = data.string("model").trimmed
        guard !value.isEmpty, !value.hasPrefix("<") else { return }
        model = value
        configuredModel = false
    }

    func footerModel(engine:String) -> String {
        guard !model.isEmpty else { return "" }
        let label = configuredModel ? "配置模型 " + model : model
        guard engine == "claude" else { return label }
        return replyProxy.or("代理未知") + ":" + label
    }

    mutating func applyUsage(_ data: Record) {
        let proxy = data.string("proxyName").trimmed
        if !proxy.isEmpty { replyProxy = proxy }
        // Generic CLI usage can include the entire thread. Only use turn snapshots.
        let claude = data.object("claudeUsage")
        let stats = claude.fields.isEmpty ? data.object("codexUsage") : claude
        guard !stats.fields.isEmpty else { return }
        let name = stats.string("model")
        if !name.isEmpty && (stats.flag("reported") || model.isEmpty) {
            model = name == "multiple" ? "多个模型" : name
            configuredModel = !stats.flag("reported")
        }
        func count(_ key: String) -> Int? {
            guard let n = stats.fields[key] as? Int, n >= 0 else { return nil }
            return n
        }
        // Cache reads/writes and reasoning are already included in the two totals.
        let input = count("input"), output = count("output")
        if let input, let output, input <= Int.max - output {
            usage = "\((input + output).formatted()) tokens"
        } else if let output {
            usage = "\(output.formatted()) 输出 tokens"
        } else if let input {
            usage = "\(input.formatted()) 输入 tokens"
        } else {
            usage = ""
        }
        var lines: [String] = []
        if let input {
            var line = "输入 \(input.formatted())"
            if let cached = count("cached") { line += " · 其中缓存命中 \(cached.formatted())" }
            if let writes = count("cacheWrite"), writes > 0 { line += " · 缓存写入 \(writes.formatted())" }
            lines.append(line)
        }
        if let output {
            var line = "输出 \(output.formatted())"
            if let reasoning = count("reasoning"), reasoning > 0 { line += " · 其中推理 \(reasoning.formatted())" }
            lines.append(line)
        }
        apiEstimate = ""
        if let cost = stats.fields["estimateUsd"] as? Double, cost.isFinite, cost >= 0 {
            let price = cost > 0 && cost < 0.0001 ? "< $0.0001" : String(format: cost < 1 ? "$%.4f" : "$%.2f", cost)
            apiEstimate = "API 估算 " + price
            lines.append(apiEstimate + (stats.string("tier") == "fast" ? " · Fast" : ""))
        }
        usageDetail = lines.joined(separator: "\n")
    }
}

@Observable @MainActor
final class ThreadState {
    var row: SessionRow
    var draft = ""
    var reply: ReplyQuote?
    var pendingFork: Int?
    var sideDraft: SideDraft?
    var jumpToReply: String?
    // Only a tail page validated during this visit may satisfy a completion.
    var openReplySince: Date?
    var findSignal = false
    var searchingMessages = false
    var exporting = false
    var focusInput = 0
    var importingPictures = false
    var pictures: [Picture] = []
    var draftPictures: [Picture] {
        get { sideDraft?.pictures ?? pictures }
        set {
            if sideDraft != nil { sideDraft?.pictures = newValue }
            else { pictures = newValue }
        }
    }
    var account: String? // nil means inherit the server's session binding
    var model = ""
    var launchModel = ""
    var effort = ""
    var worktree = false
    @ObservationIgnored weak var refreshGate: HistoryRefreshGate?
    var history: [ChatMessage] = []
    var before = 0
    var revision = ""
    var loading = false
    var error = ""
    var sending = false
    var monitors: [String:ReplyWork] = [:]
    var awaitingReceipt = false
    var nextReceiptCheck = Date.distantPast
    var pendingStartup: (id:String, draft:String, reply:ReplyQuote?)?
    var followups: [Followup] = []
    var submittingFollowup = false
    var recoveryID: String? {
        if !finished { return messageID }
        return followups.first?.id
    }
    var job = ""
    var messageID = ""
    var cursor = ""
    var nativeAttached = false
    var stage = ""
    var permission: Record?
    var finished = false
    var requestGeneration = 0
    var lastLoaded = Date.distantPast

    init(_ row: SessionRow) { self.row = row }
    var isNew: Bool { row.id.isEmpty }
    var active: Bool { sending || row.running }
    var progressText: String {
        if !stage.isEmpty { return stage }
        if permission != nil { return "等待批准" }
        return active ? "处理中…" : ""
    }

    var stop: StopTarget? {
        guard !nativeAttached else { return nil }
        if sending { return StopTarget(job, messageID) }
        return row.running ? row.target : nil
    }

    func payload(message: String, steer: Bool = false) -> [String:Any] {
        var data: [String:Any] = ["prompt":prompt, "messageId":message,
                                 "engine":row.engine, "machineId":row.machine]
        if isNew {
            data["cwd"] = row.cwd
            data["worktree"] = worktree
        } else {
            data["sessionId"] = row.id
            if row.running, let target = row.target {
                data["joinRunning"] = true
                data["jobId"] = target.job
                data["mode"] = followupMode(steer:steer)
            }
        }
        if !row.running {
            if let account { data["accountId"] = account }
            if !model.isEmpty { data["model"] = model }
            if !effort.isEmpty { data["effort"] = effort }
        }
        if !pictures.isEmpty { data["images"] = pictures.map(\.object) }
        return data
    }

    func begin(_ id: String) {
        openReplySince = nil
        launchModel = ""
        revision = ""
        requestGeneration += 1
        loading = false
        sending = true
        messageID = id
        job = ""; cursor = ""; error = ""; permission = nil
        nativeAttached = false; finished = false
        stage = row.running ? "正在加入任务" : "正在连接"
        var input = ChatMessage(user: true, text: prompt)
        if carriesReply { reply = nil }
        input.images = pictures
        history.append(input)
        var response = ChatMessage(user:false,text:"")
        response.turnID = id
        history.append(response)
        draft = ""; pictures = []
    }

    func bind(_ data: Record) throws {
        let session = data.string("sessionId")
        let run = data.string("jobId")
        guard !session.isEmpty, !run.isEmpty, job.isEmpty || job == run,
              isNew || row.id == session else { throw PanelError(message: "执行任务与当前会话不匹配") }
        if isNew {
            row.id = session
            row.title = String((history.first?.text ?? "").prefix(70)).or("图片对话")
        }
        row.machine = data.string("machineId").or(row.machine)
        row.cwd = data.string("cwd").or(row.cwd)
        job = run
        launchModel = data.string("model").trimmed.or(launchModel)
        row.last = Date().timeIntervalSince1970 * 1000
        if data.fields["nativeAttached"] != nil { nativeAttached = data.flag("nativeAttached") }
        row.running = true
        stage = ""
    }

    func consume(_ event: Event) -> Bool {
        let data = event.data
        if !event.cursor.isEmpty {
            let parts = event.cursor.split(separator: ":")
            guard parts.count == 2, parts[0] == job, let sequence = Int(parts[1]) else { return false }
            if let last = cursor.split(separator: ":").last, let previous = Int(last), sequence <= previous { return false }
            cursor = event.cursor
        }
        // The native page will contain the scheduled report. Its packets
        // never belong to a question queued during that background work.
        if data.flag("autonomous") && data.string("messageId").isEmpty { return false }
        if receiveWork(event) { return false }
        if event.name == "end" || event.name == "idle" { return true }
        if event.name == "input" {
            acceptFollowup(data.string("id"),activeID:data.string("activeMessageId"))
            return false
        }
        if event.name == "error", let i = followups.firstIndex(where: { $0.id == data.string("messageId") }) {
            followups.remove(at:i)
            error = data.string("error").or("追加消息未执行")
            return finished && followups.isEmpty
        }
        if event.name == "turn" { startFollowup(data.string("messageId").or(data.string("id"))) }
        if !data.string("messageId").isEmpty && data.string("messageId") != messageID { return false }
        guard !history.isEmpty else { return false }
        let last = history.count - 1
        switch event.name {
        case "turn":
            stage = ""
            history[last].startedAt = ChatMessage.date(data.string("timestamp")) ?? .now
        case "text":
            history[last].appendText(data)
        case "reasoning":
            let item = history[last]
            ProgressSummary.record(data, in:&history[last].summaries, before:item.tools.count, offset:item.text.utf16.count)
        case "status":
            if data.string("kind") == "response_model" { history[last].reportModel(data) }
        case "tool":
            if data.string("modelSource") == "response" { history[last].reportModel(data) }
            let tool = Invocation(data)
            if let task = ReplyWork.read(data.object("task"),tool:data) { history[last].addWork(task) }
            if let index = history[last].tools.firstIndex(where: { $0.id == tool.id }) {
                history[last].tools[index] = tool
            } else { history[last].tools.append(tool) }
        case "tool_result":
            if let index = history[last].tools.firstIndex(where: { $0.id == data.string("id") }) {
                let tool = history[last].tools[index]
                if let i = history[last].work.firstIndex(where:{ $0.id == tool.id }) {
                    history[last].work[i].receipt(data)
                } else if !data.object("taskReceipt").string("backgroundTaskId").isEmpty {
                    var task = ReplyWork(id:tool.id, taskID:"",kind:.background,title:tool.label.or("后台命令"),
                                         state:.started,command:tool.script,attachedToTool:true)
                    task.receipt(data)
                    history[last].addWork(task)
                }
                history[last].tools[index].state = data.flag("isError") ? "error" : "done"
                history[last].tools[index].output = Invocation.describe(data.fields["output"])
            }
        case "permission": permission = data
        case "permission_resolved": permission = nil
        case "error":
            error = data.string("error").or("任务执行失败")
            finished = true
        case "done":
            history[last].durationMs = data.integer("durationMs")
            history[last].timestamp = ChatMessage.date(data.string("timestamp")) ?? .now
            history[last].applyUsage(data)
            history[last].interrupted = data.flag("interrupted")
            if data.flag("isError") { error = data.string("error").or(data.string("result")).or("任务执行失败") }
            else if !history[last].interrupted {
                let final = data.string("finalText").or(data.string("result"))
                let item = history[last]
                if !final.isEmpty && !item.text.hasSuffix(final) &&
                    (item.text.isEmpty || item.starts.last?.phase == "commentary" ||
                     (item.starts.last?.toolsBefore ?? item.tools.count) < item.tools.count) {
                    history[last].appendText(Record(["text":final, "claudeMessageStart":true, "codexPhase":"final_answer"]))
                }
            }
            finished = true
        case "stopped":
            history[last].interrupted = true
            followups.removeAll()
            finished = true
        default: break
        }
        return finished && (event.name == "stopped" || followups.isEmpty)
    }
}
