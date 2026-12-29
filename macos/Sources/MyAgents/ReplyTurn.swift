import Foundation

struct MessageStart {
    let offset: Int
    let toolsBefore: Int
    let phase: String
}

// The public reasoning event is a snapshot, not a text delta. It is never
// part of the answer text, its UTF-16 positions, or the native fork digest.
struct ProgressSummary: Identifiable, Equatable {
    let id: String
    var text: String
    let toolsBefore: Int
    let offset: Int

    static func record(_ data: Record, in summaries: inout [Self], before: Int, offset: Int) {
        let value = data.string("text").trimmed
        guard !value.isEmpty else { return }
        let id = data.string("id").or("summary-\(summaries.count)")
        if let i = summaries.firstIndex(where: { $0.id == id }) {
            summaries[i].text = value
        } else {
            summaries.append(Self(id:id, text:value, toolsBefore:before, offset:offset))
        }
    }
}

struct ReplyTurn {
    enum Step: Equatable {
        case note(String)
        case summary(String, String)
        case tools(Range<Int>)
    }

    var steps: [Step] = []
    var answer = ""

    // A run ends at the next prose block. Questions, subagents and explicit
    // background launches have independent lifetimes and keep their own row.
    mutating func addTools(_ range: Range<Int>, from tools: [Invocation]) {
        var start = range.lowerBound
        for i in range where tools[i].standalone {
            if start < i { steps.append(.tools(start..<i)) }
            steps.append(.tools(i..<(i+1)))
            start = i + 1
        }
        if start < range.upperBound { steps.append(.tools(start..<range.upperBound)) }
    }

    static func duration(_ ms: Int) -> String {
        let seconds = max(0, ms / 1000)
        if seconds >= 3600 { return "\(seconds / 3600) 小时 \(seconds / 60 % 60) 分 \(seconds % 60) 秒" }
        if seconds < 60 { return "\(seconds) 秒" }
        return "\(seconds / 60) 分 \(seconds % 60) 秒"
    }

    // Keep Markdown examples of the marker intact. The raw transcript stays
    // unchanged, including its original UTF-16 offsets for later pages.
    static func visibleCodexText(_ raw: String) -> String {
        let start = "<oai-mem-citation>", end = "</oai-mem-citation>"
        guard raw.contains(start) else { return raw }
        var result = "", hidden = false, fence = ""
        for line in raw.components(separatedBy: "\n") {
            let body = line.drop(while: { $0 == " " })
            if !hidden, body.hasPrefix("```") || body.hasPrefix("~~~") {
                let delimiter = String(body.prefix(while: { $0 == body.first }))
                if fence.isEmpty { fence = delimiter }
                else if delimiter.hasPrefix(fence) { fence = "" }
                result += line + "\n"
                continue
            }
            if !fence.isEmpty { result += line + "\n"; continue }
            var rest = line[...], ticks = 0
            while !rest.isEmpty {
                if hidden {
                    guard let close = rest.range(of: end) else { break }
                    hidden = false
                    rest = rest[close.upperBound...]
                } else if rest.first == "`" {
                    let span = rest.prefix(while: { $0 == "`" })
                    if ticks == 0 { ticks = span.count }
                    else if ticks == span.count { ticks = 0 }
                    result += span
                    rest = rest.dropFirst(span.count)
                } else if ticks == 0 && rest.hasPrefix(start) {
                    hidden = true
                    rest = rest.dropFirst(start.count)
                } else {
                    result.append(rest.removeFirst())
                }
            }
            if !hidden { result += "\n" }
        }
        return result.trimmed
    }
}

extension ChatMessage {
    mutating func appendText(_ data: Record) {
        var delta = data.string("text")
        guard !delta.isEmpty else { return }
        let phase = data.string("codexPhase")
        if data.flag("claudeMessageStart"), !text.isEmpty, !delta.hasPrefix("\n\n") {
            delta = "\n\n" + delta
        }
        if starts.isEmpty || data.flag("claudeMessageStart") || data.flag("workMessageStart") ||
            !phase.isEmpty || starts.last?.toolsBefore != tools.count || summaries.last?.offset == text.utf16.count {
            let prefix = !text.isEmpty && delta.hasPrefix("\n\n") ? 2 : 0
            starts.append(MessageStart(offset: text.utf16.count + prefix, toolsBefore: tools.count, phase: phase))
        }
        text += delta
    }

