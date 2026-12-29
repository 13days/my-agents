import SwiftUI

// Retire the views of distant replies without losing their expansion state.
@Observable final class TurnDisclosure {
    var expanded: Bool?
    var openRuns: Set<String> = []
    var openCalls: Set<String> = []
}

struct TurnProcess: View {
    @Environment(\.chatStyle) private var style
    let item: ChatMessage
    let turn: ReplyTurn
    let live: Bool
    let fetching: Bool
    let fetch: () -> Void
    let disclosure: TurnDisclosure
    var promptTime: Date? = nil

    var body: some View {
        if live {
            VStack(alignment: .leading, spacing: 15) {
                if let start = item.startedAt ?? promptTime {
                    TimelineView(.periodic(from: start, by: 1)) { tick in
                        let elapsed = Int(tick.date.timeIntervalSince(start) * 1000)
                        Text("已工作 " + ReplyTurn.duration(elapsed))
                            .monospacedDigit().font(.callout).foregroundStyle(style.faint)
                    }
                }
                timeline
            }
        } else if !turn.steps.isEmpty {
            let open = disclosure.expanded ?? (turn.answer.isEmpty || item.interrupted)
            VStack(alignment: .leading, spacing: 10) {
                Button { disclosure.expanded = !open } label: {
                    HStack(spacing: 6) {
                        Image(systemName: open ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold)).frame(width: 12)
                        Text(item.durationMs > 0 ? "已工作 " + ReplyTurn.duration(item.durationMs) : "执行过程")
                            .monospacedDigit()
                        let failures = item.tools.filter { $0.state == "error" }.count
                        if failures > 0 { Text("\(failures) 次失败").foregroundStyle(style.danger) }
                    }
                    .font(.callout).foregroundStyle(style.faint).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if open {
                    timeline.padding(.leading, 15)
                        .overlay(alignment: .leading) {
                            Capsule().fill(style.outline).frame(width: 2)
                        }
                }
            }
        }
    }

    private var timeline: some View {
        LazyVStack(alignment: .leading, spacing: 13) {
            ForEach(turn.steps.indices, id: \.self) { i in
                switch turn.steps[i] {
                case .note(let text):
                    MarkdownText(text: text).equatable()
                case .tools(let range):
                    let tools = item.tools[range]
                    let first = item.tools[range.lowerBound].id
                    let trailing = live && i == turn.steps.count - 1
                    let open = disclosure.openRuns.contains(first)
                    VStack(alignment: .leading, spacing: 8) {
                        ToolRunButton(label: ToolRunLabel(tools, live: trailing), open: open) {
                            if open {
                                disclosure.openRuns.remove(first)
                            } else {
                                disclosure.openRuns.insert(first)
                                if tools.count == 1 { disclosure.openCalls.insert(first) }
                            }
                        }
                        if open {
                            LazyVStack(alignment: .leading, spacing: 12) {
                                ForEach(tools) { tool in
                                    ToolDetail(tool: tool, fetching: fetching, fetch: fetch,
                                               details: disclosure.openCalls.contains(tool.id)) {
                                        if disclosure.openCalls.contains(tool.id) { disclosure.openCalls.remove(tool.id) }
                                        else { disclosure.openCalls.insert(tool.id) }
                                    }
                                }
                            }
                            .padding(.leading, 20)
                        }
                    }.id(first)
                }
            }
        }
    }
}

private struct ToolRunButton: View {
    @Environment(\.chatStyle) private var style
    let label: ToolRunLabel
    let open: Bool
    let toggle: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: label.symbol).frame(width: 14)
                Text(verbatim: label.text)
                    .foregroundStyle(label.live ? style.ink : style.faint)
                    .lineLimit(2).layoutPriority(1)
                if label.failures > 0 { Text("\(label.failures) 次失败").foregroundStyle(style.danger).fixedSize() }
                if label.missing > 0 { Text("\(label.missing) 次未确认").fixedSize() }
                if label.succeeded { Image(systemName: "checkmark").font(.caption) }
                if !label.preview.isEmpty {
                    Text(verbatim: label.preview).font(.system(size: 12)).lineLimit(1)
                }
                Image(systemName: open ? "chevron.up" : "chevron.down")
                    .font(.caption2).opacity(open || hovering ? 1 : 0)
                Spacer(minLength: 0)
            }
            .font(.system(size: 13))
            .foregroundStyle(style.faint)
            .frame(minHeight: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(open ? "收起工具调用" : "展开工具调用和脚本")
        .accessibilityValue(open ? "已展开" : "已收起")
    }
}

struct MessageTime: View {
    let item: ChatMessage
    var body: some View {
        if let timestamp = item.timestamp {
            Text(item.time).monospacedDigit().fixedSize()
                .help(timestamp.formatted(date: .complete, time: .standard))
        }
    }
}

/// The three endpoints sit on a 14 pt grid like the branch action in Orca.
struct ForkGlyph: View {
    var body: some View {
        Path { path in
            for (x,y) in [(3,3),(11,3),(7,11)] {
                path.addEllipse(in:CGRect(x:x-2,y:y-2,width:4,height:4))
            }
            path.move(to:CGPoint(x:3,y:5))
            path.addCurve(to:CGPoint(x:7,y:9),control1:CGPoint(x:3,y:8),control2:CGPoint(x:7,y:6))
            path.move(to:CGPoint(x:11,y:5))
            path.addCurve(to:CGPoint(x:7,y:9),control1:CGPoint(x:11,y:8),control2:CGPoint(x:7,y:6))
        }.stroke(lineWidth:1.35).frame(width:14,height:14)
    }
}

