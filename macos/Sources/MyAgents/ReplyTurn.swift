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

    static func duration(_ ms: Int) -> String {
        let seconds = max(0, ms / 1000)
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
        let fallback = ReplyTurn(steps: tools.isEmpty ? [] : [.tools(0..<tools.count)], answer: visible(text))
        guard !user, !starts.isEmpty, starts[0].offset == 0 else { return fallback }
        var parts: [(MessageStart, String)] = []
        var previous = 0
        let length = text.utf16.count
        for (i,start) in starts.enumerated() {
            let end = i + 1 < starts.count ? starts[i+1].offset : length
            guard start.offset >= 0, start.offset <= end, end <= length,
                  start.toolsBefore >= previous, start.toolsBefore <= tools.count,
                  let range = Range(NSRange(location: start.offset, length: end - start.offset), in: text)
            else { return fallback }
            previous = start.toolsBefore
            let value = visible(String(text[range])).trimmed
            if !value.isEmpty { parts.append((start, value)) }
        }
        var turn = ReplyTurn()
        // There are no reliable paragraph heuristics: a single answer can
        // contain headings, multiple tables and fenced code.
        if let finalIndex = parts.lastIndex(where: { $0.0.phase == "final_answer" }) {
            turn.answer = parts.remove(at: finalIndex).1
        } else if let (last, value) = parts.last, last.phase != "commentary",
                  !live || last.toolsBefore == tools.count {
            turn.answer = value
            parts.removeLast()
        }
        var tool = 0
        for (start, note) in parts {
            if start.toolsBefore > tool { turn.steps.append(.tools(tool..<start.toolsBefore)) }
            turn.steps.append(.note(note))
            tool = start.toolsBefore
        }
        if tool < tools.count { turn.steps.append(.tools(tool..<tools.count)) }
        return turn
    }
}

extension Invocation {
    var category: String {
        switch name.lowercased() {
        case "bash", "exec", "shell", "exec_command", "command_execution", "local_shell_call": return "命令"
        case "read", "read_file": return "读取"
        case "webfetch", "websearch", "web_search": return "网页"
        case "grep", "glob", "search", "list_files": return "搜索"
        case "edit", "write", "multiedit", "file_change", "apply_patch": return "编辑"
        case "task", "agent", "collab_tool_call": return "子任务"
        case "skill": return "技能"
        default: return name.hasPrefix("mcp__") ? "集成" : "其他工具"
        }
    }

    static func summary(_ tools: ArraySlice<Invocation>) -> String {
        var order: [String] = [], counts: [String:Int] = [:]
        for tool in tools {
            let key = tool.category
            if counts[key] == nil { order.append(key) }
            counts[key, default: 0] += 1
        }
        return order.map { "\($0) \(counts[$0] ?? 0)" }.joined(separator: " · ")
    }
}