    func presentation(engine: String, live: Bool) -> ReplyTurn {
        func visible(_ value: String) -> String {
            engine == "codex" ? ReplyTurn.visibleCodexText(value) : value
        }
        func assemble(_ parts: [(MessageStart,String)], answer: String) -> ReplyTurn {
            var turn = ReplyTurn(answer:answer)
            var tool = 0, next = 0
            func insertSummaries(before start: MessageStart?) {
                while next < summaries.count {
                    let entry = summaries[next]
                    let index = min(tools.count,max(tool,entry.toolsBefore))
                    if let start, (index,entry.offset) > (start.toolsBefore,start.offset) { break }
                    turn.addTools(tool..<index, from:tools)
                    turn.steps.append(.summary(entry.id,entry.text))
                    tool = index
                    next += 1
                }
            }
            for (start,note) in parts {
                insertSummaries(before:start)
                turn.addTools(tool..<start.toolsBefore, from:tools)
                turn.steps.append(.note(note))
                tool = start.toolsBefore
            }
            insertSummaries(before:nil)
            turn.addTools(tool..<tools.count, from:tools)
            return turn
        }
        // Live text has no privileged "answer" position. Even an explicitly
        // marked answer can be followed by another tool before the turn ends.
        func unsegmented() -> ReplyTurn {
            var turn = assemble([],answer:"")
            let body = visible(text)
            if live {
                if !body.isEmpty { turn.steps.append(.note(body)) }
            } else { turn.answer = body }
            return turn
        }
        guard !user, !starts.isEmpty, starts[0].offset == 0 else { return unsegmented() }
        var parts: [(MessageStart, String)] = []
        var previous = 0
        let length = text.utf16.count
        for (i,start) in starts.enumerated() {
            let end = i + 1 < starts.count ? starts[i+1].offset : length
            guard start.offset >= 0, start.offset <= end, end <= length,
                  start.toolsBefore >= previous, start.toolsBefore <= tools.count,
                  let range = Range(NSRange(location: start.offset, length: end - start.offset), in: text)
            else { return unsegmented() }
            previous = start.toolsBefore
            let value = visible(String(text[range])).trimmed
            if !value.isEmpty { parts.append((start, value)) }
        }
        var answer = ""
        // There are no reliable paragraph heuristics: a single answer can
        // contain headings, multiple tables and fenced code.
        if !live, let finalIndex = parts.lastIndex(where: { $0.0.phase == "final_answer" }) {
            answer = parts.remove(at: finalIndex).1
        } else if !live, let (last, value) = parts.last, last.phase != "commentary" {
            answer = value
            parts.removeLast()
        }
        return assemble(parts,answer:answer)
    }
}

enum ToolKind: String {
    case shell = "terminal"
    case web = "globe"
    case integration = "powerplug"
    case read = "eye"
    case edit = "pencil"
    case search = "magnifyingglass"
    case list = "folder"
    case task = "person.2"
    case plan = "checklist"
    case other = "wrench"

    init(_ name: String) {
        let key = name.lowercased()
        if key.hasPrefix("mcp__") { self = .integration; return }
        switch key.split(separator: ".").last {
        case "bash", "exec", "shell", "exec_command", "command_execution", "local_shell_call",
             "local_shell", "run_command", "run_shell_command": self = .shell
        case "webfetch", "websearch", "web_search", "web_fetch", "search_web", "read_url_content": self = .web
        case "read", "read_file", "view_file": self = .read
        case "edit", "write", "multiedit", "file_change", "apply_patch", "diff": self = .edit
        case "grep", "glob", "search", "grep_search", "find_by_name": self = .search
        case "list", "list_dir", "list_files": self = .list
        case "task", "agent", "collab_tool_call", "subagent", "invoke_subagent": self = .task
        case "todowrite", "update_plan", "update_steps": self = .plan
        default: self = .other
        }
    }

    func clause(_ count: Int, live: Bool) -> String {
        switch self {
        case .shell: return live ? "正在运行 \(count) 条命令" : "已运行 \(count) 条命令"
        case .web: return live ? "正在进行 \(count) 次网页搜索" : "已搜索网页 \(count) 次"
        case .integration: return (live ? "正在调用 " : "已调用 ") + "\(count) 次集成"
        case .read: return (live ? "正在读取 " : "已读取 ") + "\(count) 个文件"
        case .edit: return (live ? "正在编辑 " : "已编辑 ") + "\(count) 个文件"
        case .search: return (live ? "正在搜索 " : "已搜索 ") + "\(count) 次"
        case .list: return (live ? "正在列出 " : "已列出 ") + "\(count) 个目录"
        case .task: return (live ? "正在运行 " : "已运行 ") + "\(count) 个子任务"
        case .plan: return (live ? "正在更新计划" : "已更新计划") + (count == 1 ? "" : " \(count) 次")
        case .other: return (live ? "正在使用 " : "已使用 ") + "\(count) 个工具"
        }
    }
}

