import Foundation

struct Followup: Identifiable {
    let id: String
    let prompt: String
    let pictures: [Picture]
    let mode: String
    var accepted = false
    var unknown = false
    var promoted = false
    var activeID = ""
    var label: String {
        if unknown { return "正在同步" }
        if promoted { return "已请求优先" }
        if !accepted { return "发送中" }
        switch mode {
        case "insert": return "已追加"
        case "steer": return "正在打断"
        default: return "已排队"
        }
    }
}

extension ThreadState {
    var canSteer: Bool { active && row.engine == "codex" && stop != nil && sideDraft == nil }
    func followupMode(steer: Bool) -> String {
        if row.engine == "codex" { return steer ? "steer" : "queue" }
        return row.engine == "claude" ? "insert" : "queue"
    }

    func acceptFollowup(_ id:String, activeID:String = "") {
        guard let i = followups.firstIndex(where: { $0.id == id }) else { return }
        followups[i].accepted = true
        followups[i].unknown = false
        if !activeID.isEmpty { followups[i].activeID = activeID }
    }

    // An input acknowledgement doesn't hand over the active turn. Only the
    // executor's turn event switches ownership, including forwarded Claude input.
    func startFollowup(_ id:String) {
        guard let i = followups.firstIndex(where: { $0.id == id }) else { return }
        let item = followups.remove(at:i)
        var input = ChatMessage(user:true,text:item.prompt)
        input.images = item.pictures
        history.append(input)
        var response = ChatMessage(user:false,text:"")
        response.turnID = id
        history.append(response)
        messageID = id
        permission = nil
        stage = ""
        finished = false
    }
}

extension Workspace {
    // Promote the original queue entry. Never repost the prompt or its files.
    func prioritize(_ id:String, in chat:ThreadState, target:StopTarget) async {
        guard chat.canSteer, chat.stop == target, !chat.finished, !chat.followups.contains(where:\.promoted),
              let i = chat.followups.firstIndex(where:{ $0.id == id && $0.mode == "queue" && $0.accepted }),
              chat.followups[i].activeID == target.message else { return }
        chat.followups[i].promoted = true
        do {
            let ack = try await panel.json("chat/\(chat.row.id)/steer-queued",method:"POST",
                body:["jobId":target.job,"activeMessageId":target.message,"messageId":id])
            guard ack.flag("ok"), ack.string("messageId") == id, ack.string("jobId") == target.job,
                  ack.string("activeMessageId") == target.message else { throw PanelError(message:"优先执行回执不匹配") }
        } catch {
            guard chat.stop == target, chat.followups.contains(where:{$0.id == id}) else { return }
            chat.error = "未确认优先执行，消息没有重复发送。\(error.localizedDescription)"
        }
    }

    func appendInput(_ chat:ThreadState, steer:Bool) {
        guard chat.sending, !chat.submittingFollowup, !chat.awaitingReceipt, let target = chat.stop,
              !chat.isNew, !chat.nativeAttached, canSubmit(chat) else { return }
        let session = chat.row.id
        let id = UUID().uuidString.lowercased()
        let mode = chat.followupMode(steer:steer)
        let item = Followup(id:id,prompt:chat.prompt,pictures:chat.pictures,mode:mode,activeID:target.message)
        let draft = chat.draft, quote = chat.carriesReply ? chat.reply : nil
        var body: [String:Any] = ["messageId":id,"jobId":target.job,"prompt":item.prompt,"mode":mode]
        if !item.pictures.isEmpty { body["images"] = item.pictures.map(\.object) }
        chat.submittingFollowup = true
        chat.followups.append(item)
        chat.draft = ""; chat.pictures = []
        if quote != nil { chat.reply = nil }
        Task {
            defer { chat.submittingFollowup = false }
            do {
                let result = try await panel.json("chat/\(session)/input",method:"POST",body:body)
                guard result.string("messageId") == id, result.string("jobId").or(target.job) == target.job,
                      result.string("delivery") != "unknown" else { throw PanelError(message:"回执不匹配") }
                chat.acceptFollowup(id)
            } catch {
                guard let i = chat.followups.firstIndex(where: { $0.id == id && !$0.accepted }) else { return }
                if let failure = error as? PanelError, failure.rejected {
                    chat.followups.remove(at:i)
                    chat.draft = chat.draft.isEmpty ? draft : draft + "\n\n" + chat.draft
                    chat.pictures.insert(contentsOf:item.pictures,at:0)
                    if chat.reply == nil { chat.reply = quote }
                    chat.error = failure.message
                } else {
                    chat.followups[i].unknown = true
                    await verifyFollowup(chat,id:id,job:target.job)
                }
            }
        }
    }

    func verifyFollowup(_ chat:ThreadState,id:String,job:String) async {
        let query = ["sessionId":chat.row.id,"machineId":chat.row.machine,"messageId":id,"jobId":job]
        guard let receipt = try? await panel.json("chat/receipt",query), chat.job == job,
              receipt.string("delivery") == "accepted", receipt.string("messageId") == id,
              chat.row.machine == "local" || receipt.string("machineId") == chat.row.machine,
              receipt.string("jobId") == job, receipt.string("sessionId") == chat.row.id else { return }
        chat.acceptFollowup(id)
    }
}
