import SwiftUI

extension ReplyWork.State {
    func color(_ style:ChatStyle) -> Color {
        switch self {
        case .completed: return style.good
        case .failed,.timedOut: return style.danger
        case .running: return style.accent
        case .deadline,.started: return style.color(0xE6C38B,0x946006)
        default: return style.faint
        }
    }
}

private extension Date {
    var workTime:String { formatted(date:Calendar.current.isDateInToday(self) ? .omitted : .abbreviated,time:.standard) }
}

struct WorkDetails: View {
    let item:ReplyWork
    let status:ReplyWork.State
    var showCommand = true
    @Environment(\.chatStyle) private var style

    private var metadata:String {
        var parts = [String]()
        if let start = item.startedAt { parts.append("启动 " + start.workTime) }
        if let date = item.updatedAt, date != item.startedAt { parts.append("更新 " + date.workTime) }
        if let expiry = item.expiresAt, !status.terminal { parts.append("预计到期 " + expiry.workTime) }
        if let code = item.exitCode { parts.append("退出码 \(code)") }
        if !item.model.isEmpty { parts.append(item.model) }
        if !item.taskID.isEmpty { parts.append(item.taskID) }
        return parts.joined(separator:" · ")
    }

    var body: some View {
        VStack(alignment:.leading,spacing:4) {
            if !metadata.isEmpty {
                Text(verbatim:metadata).foregroundStyle(style.faint).monospacedDigit()
            }
            if showCommand && !item.command.isEmpty && item.command != item.title {
                Text(verbatim:item.command).font(.system(size:12,design:.monospaced)).foregroundStyle(style.muted)
            }
            if !item.detail.isEmpty && item.detail != item.title {
                Text(verbatim:item.detail).foregroundStyle(style.ink)
            }
            if status == .deadline { Text("已过预计期限，结果未知").foregroundStyle(style.muted) }
            if status == .unconfirmed { Text("已收到启动记录，尚未确认结果").foregroundStyle(style.muted) }
        }.font(.system(size:12)).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
    }
}

struct ReplyWorkView: View {
    let items:[ReplyWork]
    let active:Set<String>
    let streaming:Bool
    let disclosure:TurnDisclosure
    @Environment(\.chatStyle) private var style

    @State private var lastExpiry = Date.distantPast

    var body: some View {
        let groups = ReplyWork.groups(items)
        let now = max(lastExpiry,Date())
        let next = items.compactMap { item -> Date? in
            guard item.kind == .monitor, !item.state.terminal, let end = item.expiresAt, end > now else { return nil }
            return end
        }.min()
        if !groups.isEmpty {
            VStack(alignment:.leading,spacing:0) {
                ForEach(groups) { group in
                    if group.id != groups.first?.id { style.outline.frame(height:1) }
                    section(group,now:now)
                }
            }
            .frame(maxWidth:.infinity,alignment:.leading)
            .task(id:next) {
                // Schedule only the next real transition. A timeline based on
                // the current draw time can keep invalidating an idle window.
                guard let next else { return }
                do { try await Task.sleep(for:.seconds(max(0,next.timeIntervalSinceNow))) } catch { return }
                if !Task.isCancelled { lastExpiry = next }
            }
        }
    }

