import Foundation

struct Followup: Identifiable {
    let id: String
    let prompt: String
    let pictures: [Picture]
    let mode: String
    var accepted = false
    var unknown = false
    var label: String {
        if unknown { return "待核对" }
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

    func acceptFollowup(_ id:String) {
        guard let i = followups.firstIndex(where: { $0.id == id }) else { return }
        followups[i].accepted = true
        followups[i].unknown = false
    }

    // An input acknowledgement doesn't hand over the active turn. Only the
    // executor's turn event switches ownership, including forwarded Claude input.
    func startFollowup(_ id:String) {
        guard let i = followups.firstIndex(where: { $0.id == id }) else { return }
        let item = followups.remove(at:i)
        var input = ChatMessage(user:true,text:item.prompt)
        input.images = item.pictures
        history.append(input)
        history.append(ChatMessage(user:false,text:""))
        messageID = id
        permission = nil
        stage = ""
        finished = false
    }
}

extension Workspace {
    func appendInput(_ chat:ThreadState, steer:Bool) {
        guard chat.sending, !chat.submittingFollowup, !chat.awaitingReceipt, let target = chat.stop,
              !chat.isNew, !chat.nativeAttached, canSubmit(chat) else { return }
        let session = chat.row.id
        let id = UUID().uuidString.lowercased()
        let mode = chat.followupMode(steer:steer)
        let item = Followup(id:id,prompt:chat.prompt,pictures:chat.pictures,mode:mode)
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
        let query = ["sessionId":chat.row.id,"machineId":chat.row.machine,"messageId":id]
        guard let receipt = try? await panel.json("chat/receipt",query),
              receipt.string("delivery") == "accepted", receipt.string("messageId") == id,
              receipt.string("jobId") == job, receipt.string("sessionId") == chat.row.id else { return }
        chat.acceptFollowup(id)
    }
}
