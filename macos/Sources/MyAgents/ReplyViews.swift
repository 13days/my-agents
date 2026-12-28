import SwiftUI

/// During a turn there is no disclosure or synthetic summary at any level.
/// The same rows become the contents of one disclosure once the turn settles.
struct TurnProcess: View {
    let item: ChatMessage
    let turn: ReplyTurn
    let live: Bool
    let fetching: Bool
    let fetch: () -> Void
    @State private var expanded: Bool?

    var body: some View {
        if live {
            timeline
        } else if !turn.steps.isEmpty {
            let open = expanded ?? (turn.answer.isEmpty || item.interrupted)
            VStack(alignment: .leading, spacing: 10) {
                Button { expanded = !open } label: {
                    HStack(spacing: 6) {
                        Image(systemName: open ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold)).frame(width: 12)
                        Text(item.durationMs > 0 ? "用时 " + ReplyTurn.duration(item.durationMs) : "执行过程")
                            .monospacedDigit().fixedSize()
                        if !item.tools.isEmpty {
                            Text("·")
                            Text(Invocation.summary(item.tools[...])).lineLimit(1).truncationMode(.tail)
                        }
                        let failures = item.tools.filter { $0.state == "error" }.count
                        if failures > 0 { Text("\(failures) 次失败").foregroundStyle(.red).fixedSize() }
                    }
                    .font(.callout).foregroundStyle(.secondary).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if open {
                    timeline.padding(.leading, 15)
                        .overlay(alignment: .leading) {
                            Capsule().fill(.secondary.opacity(0.25)).frame(width: 2)
                        }
                }
            }
        }
    }

    private var timeline: some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            ForEach(turn.steps.indices, id: \.self) { i in
                switch turn.steps[i] {
                case .note(let text):
                    MarkdownText(text: text).equatable()
                case .tool(let index):
                    let tool = item.tools[index]
                    ToolDetail(tool: tool, fetching: fetching, fetch: fetch).id(tool.id)
                }
            }
        }
    }
}

struct ReplyActions: View {
    let engine: Engine
    let item: ChatMessage
    let answer: String
    let scrollToStart: () -> Void
    let quote: () -> Void
    @State private var showUsage = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                actions
                Divider().frame(height: 12)
                attribution
            }.fixedSize()
            VStack(alignment: .leading, spacing: 7) {
                actions
                attribution
            }
        }.buttonStyle(.plain).font(.callout).foregroundStyle(.secondary)
    }

    private var attribution: some View {
        HStack(spacing: 6) {
            Image(systemName: engine.symbol).foregroundStyle(engine.tint)
            Text(engine.label).fontWeight(.medium).fixedSize()
            if !item.model.isEmpty {
                Text(item.model).lineLimit(1).truncationMode(.middle).help(item.model)
                    .textSelection(.enabled)
            }
        }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            if !answer.isEmpty {
                CopyButton(text: answer, hint: "复制答复")
                Button(action: quote) { Image(systemName: "arrowshape.turn.up.left") }
                    .help("引用答复到输入框").accessibilityLabel("引用答复")
            }
            Button(action: scrollToStart) { Image(systemName: "arrow.up.to.line") }
                .help("回到本条回复开头").accessibilityLabel("回到本条回复开头")
            Text(item.time).monospacedDigit()
            if item.durationMs > 0 && item.tools.isEmpty && item.starts.count <= 1 {
                Text(ReplyTurn.duration(item.durationMs)).monospacedDigit()
            }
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
        }
    }
}
