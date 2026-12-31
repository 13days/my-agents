import Foundation

/// Read only the execution node's current handles. A historical CronCreate
/// receipt alone says nothing about whether its CLI is still running.
struct SessionSchedule: Identifiable, Equatable {
    let id: String
    let expression: String
    let recurring: Bool
    let next: Date?
    let firing: Bool

    var taskID:String { String(id.dropFirst("cron-".count)) }
    var frequency:String {
        guard recurring else { return "单次" }
        if expression == "* * * * *" { return "每分钟" }
        let fields = expression.split(separator:" ")
        if fields.count == 5, fields.dropFirst().allSatisfy({ $0 == "*" }),
           fields[0].hasPrefix("*/"), let minutes = Int(fields[0].dropFirst(2)),
           minutes > 0, minutes < 60, 60 % minutes == 0 {
            return minutes == 1 ? "每分钟" : "每 \(minutes) 分钟"
        }
        return expression.isEmpty ? "循环" : expression
    }

    static func read(_ entries:[Record], active:Set<String>) -> [Self] {
        var remaining = active
        return entries.compactMap { entry -> Self? in
            let id = entry.string("id")
            guard id.hasPrefix("cron-"), id.count > 5, let recurring = entry.fields["recurring"] as? Bool,
                  remaining.remove(id) != nil else { return nil }
            let timestamp = entry.integer("nextFireAt")
            let date = timestamp > 0 ? Date(timeIntervalSince1970:Double(timestamp)/1000) : nil
            return Self(id:id,expression:entry.string("schedule"),recurring:recurring,next:date,firing:entry.flag("firing"))
        }.sorted {
            if $0.firing != $1.firing { return $0.firing }
            return ($0.next ?? .distantFuture, $0.id) < ($1.next ?? .distantFuture, $1.id)
        }
    }
}

/// A launch receipt, a running process and a completed command are different
/// observations. Keep each task on the answer that launched it.
struct ReplyWork: Identifiable, Equatable {
    enum Kind: String, CaseIterable {
        case monitor, background, agent
        var label:String {
            switch self {
            case .monitor: return "监控"
            case .background: return "后台命令"
            case .agent: return "子 Agent"
            }
        }
    }

    enum State: String {
        case running, started, completed, cancelled, interrupted, failed, timedOut = "timed_out"
        case deadline = "deadline_passed", unconfirmed, unknown

        init(_ raw:String) {
            switch raw {
            case "stopped", "closed": self = .cancelled
            case "error", "errored": self = .failed
            case "receipt", "recorded": self = .unconfirmed
            default: self = Self(rawValue:raw) ?? .unknown
            }
        }
        var terminal:Bool { [.completed,.cancelled,.interrupted,.failed,.timedOut].contains(self) }
        var label:String {
            switch self {
            case .running: return "执行中"
            case .started: return "已启动"
            case .completed: return "已完成"
            case .cancelled: return "已停止"
            case .failed: return "失败"
            case .timedOut: return "已超时"
            case .interrupted: return "已中断"
            case .deadline: return "已过预计期限"
            case .unconfirmed: return "待确认"
            case .unknown: return "结果待核对"
            }
        }
    }

    let id:String
    var taskID:String
    var kind:Kind
    var title:String
    var state:State
    var detail = ""
    var startedAt:Date?
    var updatedAt:Date?
    var expiresAt:Date?
    var exitCode:Int?
    var model = ""
    var command = ""
    var attachedToTool = false

    private static func date(_ value:Any?) -> Date? {
        if let ms = value as? NSNumber, ms.doubleValue.isFinite, ms.doubleValue > 0 {
            return Date(timeIntervalSince1970:ms.doubleValue / 1000)
        }
        return (value as? String).flatMap(ChatMessage.date)
    }

    static func index(_ page:Record, session:String) -> [String:Self] {
        var result: [String:Self] = [:]
        for row in page.list("monitors") where row.string("sessionId").or(session) == session {
            let id = row.string("id")
            guard !id.isEmpty else { continue }
            var value = Self(id:id,taskID:id,kind:.monitor,title:row.string("description").or("监控"),
                             state:State(row.string("state")))
            value.startedAt = date(row.fields["createdAt"])
            value.updatedAt = date(row.fields["updatedAt"])
            value.expiresAt = date(row.fields["expiresAt"])
            result[id] = value
        }
        return result
    }

