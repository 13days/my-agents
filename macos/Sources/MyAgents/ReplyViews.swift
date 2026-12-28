import SwiftUI

/// The timeline is expanded while the agent works. After completion the
/// primary reply stays visible even when all intermediate steps are closed.
struct WorkSummary: View {
    let item: ChatMessage
    let turn: ReplyTurn
    let live: Bool
    let fetching: Bool
    let fetch: () -> Void
    @State private var userExpanded: Bool?

    private var expanded: Bool {
        userExpanded ?? (live || turn.answer.isEmpty || item.interrupted)
    }

    var body: some View {
        let failures = item.tools.filter { $0.state == "error" }.count
        VStack(alignment: .leading, spacing: 9) {
            Button { userExpanded = !expanded } label: {
                HStack(spacing: 6) {
                    if !turn.steps.isEmpty {
                        Image(systemName: expanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold)).frame(width: 12)
                    }
                    if live, let start = item.startedAt {
                        TimelineView(.periodic(from: start, by: 1)) { context in
                            let ms = Int(context.date.timeIntervalSince(start) * 1000)
                            Text("已工作 " + ReplyTurn.duration(ms)).monospacedDigit()
                        }
                    } else if live {
                        Text("正在工作")
                    } else if item.durationMs > 0 {
                        Text("用时 " + ReplyTurn.duration(item.durationMs)).monospacedDigit()
                    } else { Text("执行过程") }
                    if !item.tools.isEmpty {
                        Text("·")
                        Text(Invocation.summary(item.tools[...])).lineLimit(1).truncationMode(.tail)
                    }
                    if failures > 0 { Text("\(failures) 次失败").foregroundStyle(.red).fixedSize() }
                }
                .font(.callout).foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(turn.steps.isEmpty)
            if expanded && !turn.steps.isEmpty {
                VStack(alignment: .leading, spacing: 11) {
                    ForEach(turn.steps.indices, id: \.self) { i in
                        switch turn.steps[i] {
                        case .note(let text):
                            MarkdownText(text: text).equatable()
                        case .tools(let range):
                            ToolGroup(tools: item.tools[range], fetching: fetching, fetch: fetch)
                                .id(item.tools[range.lowerBound].id)
                        }
                    }
                }
                .padding(.leading, 15).padding(.vertical, 3)
                .overlay(alignment: .leading) {
                    Capsule().fill(.secondary.opacity(0.25)).frame(width: 2)
                }
            }
        }
        .onChange(of: live) { userExpanded = nil }
    }
}

private struct ToolGroup: View {
    let tools: ArraySlice<Invocation>
    let fetching: Bool
    let fetch: () -> Void
    @State private var open = false
    var body: some View {
        if tools.count == 1, let tool = tools.first {
            ToolDetail(tool: tool, fetching: fetching, fetch: fetch)
        } else {
            DisclosureGroup(isExpanded: $open) {
                if open {
                    LazyVStack(alignment: .leading, spacing: 9) {
                        ForEach(tools) { tool in ToolDetail(tool: tool, fetching: fetching, fetch: fetch) }
                    }.padding(.vertical, 8)
                }
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "wrench.and.screwdriver")
                    Text(Invocation.summary(tools)).lineLimit(2)
                    if let running = tools.last(where: { $0.state == "running" }) {
                        Text("正在调用 " + running.name).lineLimit(1)
                    }
                    let errors = tools.filter { $0.state == "error" }.count
                    if errors > 0 { Text("\(errors) 次失败").foregroundStyle(.red).fixedSize() }
                }.font(.callout).foregroundStyle(.secondary)
            }
        }
    }
}

struct ReplyActions: View {
    let item: ChatMessage
    let answer: String
    let scrollToStart: () -> Void
    let quote: () -> Void
    @State private var showUsage = false
    var body: some View {
        HStack(spacing: 12) {
            if !answer.isEmpty {
                CopyButton(text: answer, hint: "复制答复")
                Button(action: quote) { Image(systemName: "arrowshape.turn.up.left") }
                    .help("引用答复到输入框").accessibilityLabel("引用答复")
            }
            Button(action: scrollToStart) { Image(systemName: "arrow.up.to.line") }
                .help("回到本条回复开头").accessibilityLabel("回到本条回复开头")
            Text(item.time).monospacedDigit()
            if !item.usageDetail.isEmpty {
                Button { showUsage.toggle() } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chart.bar")
                        Text(item.usage.or("本轮用量")).monospacedDigit().lineLimit(1)
                    }
                }.help("查看本轮用量")
                    .popover(isPresented: $showUsage) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("本轮用量").font(.headline)
                            Text(item.usageDetail).textSelection(.enabled)
                        }.padding(16).frame(maxWidth: 380)
                    }
            }
        }.buttonStyle(.plain).font(.callout).foregroundStyle(.secondary)
    }
}