extension Invocation {
    // Summarize only public activity titles. Do not interpret shell input,
    // claim that a check succeeded or infer findings from its output.
    fileprivate var progressTitle: String {
        let title = label.prefix(180).split(whereSeparator:\.isWhitespace).joined(separator:" ")
        let file = path.lastFolder
        switch ToolKind(name) {
        case .read where !file.isEmpty: return "读取 " + file
        case .edit where !file.isEmpty: return "编辑 " + file
        case .list where !file.isEmpty: return "查看目录 " + file
        case .web: return website.isEmpty ? "搜索网页" : "查看 " + website
        case .shell:
            guard !title.isEmpty, title != script else { return "" }
            let words = Set(title.lowercased().split { !$0.isLetter && !$0.isNumber })
            if !words.isDisjoint(with:["check","inspect","verify","list","analyze","query","search","get","read","count","aggregate"]) {
                if !words.isDisjoint(with:["log","logs"]) {
                    if words.contains("panic") { return "查看崩溃日志" }
                    if !words.isDisjoint(with:["error","errors"]) { return "查看错误日志" }
                    if !words.isDisjoint(with:["warn","warning","warnings"]) { return "查看告警日志" }
                    return "查看日志"
                }
                if !words.isDisjoint(with:["deploy","deployment","deployments","release","releases"]) { return "核对部署记录" }
                if !words.isDisjoint(with:["count","counts","distribution","breakdown"]) { return "统计数据" }
                if words.contains("source") && words.contains("code") { return "查看源码" }
                if !words.isDisjoint(with:["config","configuration"]) { return "核对配置" }
                if !words.isDisjoint(with:["ci","tests","test"]) { return "检查测试情况" }
            }
        default: break
        }
        return title.count > 64 ? String(title.prefix(63)) + "…" : title
    }
}

// Keep a summary stable while its run grows. Only the trailing run of a
// working turn gets a live label; a successful tool is not a completed turn.
struct ToolRunLabel {
    let text: String
    let symbol: String
    let preview: String
    let failures: Int
    let missing: Int
    let live: Bool
    private(set) var progress: [String] = []
    var succeeded: Bool { !live && failures == 0 && missing == 0 }

    init(_ tools: ArraySlice<Invocation>, live: Bool) {
        self.live = live
        var order: [ToolKind] = [], counts: [ToolKind:Int] = [:]
        for tool in tools {
            let kind = ToolKind(tool.name)
            if counts[kind] == nil { order.append(kind) }
            counts[kind, default: 0] += 1
        }
        failures = tools.filter { $0.state == "error" }.count
        missing = live ? 0 : tools.filter { $0.state != "done" && $0.state != "error" }.count
        let kind = order.count == 1 ? order[0] : .other
        symbol = kind.rawValue
        let latest = tools.last
        let lone = !live && kind == .shell && tools.count == 1
        let description = latest?.label.split(whereSeparator: \.isWhitespace).joined(separator: " ") ?? ""
        if lone && !description.isEmpty {
            text = description
        } else {
            let clauses = order.map { $0.clause(counts[$0] ?? 0, live: live) }
            if clauses.count > 1, let last = clauses.last {
                text = clauses.dropLast().joined(separator: "、") + " 和 " + last
            } else { text = clauses.first ?? "" }
        }
        guard live, let latest else { preview = ""; return }
        if tools.count >= 2 {
            for call in tools.suffix(12).reversed() {
                let title = call.progressTitle
                guard !title.isEmpty, !progress.contains(title) else { continue }
                progress.insert(title,at:0)
                if progress.count == 3 { break }
            }
        }
        // Never promote raw commands, query strings or tool results into the compact row.
        switch ToolKind(latest.name) {
        case .web: preview = [latest.name, latest.website].filter { !$0.isEmpty }.joined(separator: " ")
        case .shell: preview = description.or(latest.name)
        case .read, .edit, .list: preview = latest.path.lastFolder.or(description.lastFolder).or(latest.name)
        default: preview = description.or(latest.name)
        }
    }
}