    static func read(_ task:Record, tool:Record = Record(), monitors:[String:Self] = [:]) -> Self? {
        let input = tool.object("input")
        let name = tool.string("name").split(separator:".").last
        let kind:Kind
        if let supplied = Kind(rawValue:task.string("kind")) { kind = supplied }
        else if name == "Monitor" { kind = .monitor }
        else if name == "Agent" || name == "Task" || name == "spawn_agent" { kind = .agent }
        else if input.flag("run_in_background") { kind = .background }
        else { return nil }
        let taskID = task.string("id").or(task.string("threadId"))
        let key = tool.string("id").or(task.string("key")).or(taskID)
        guard !key.isEmpty else { return nil }
        let monitor = kind == .monitor ? monitors[taskID] : nil
        // Raw arguments and environment assignments belong only in details.
        let fallback = kind == .background ? task.string("commandTitle") : task.string("name")
        let label = monitor?.title ?? input.string("description").trimmed.or(fallback).or(kind.label)
        var state = State(task.string("state").or(tool.string("state") == "error" ? "failed" : "started"))
        if !state.terminal, let monitor { state = monitor.state }
        var value = Self(id:key,taskID:taskID,kind:kind,title:String(label.prefix(240)),state:state)
        value.attachedToTool = !tool.string("id").isEmpty
        value.detail = String(task.string("detail").trimmed.prefix(1600))
        value.startedAt = date(task.fields["startedAt"]) ?? monitor?.startedAt ?? date(tool.fields["timestamp"])
        value.updatedAt = date(task.fields["updatedAt"]) ?? monitor?.updatedAt
        value.expiresAt = monitor?.expiresAt ?? date(task.fields["expiresAt"])
        value.exitCode = task.fields["exitCode"] as? Int
        value.model = task.string("model")
        if kind == .background {
            value.command = String(input.string("command").or(input.string("cmd")).or(task.string("name")).prefix(1600))
        }
        return value
    }

    func status(active:Set<String>, now:Date, streaming:Bool = false) -> State {
        if state.terminal { return state }
        if active.contains(taskID) || streaming && state == .running { return .running }
        if kind == .monitor {
            if let expiresAt, expiresAt <= now { return .deadline }
            return state == .running ? .started : state
        }
        return state == .started || state == .running ? .unconfirmed : state
    }

    mutating func update(_ status:State, detail:String, at:Date?) {
        if state.terminal && state != status { return }
        if let at, let updatedAt, at < updatedAt && !status.terminal { return }
        if status == .started && state == .running { return }
        if state != status { self.detail = "" }
        state = status
        if !detail.isEmpty { self.detail = String(detail.prefix(1600)) }
        if let at { updatedAt = at }
    }

    mutating func receipt(_ data:Record) {
        let receipt = data.object("taskReceipt")
        let id = receipt.string("taskId").or(receipt.string("backgroundTaskId")).or(receipt.string("agentId"))
        if !id.isEmpty { taskID = id }
        let date = Self.date(data.fields["timestamp"])
        if kind == .monitor, let date, let ms = receipt.fields["timeoutMs"] as? Int, ms > 0 {
            expiresAt = date.addingTimeInterval(Double(ms)/1000)
        }
        if data.flag("isError") { update(.failed,detail:"",at:date) }
        else if !receipt.string("status").isEmpty {
            let state = State(receipt.string("status"))
            if state.terminal { update(state,detail:"",at:date) }
        }
    }

    struct Group: Identifiable {
        let id: Kind
        let items:[ReplyWork]
        var title:String { "\(id.label) \(items.count)" }
        func summary(active:Set<String>,now:Date,streaming:Bool = false) -> String {
            let counts = Dictionary(grouping:items) { $0.status(active:active,now:now,streaming:streaming) }
            return [State.running,.failed,.deadline,.timedOut,.started,.unconfirmed,.unknown,.cancelled,.interrupted,.completed]
                .compactMap { state in
                    guard let count = counts[state]?.count else { return nil }
                    return counts.count > 1 || state == .running ? "\(count) \(state.label)" : state.label
                }.joined(separator:"  ")
        }
    }

