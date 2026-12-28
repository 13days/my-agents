import Foundation

struct MessageStart {
    let offset: Int
    let toolsBefore: Int
    let phase: String
}

struct ReplyTurn {
    enum Step: Equatable {
        case note(String)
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
        if starts.isEmpty || data.flag("claudeMessageStart") || !phase.isEmpty || starts.last?.toolsBefore != tools.count {
            let prefix = !text.isEmpty && delta.hasPrefix("\n\n") ? 2 : 0
            starts.append(MessageStart(offset: text.utf16.count + prefix, toolsBefore: tools.count, phase: phase))
        }
        text += delta
    }

    func presentation(engine: String, live: Bool) -> ReplyTurn {
        func visible(_ value: String) -> String {
            engine == "codex" ? ReplyTurn.visibleCodexText(value) : value
        }
        // Live text has no privileged "answer" position. Even an explicitly
        // marked answer can be followed by another tool before the turn ends.
        func unsegmented() -> ReplyTurn {
            var turn = ReplyTurn()
            turn.addTools(tools.indices, from: tools)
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
        var turn = ReplyTurn()
        // There are no reliable paragraph heuristics: a single answer can
        // contain headings, multiple tables and fenced code.
        if !live, let finalIndex = parts.lastIndex(where: { $0.0.phase == "final_answer" }) {
            turn.answer = parts.remove(at: finalIndex).1
        } else if !live, let (last, value) = parts.last, last.phase != "commentary" {
            turn.answer = value
            parts.removeLast()
        }
        var tool = 0
        for (start, note) in parts {
            turn.addTools(tool..<start.toolsBefore, from: tools)
            turn.steps.append(.note(note))
            tool = start.toolsBefore
        }
        turn.addTools(tool..<tools.count, from: tools)
        return turn
    }
}

enum ToolKind: String {
    case shell = "terminal"
    case web = "globe"
    case integration = "puzzlepiece.extension"
    case read = "doc.text"
    case edit = "pencil"
    case search = "magnifyingglass"
    case task = "person.2"
    case skill = "sparkles"
    case other = "wrench.and.screwdriver"

    init(_ name: String) {
        let key = name.lowercased()
        if key.hasPrefix("mcp__") { self = .integration; return }
        switch key.split(separator: ".").last {
        case "bash", "exec", "shell", "exec_command", "command_execution", "local_shell_call": self = .shell
        case "webfetch", "websearch", "web_search", "web_fetch": self = .web
        case "read", "read_file": self = .read
        case "edit", "write", "multiedit", "file_change", "apply_patch": self = .edit
        case "grep", "glob", "search", "list_files": self = .search
        case "task", "agent", "collab_tool_call": self = .task
        case "skill": self = .skill
        default: self = .other
        }
    }

    func clause(_ count: Int, live: Bool) -> String {
        switch self {
        case .shell: return live ? "正在执行 \(count) 条命令" : "已执行 \(count) 条命令"
        case .web: return live ? "正在进行 \(count) 次网页搜索" : "已搜索网页 \(count) 次"
        case .integration: return (live ? "正在调用 " : "已调用 ") + "\(count) 次集成"
        case .read: return (live ? "正在读取 " : "已读取 ") + "\(count) 个文件"
        case .edit: return (live ? "正在编辑 " : "已编辑 ") + "\(count) 个文件"
        case .search: return (live ? "正在搜索 " : "已搜索 ") + "\(count) 次"
        case .task: return (live ? "正在运行 " : "已运行 ") + "\(count) 个子任务"
        case .skill: return (live ? "正在调用 " : "已调用 ") + "\(count) 次技能"
        case .other: return (live ? "正在调用 " : "已调用 ") + "\(count) 次工具"
        }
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
            text = order.map { $0.clause(counts[$0] ?? 0, live: live) }.joined(separator: " · ")
        }
        guard live, let latest else { preview = ""; return }
        // Never promote raw commands, query strings or tool results into the compact row.
        switch ToolKind(latest.name) {
        case .web: preview = [latest.name, latest.website].filter { !$0.isEmpty }.joined(separator: " ")
        case .shell: preview = description.or(latest.name)
        case .read, .edit: preview = description.lastFolder.or(latest.name)
        default: preview = latest.name
        }
    }
}
