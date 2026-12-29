import Foundation

// A display observation never changes the next prompt's account or model.
struct ModelDisplay {
    let account: String
    let model: String
    let source: String
    let suffix: String

    var title: String { "\(account) - \(model)\(suffix)" }
    var help: String { title + "\n" + source }
}

struct ModelLookup: Equatable {
    let session: String
    let engine: String
    let machine: String
    let job: String
    let message: String
    let since: Date

    @MainActor init?(_ chat: ThreadState) {
        guard chat.active, !chat.isNew,
              let prompt = chat.history.last(where: { $0.user }),
              let start = prompt.timestamp ?? chat.history.last?.startedAt else { return nil }
        session = chat.row.id
        engine = chat.row.engine
        machine = chat.row.machine
        job = chat.sending ? chat.job : chat.row.target?.job ?? ""
        message = chat.sending ? chat.messageID : chat.row.target?.message ?? prompt.id
        since = start
    }

    func request(_ result: Record) -> Record? {
        let request = result.object("request")
        guard result.string("sessionId") == session, result.string("engine") == engine,
              let date = ChatMessage.date(request.string("at")), date >= since,
              ["pending","success"].contains(request.string("state")) else { return nil }
        return request
    }
}

extension Workspace {
    func modelDisplay(_ chat: ThreadState, request: Record? = nil) -> ModelDisplay {
        let configured = accountLabel(chat)
        guard chat.active else {
            return ModelDisplay(account:configured, model:chat.model.or("自动选择"), source:"下一轮的代理、模型与推理强度", suffix:"")
        }

        // proxy/sessions can retain a previous request for several minutes.
        // Its model is the client alias, not necessarily the mapped destination.
        let live = ModelLookup(chat).flatMap { key in
            routes.list("items").first {
                $0.string("id").lowercased() == key.session.lowercased() &&
                $0.string("engine").or("claude") == key.engine &&
                (($0.fields["lastAt"] as? NSNumber)?.doubleValue ?? 0) >= key.since.timeIntervalSince1970 * 1000
            }
        }
        let account = request?.string("proxyName").trimmed ?? ""
        let proxy = account.or(live?.string("accountName") ?? "").or(configured)
        func display(_ model: String, _ source: String, _ suffix: String = "") -> ModelDisplay {
            ModelDisplay(account:proxy,model:model,source:source,suffix:suffix)
        }
        let item = chat.history.last
        let response = request?.string("responseModel").trimmed ?? ""
        if let item, !item.user, !item.configuredModel, !item.model.isEmpty,
           item.model != "多个模型" || response.isEmpty {
            return display(item.model,"本轮回复报告")
        }
        if !response.isEmpty { return display(response,"上游返回") }
        if let mapped = request?.string("model").trimmed, !mapped.isEmpty {
            return display(mapped,"代理转发，等待上游确认","（转发）")
        }
        let requested = (live?.string("model") ?? "").or(chat.sending ? chat.launchModel : "")
        if !requested.isEmpty { return display(requested,"本轮请求，等待上游确认","（请求）") }
        let setting = chat.model.or(item?.configuredModel == true ? item?.model ?? "" : "")
        if !setting.isEmpty { return display(setting,"配置模型，等待上游确认","（配置）") }
        return display("确认中…","尚未收到本轮模型信息")
    }
}

extension ThreadState {
    var summaryTarget: StopTarget? {
        guard !sending, row.running, history.last?.user == false else { return nil }
        return row.target
    }

    // An already running turn may have been started elsewhere. The transcript
    // can lag behind the SSE stream. Only watch the exact job and message, and
    // never put replay events through the sending/receipt state machine.
    func watchSummaries(_ target: StopTarget, panel: Panel) async {
        let session = row.id, machine = row.machine
        var verified = false, replay = true
        var tools = Set<String>()
        var pending = ChatMessage(user:false,text:"")
        let query = ["machineId":machine, "jobId":target.job]
        try? await panel.events("chat/\(session)/events",query:query) { event in
            guard !Task.isCancelled, self.row.id == session, self.row.machine == machine,
                  self.summaryTarget == target else { return true }
            let data = event.data
            if event.name == "meta" {
                verified = data.string("jobId") == target.job && data.string("sessionId") == session
                return !verified
            }
            guard verified, event.name != "end" else { return true }
            if event.name == "replay_end" {
                replay = false
            } else {
                guard data.string("messageId") == target.message,
                      event.cursor.hasPrefix(target.job + ":") else { return false }
                switch event.name {
                case "tool": tools.insert(data.string("id")); return false
                case "text": pending.appendText(data, toolsBefore:tools.count)
                case "reasoning":
                    ProgressSummary.record(data, in:&pending.summaries, before:tools.count, offset:pending.text.utf16.count)
                case "done", "error", "stopped": return true
                default: return false
                }
            }
            if !replay {
                let index = self.history.count - 1
                if !pending.summaries.isEmpty { self.history[index].summaries = pending.summaries }
                self.history[index].extendProgress(from:pending)
            }
            return false
        }
    }

    // A poll can replace even a just-completed streamed row. Carry positions
    // only across matching turns, never by a recycled array index alone.
    func replaceHistory(_ incoming: [ChatMessage]) {
        var page = incoming
        if let old = history.last, !old.user,
           let last = page.last, !last.user,
           let prompt = history.last(where:{ $0.user }), let next = page.last(where:{ $0.user }),
           prompt.text == next.text,
           (old.id == last.id && prompt.timestamp != nil && prompt.timestamp == next.timestamp) ||
            (!old.tools.isEmpty && old.tools.first?.id == last.tools.first?.id) {
            if row.running && !sending { page[page.count-1].extendProgress(from:old) }
            if last.summaries.isEmpty {
                page[page.count-1].summaries = old.summaries
            } else if last.summaries.map(\.id) == old.summaries.map(\.id) {
                // A history snapshot can have newer wording but no positions.
                page[page.count-1].summaries = zip(old.summaries,last.summaries).map { earlier, latest in
                    ProgressSummary(id:latest.id,text:latest.text,toolsBefore:earlier.toolsBefore,offset:earlier.offset)
                }
            }
        }
        history = page
    }
}

extension ChatMessage {
    // A snapshot and its stream represent the same text. Never concatenate
    // the two or guess where a message belongs when tools haven't loaded.
    mutating func extendProgress(from stream: ChatMessage) {
        guard let last = stream.starts.last, last.toolsBefore <= tools.count,
              stream.text.utf16.count > text.utf16.count, stream.text.hasPrefix(text) else { return }
        text = stream.text
        starts = stream.starts
    }
}