    static func groups(_ tasks:[Self]) -> [Group] {
        guard !tasks.isEmpty else { return [] }
        return Kind.allCases.compactMap { kind in
            // Finished shell results stay with their commands in the process log.
            let items = tasks.filter { $0.kind == kind && !(kind == .background && $0.state.terminal && $0.attachedToTool) }
            return items.isEmpty ? nil : Group(id:kind,items:items)
        }
    }
}

extension ChatMessage {
    mutating func addWork(_ value:ReplyWork) {
        if let i = work.firstIndex(where:{ $0.id == value.id || (!value.taskID.isEmpty && $0.taskID == value.taskID) }) {
            var next = value
            next.attachedToTool = work[i].attachedToTool || value.attachedToTool
            if next.taskID.isEmpty { next.taskID = work[i].taskID }
            if next.title == next.kind.label { next.title = work[i].title }
            if next.startedAt == nil { next.startedAt = work[i].startedAt }
            if next.expiresAt == nil { next.expiresAt = work[i].expiresAt }
            if work[i].state.terminal || (work[i].state == .running && !next.state.terminal) {
                next.state = work[i].state
                if next.detail.isEmpty { next.detail = work[i].detail }
            }
            work[i] = next
        } else { work.append(value) }
    }
}

extension ThreadState {
    func activeWork(_ ids:Set<String>) -> [ReplyWork] {
        guard !ids.isEmpty else { return [] }
        var left = ids, result: [ReplyWork] = []
        for row in history.reversed() where !row.work.isEmpty {
            for item in row.work.reversed() where left.remove(item.taskID) != nil {
                if !item.state.terminal { result.append(item) }
            }
            if left.isEmpty { break }
        }
        for id in left.sorted() {
            if let monitor = monitors[id], !monitor.state.terminal { result.append(monitor) }
        }
        return result
    }

    // Late reports belong to the launching call, even if the user has
    // already submitted another prompt on the same connection.
    func receiveWork(_ event:Event) -> Bool {
        let data = event.data
        if event.name == "subtask_started" || event.name == "subtask_finished" {
            let id = data.string("taskId").or(data.string("id"))
            guard !id.isEmpty else { return true }
            if event.name == "subtask_started" {
                guard let row = history.lastIndex(where:{ !$0.user && $0.turnID == data.string("messageId").or(messageID) }) else { return true }
                let kind:ReplyWork.Kind = data.string("kind") == "background" ? .background : .agent
                history[row].addWork(ReplyWork(id:id,taskID:id,kind:kind,title:data.string("name").or(kind.label),
                                               state:.running,startedAt:ChatMessage.date(data.string("timestamp"))))
            } else if let row = history.lastIndex(where:{ $0.work.contains(where: { $0.taskID == id }) }),
                      let i = history[row].work.firstIndex(where:{ $0.taskID == id }) {
                history[row].work[i].update(data.flag("isError") ? .failed : .completed,
                    detail:data.string("summary").or(data.string("error")),at:ChatMessage.date(data.string("timestamp")))
            }
            return true
        }
        if event.name == "status" && data.string("kind") == "background_task" {
            let id = data.string("id"), tool = data.string("toolId")
            guard !id.isEmpty else { return true }
            for row in history.indices.reversed() where !history[row].user {
                if let i = history[row].work.firstIndex(where: { $0.taskID == id || !tool.isEmpty && $0.id == tool }) {
                    history[row].work[i].taskID = id
                    history[row].work[i].update(.init(data.string("state")),detail:data.string("detail"),at:ChatMessage.date(data.string("timestamp")))
                    return true
                }
            }
            if !tool.isEmpty, let last = history.indices.last, !history[last].user,
               data.string("messageId").or(messageID) == messageID, data.string("state") == "running" {
                let call = history[last].tools.first { $0.id == tool }
                history[last].addWork(ReplyWork(id:tool,taskID:id,kind:call?.name == "Monitor" ? .monitor : .background,
                    title:call?.label.trimmed.or("后台命令") ?? "后台命令",state:.running,detail:data.string("detail"),
                    startedAt:ChatMessage.date(data.string("timestamp")),attachedToTool:call != nil))
            }
            return true
        }
        if event.name == "status" && data.string("kind") == "codex_task" {
            if let value = ReplyWork.read(data.object("task")),
               let row = history.lastIndex(where:{ !$0.user && $0.turnID == data.string("messageId").or(messageID) }) {
                history[row].addWork(value)
            }
            return true
        }
        return false
    }
}
