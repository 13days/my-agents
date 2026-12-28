import SwiftUI

struct TurnProcess: View {
    @Environment(\.chatStyle) private var style
    let item: ChatMessage
    let turn: ReplyTurn
    let live: Bool
    let fetching: Bool
    let fetch: () -> Void
    var promptTime: Date? = nil
    @State private var expanded: Bool?
    @State private var openRuns: Set<String> = []
    @State private var openCalls: Set<String> = []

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
            let open = expanded ?? (turn.answer.isEmpty || item.interrupted)
            VStack(alignment: .leading, spacing: 10) {
                Button { expanded = !open } label: {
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
                    let open = openRuns.contains(first)
                    VStack(alignment: .leading, spacing: 8) {
                        ToolRunButton(label: ToolRunLabel(tools, live: trailing), open: open) {
                            if open {
                                openRuns.remove(first)
                            } else {
                                openRuns.insert(first)
                                if tools.count == 1 { openCalls.insert(first) }
                            }
                        }
                        if open {
                            LazyVStack(alignment: .leading, spacing: 12) {
                                ForEach(tools) { tool in
                                    ToolDetail(tool: tool, fetching: fetching, fetch: fetch,
                                               details: openCalls.contains(tool.id)) {
                                        if openCalls.contains(tool.id) { openCalls.remove(tool.id) }
                                        else { openCalls.insert(tool.id) }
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

struct ReplyActions: View {
    @Environment(\.chatStyle) private var style
    let engine: Engine
    let item: ChatMessage
    let answer: String
    let scrollToStart: () -> Void
    let quote: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                controls
                meter
            }.fixedSize()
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
        .font(.system(size: 11.5))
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
        HStack(spacing: 6) {
            HStack(spacing: 4) {
                if !answer.isEmpty {
                    CopyButton(text: answer, hint: "复制答复")
                    Button(action: quote) { Image(systemName: "arrowshape.turn.up.left") }
                        .help("引用答复到输入框").accessibilityLabel("引用答复")
                }
                Button(action: scrollToStart) { Image(systemName: "arrow.up.to.line") }
                    .help("回到本条回复开头").accessibilityLabel("回到本条回复开头")
            }
            .buttonStyle(QuietButton(compact: true))
            .padding(.leading, -5) // Align the first glyph, keeping its full hit area.
            MessageTime(item: item)
            if item.durationMs > 0 && item.tools.isEmpty && item.starts.count <= 1 {
                Text(ReplyTurn.duration(item.durationMs)).monospacedDigit()
            }
        }.fixedSize()
    }

    @ViewBuilder private var meter: some View {
        if !item.usageDetail.isEmpty {
            ReplyMeter(item: item)
        }
    }
}

private struct ReplyMeter: View {
    let item: ChatMessage
    @State private var expanded = false

    var body: some View {
        Button { expanded.toggle() } label: {
            HStack(spacing: 6) {
                Image(systemName: "chart.bar")
                if !item.usage.isEmpty { Text(item.usage) }
                if !item.apiEstimate.isEmpty {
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