    private func section(_ group:ReplyWork.Group,now:Date) -> some View {
        let expanded = disclosure.openGroups.contains(group.id)
        let states = group.items.map { $0.status(active:active,now:now,streaming:streaming) }
        let primary = [ReplyWork.State.running,.failed,.timedOut,.deadline,.started]
            .first(where:states.contains) ?? states.first ?? .unknown
        return VStack(alignment:.leading,spacing:0) {
            Button {
                if expanded { disclosure.openGroups.remove(group.id) }
                else { disclosure.openGroups.insert(group.id) }
            } label: {
                HStack(spacing:8) {
                    Circle().fill(primary.color(style)).frame(width:6,height:6)
                    Text(group.title).fontWeight(.medium).foregroundStyle(style.ink).fixedSize()
                    Spacer(minLength:2)
                    Text(group.summary(active:active,now:now,streaming:streaming))
                        .font(.system(size:12)).foregroundStyle(style.faint)
                        .multilineTextAlignment(.trailing).fixedSize(horizontal:false,vertical:true)
                    Image(systemName:expanded ? "chevron.down":"chevron.right")
                        .font(.system(size:11,weight:.medium)).foregroundStyle(style.faint).frame(width:12)
                }.font(.system(size:13)).frame(minHeight:36).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityValue(expanded ? "已展开":"已收起")
            if expanded {
                let rows = VStack(alignment:.leading,spacing:8) {
                    ForEach(group.items) { item in
                        let status = item.status(active:active,now:now,streaming:streaming)
                        let open = item.kind == .monitor || disclosure.openWork.contains(item.id)
                        VStack(alignment:.leading,spacing:4) {
                            let heading = HStack(alignment:.firstTextBaseline,spacing:6) {
                                if item.kind != .monitor {
                                    Image(systemName:open ? "chevron.down":"chevron.right").font(.caption2)
                                }
                                Text(verbatim:item.title).lineLimit(open ? nil : 1).truncationMode(.middle)
                                    .fixedSize(horizontal:false,vertical:true).foregroundStyle(style.ink)
                                Spacer(minLength:4)
                                Text(status.label).foregroundStyle(status.color(style)).fixedSize()
                            }.font(.system(size:12)).frame(minHeight:20).contentShape(Rectangle())
                            if item.kind == .monitor {
                                heading
                            } else {
                                Button {
                                    if open { disclosure.openWork.remove(item.id) }
                                    else { disclosure.openWork.insert(item.id) }
                                } label: { heading }.buttonStyle(.plain)
                            }
                            if open { WorkDetails(item:item,status:status) }
                        }
                    }
                }.padding(.leading,14).padding(.trailing,3).padding(.bottom,10).frame(maxWidth:.infinity,alignment:.leading)
                if group.items.count > 6 {
                    ScrollView { rows }.frame(height:234)
                } else { rows }
            }
        }
    }
}

private struct ScheduleDetail: View {
    let timer: SessionSchedule
    @Environment(\.chatStyle) private var style
    var body: some View {
        VStack(alignment:.leading,spacing:5) {
            HStack {
                Label("定时任务 · " + timer.frequency,systemImage:"clock").fontWeight(.medium)
                Spacer(minLength:4)
                Text(verbatim:timer.taskID).font(.system(.caption,design:.monospaced))
                    .textSelection(.enabled).foregroundStyle(style.faint)
            }
            if timer.firing {
                Text("正在执行").foregroundStyle(style.accent)
            } else if let next = timer.next {
                Text("预计触发 " + next.workTime).monospacedDigit().foregroundStyle(style.muted)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}

/// A live handle remains visible when its launching reply is above the
/// viewport. A receipt without an active handle never creates this banner.
struct BackgroundWorkBar: View {
    let store:Workspace
    let chat:ThreadState
    @Environment(\.chatStyle) private var style
    @State private var open = false

    var body: some View {
        let active = store.activeTaskIDs(chat.row)
        if !active.isEmpty || store.isBackgroundOnly(chat.row) {
            let tasks = chat.activeWork(active)
            let schedules = store.activeSchedules(chat.row)
            let onlyTimers = !schedules.isEmpty && schedules.count == active.count
            let newest = tasks.max { ($0.updatedAt ?? .distantPast) < ($1.updatedAt ?? .distantPast) }
            let label = onlyTimers ? (active.count == 1 ? "定时任务" : "定时任务 \(active.count)") :
                active.count == 1 && newest?.kind == .monitor ? "监控中" :
                (active.isEmpty ? "后台运行中" : "后台运行中 \(active.count)")
            Button { open.toggle() } label: {
                HStack(spacing:7) {
                    Image(systemName:onlyTimers ? "clock" : "bolt.fill").foregroundStyle(style.color(0xF0BD58,0x995900))
                    Text(label).fontWeight(.medium).fixedSize()
                    let title = newest?.title ?? schedules.first?.frequency ?? "等待任务详情"
                    let report = newest?.kind == .monitor ? newest?.detail ?? "" : ""
                    let summary = !report.isEmpty && report != title ? title + " · " + report : title
                    Text(verbatim:summary).foregroundStyle(style.muted).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength:0)
                    if let timer = schedules.first {
                        ViewThatFits(in:.horizontal) {
                            if timer.firing {
                                Text(onlyTimers ? "正在执行" : "定时任务执行中").fixedSize().foregroundStyle(style.accent)
                            } else if let next = timer.next {
                                Text((onlyTimers ? "预计触发 " : "定时任务 ") + next.workTime).fixedSize()
                            }
                            Text(onlyTimers ? timer.taskID : "定时任务 \(schedules.count)").fixedSize()
                            EmptyView()
                        }.monospacedDigit().foregroundStyle(style.faint)
                    } else if let task = newest {
                        ViewThatFits(in:.horizontal) {
                            if !task.detail.isEmpty, let updated = task.updatedAt {
                                Text("最近回报 " + updated.workTime).fixedSize()
                            }
                            if let expiry = task.expiresAt {
                                Text("预计到期 " + expiry.workTime).fixedSize()
                            }
                            if let start = task.startedAt { Text(start.workTime).fixedSize() }
                            EmptyView()
                        }.monospacedDigit().foregroundStyle(style.faint)
                    }
                    Image(systemName:"chevron.right").font(.caption2).foregroundStyle(style.faint)
                }.font(.system(size:12)).foregroundStyle(style.ink)
                    .padding(.horizontal,6).frame(minHeight:28).contentShape(Rectangle())
            }.buttonStyle(.plain).help("查看后台运行状态和最近回报")
                .popover(isPresented:$open,arrowEdge:.top) {
                    VStack(alignment:.leading,spacing:10) {
                        Text("后台任务").font(.headline)
                        if tasks.isEmpty && schedules.isEmpty {
                            Text("执行机确认后台仍有任务，暂未收到对应的详情。")
                        } else {
                            let rows = VStack(alignment:.leading,spacing:12) {
                                ForEach(schedules) { timer in ScheduleDetail(timer:timer) }
                                if !schedules.isEmpty {
                                    Text("Claude Code 会在空闲时执行，结果会回到本会话。可继续提问，或请 Claude 按编号取消任务。")
                                        .font(.callout).foregroundStyle(style.muted).fixedSize(horizontal:false,vertical:true)
                                }
                                ForEach(tasks) { task in
                                    VStack(alignment:.leading,spacing:5) {
                                        Text(task.kind.label + " · " + task.title).fontWeight(.medium)
                                        WorkDetails(item:task,status:.running)
                                        if task.detail.isEmpty { Text("等待新的回报").font(.caption).foregroundStyle(style.faint) }
                                    }.frame(maxWidth:.infinity,alignment:.leading)
                                }
                            }
                            ViewThatFits(in:.vertical) {
                                rows.fixedSize(horizontal:false,vertical:true)
                                ScrollView { rows }
                            }.frame(maxHeight:330)
                        }
                    }.frame(width:360,alignment:.leading).padding(14).background(style.lifted)
                }
        }
    }
}