struct QuoteSummary: View {
    @Environment(\.chatStyle) private var style
    let quote: ReplyQuote
    @State private var expanded = false
    var body: some View {
        Button { expanded.toggle() } label: {
            HStack(alignment:.firstTextBaseline, spacing:5) {
                Image(systemName:"arrowshape.turn.up.left")
                Text("回复 " + quote.label).fixedSize()
                Text("·")
                Text(verbatim: expanded ? quote.excerpt : quote.summary).lineLimit(expanded ? nil : 1)
            }.font(.system(size:12)).foregroundStyle(style.faint)
        }.buttonStyle(.plain).help(quote.excerpt)
    }
}

struct ReplyActions: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style
    let engine: Engine
    let item: ChatMessage
    let answer: String
    let compact: Bool
    let scrollToStart: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                controls
                meter
            }.fixedSize()
            if compact {
                HStack(spacing: 10) {
                    actions
                    if !item.usageDetail.isEmpty { ReplyMeter(item:item,iconOnly:true) }
                }
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    controls
                    meter
                }.fixedSize()
                VStack(alignment: .leading, spacing: 2) {
                    actions
                    attribution
                    meter
                }
            }
        }
        .font(.system(size: 12))
        .foregroundStyle(style.faint)
    }

    private var controls: some View {
        HStack(spacing: 12) {
            actions
            style.outline.frame(width: 1, height: 12)
            attribution
        }
    }

    private var attribution: some View {
        HStack(spacing: 6) {
            Image(systemName: engine.symbol).foregroundStyle(style.engineColor(engine.id))
            Text(engine.label).fontWeight(.medium).fixedSize()
            if !item.model.isEmpty {
                let name = item.configuredModel ? "配置模型 " + item.model : item.model
                Text(verbatim: name).lineLimit(1).truncationMode(.middle).help(name)
                    .textSelection(.enabled)
            }
        }
    }

    private var actions: some View {
        let point = answer.isEmpty ? nil : chat.forkPoint(item)
        return HStack(spacing: 4) {
            if !answer.isEmpty {
                CopyButton(text:answer, hint:"复制答复")
                Button { store.quote(answer,item:item,in:chat) } label: {
                    Image(systemName:"arrowshape.turn.up.left").frame(width:14)
                }.help("引用这条答复").accessibilityLabel("引用")
            }
            if let point {
                Button { store.startFork(chat,at:point) } label: {
                    if chat.pendingFork == point.index { RunningRing() }
                    else { ForkGlyph() }
                }
                .disabled(chat.pendingFork != nil)
                .help("从此分叉 · 复制到这条答复为止，共用工作目录")
                .accessibilityLabel("从此分叉")
            }
            Button(action:scrollToStart) { Image(systemName:"arrow.up").frame(width:14) }
                .help("回到本条回复开头").accessibilityLabel("回到本条回复开头")
            MessageTime(item:item)
            if item.durationMs > 0 && item.tools.isEmpty && item.starts.count <= 1 {
                Text(ReplyTurn.duration(item.durationMs)).monospacedDigit()
            }
            if let point {
                Button { store.askBeside(chat,at:point,preview:answer) } label: {
                    Text("旁支提问").font(.system(size:11.5))
                }.help("在旁边创建分支并提问").disabled(chat.pendingFork != nil)
            }
        }
        .buttonStyle(QuietButton(compact:true))
        .padding(.leading,-5)
        .fixedSize()
    }

    @ViewBuilder private var meter: some View {
        if !item.usageDetail.isEmpty {
            ReplyMeter(item: item)
        }
    }
}

private struct ReplyMeter: View {
    let item: ChatMessage
    var iconOnly = false
    @State private var expanded = false

    var body: some View {
        Button { expanded.toggle() } label: {
            HStack(spacing: 6) {
                Image(systemName: "chart.bar")
                if !iconOnly && !item.usage.isEmpty { Text(item.usage) }
                if !iconOnly && !item.apiEstimate.isEmpty {
                    if !item.usage.isEmpty { Text("·") }
                    Text(item.apiEstimate)
                }
            }.font(.system(size: 11.5)).monospacedDigit()
        }
        .buttonStyle(QuietButton(compact: true))
        .padding(.leading, -5)
        .help("查看本轮用量与计价明细")
        .popover(isPresented: $expanded, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 8) {
                Text("本轮用量").font(.headline)
                if !item.model.isEmpty { Text(item.model) }
                Text(item.usageDetail).monospacedDigit().textSelection(.enabled)
                Text(item.apiEstimate.isEmpty ? "本轮缺少完整的计价信息，暂无法估算费用。" : "按每次请求的公开 API 单价估算，实际费用以账单为准。")
                    .font(.callout).foregroundStyle(.secondary)
            }
            .font(.body).foregroundStyle(.primary)
            .frame(width: 340, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(16)
        }
    }
}
