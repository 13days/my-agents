import SwiftUI

struct Transcript: View {
    let store: Workspace
    let chat: ThreadState
    @State private var follow = true
    @State private var older = false

    var body: some View {
        ScrollViewReader { scroll in
            GeometryReader { area in
                ScrollView {
                    LazyVStack(spacing: 24) {
                        if chat.before > 0 {
                            Button(chat.loading ? "加载中…" : "加载更早的消息") {
                                let anchor = chat.history.first?.id
                                older = true
                                Task {
                                    await store.load(chat, earlier: true)
                                    await Task.yield()
                                    if let anchor { scroll.scrollTo(anchor,anchor:.top) }
                                    older = false
                                }
                            }.buttonStyle(.plain).font(.callout).foregroundStyle(.secondary).disabled(chat.loading)
                        }
                        ForEach(chat.history) { item in
                            let current = chat.active && item.id == chat.history.last?.id && !item.user
                            MessageView(store: store, chat: chat, item: item, live: current) {
                                scroll.scrollTo(item.id, anchor: .top)
                            }.id(item.id)
                        }
                        Color.clear.frame(height: 1).id("last")
                            .background(GeometryReader { geo in
                                Color.clear.onChange(of: geo.frame(in: .named("thread")).minY, initial: true) { _, y in
                                    follow = y < area.size.height + 100
                                }
                            })
                    }.frame(maxWidth: 860).padding(.horizontal,28).padding(.top,24)
                        .frame(maxWidth:.infinity)
                }
                .defaultScrollAnchor(.bottom)
                .coordinateSpace(name:"thread")
                .onChange(of: area.size.height) {
                    if follow && !older { scroll.scrollTo("last",anchor:.bottom) }
                }
                .overlay {
                    if chat.history.isEmpty {
                        if chat.loading { ProgressView().controlSize(.small) }
                        else { ContentUnavailableView("暂无消息",systemImage:"text.bubble") }
                    }
                }
                .overlay(alignment:.bottomTrailing) {
                    if !follow {
                        Button { scroll.scrollTo("last",anchor:.bottom) } label: {
                            Image(systemName:"arrow.down").frame(width:28,height:28).background(.regularMaterial,in:Circle())
                        }.buttonStyle(.plain).padding().help("回到最新消息")
                    }
                }
                .onAppear { scroll.scrollTo("last",anchor:.bottom) }
                .onChange(of: chat.history.last?.id) { old, _ in
                    if !older && (old == nil || chat.sending || follow) { scroll.scrollTo("last",anchor:.bottom) }
                }
                .onChange(of: chat.history.last?.text.utf8.count) {
                    if follow && !older { scroll.scrollTo("last",anchor:.bottom) }
                }
                .onChange(of: chat.history.last?.tools.count) {
                    if follow && !older { scroll.scrollTo("last",anchor:.bottom) }
                }
                .onChange(of: chat.history.last?.tools.last?.script) {
                    if follow && !older { scroll.scrollTo("last",anchor:.bottom) }
                }
                .onChange(of: chat.active) {
                    if follow && !older { scroll.scrollTo("last",anchor:.bottom) }
                }
            }
        }
    }
}

struct MessageView: View {
    let store: Workspace
    let chat: ThreadState
    let item: ChatMessage
    let live: Bool
    let scrollToStart: () -> Void
    @State private var fetching = false
    @State private var preview: Picture?

    var body: some View {
        let engine = store.engine(chat.row.engine)
        let turn = item.user ? ReplyTurn(answer: item.text) : item.presentation(engine: engine.id, live: live)
        VStack(alignment: item.user ? .trailing : .leading, spacing: 11) {
            if item.user {
                HStack(spacing: 8) {
                    Text("你").fontWeight(.medium)
                    Text(item.time).foregroundStyle(.secondary)
                    if !item.text.isEmpty { CopyButton(text: item.text) }
                }.font(.callout)
            } else {
                TurnProcess(item: item, turn: turn, live: live, fetching: fetching, fetch: fetch)
            }
            if item.hasDeferredImage {
                Button(fetching ? "正在读取…" : "显示图片", systemImage: "photo", action: fetch).disabled(fetching)
            }
            if !item.images.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(item.images) { image in
                            if let picture = NSImage(data: image.data) {
                                Button { preview = image } label: {
                                    Image(nsImage: picture).resizable().scaledToFit().frame(maxWidth: 210, maxHeight: 154)
                                        .clipShape(RoundedRectangle(cornerRadius: 10))
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
            if item.user {
                if !item.text.isEmpty {
                    Text(item.text).textSelection(.enabled).font(.system(size: 14)).lineSpacing(5)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Color.iris.opacity(0.105), in: RoundedRectangle(cornerRadius: 16))
                        .padding(.leading,48)
                }
            } else {
                if !turn.answer.isEmpty {
                    MarkdownText(text: turn.answer).equatable()
                }
                if item.interrupted { Label("已中断", systemImage: "stop.circle").font(.callout).foregroundStyle(.secondary) }
                if !live {
                    ReplyActions(engine: engine, item: item, answer: turn.answer, scrollToStart: scrollToStart) {
                        let quote = turn.answer.components(separatedBy: "\n").map { "> " + $0 }.joined(separator: "\n")
                        chat.draft = quote + "\n\n" + chat.draft
                        store.focusInput += 1
                    }
                }
            }
        }
        .frame(maxWidth:.infinity,alignment:item.user ? .trailing : .leading)
        .sheet(item:$preview) { image in
            VStack {
                if let picture = NSImage(data: image.data) {
                    Image(nsImage: picture).resizable().scaledToFit().frame(maxWidth:820,maxHeight:580)
                }
                Button("关闭") { preview = nil }.keyboardShortcut(.cancelAction)
            }.padding()
        }
    }

    func fetch() {
        fetching = true
        Task { await store.expand(item, in: chat); fetching = false }
    }
}

struct ToolDetail: View {
    let tool: Invocation
    let fetching: Bool
    let fetch: () -> Void

    @State private var details = false

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: tool.state == "error" ? "xmark.circle.fill" : tool.state == "done" ? "checkmark.circle.fill" : "clock")
                    .foregroundStyle(tool.state == "error" ? Color.red : tool.state == "done" ? .green : .secondary)
                Text(verbatim: tool.name).font(.system(size: 13, weight: .semibold, design: .monospaced))
                if !tool.label.isEmpty {
                    Text(verbatim: tool.label).fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                Spacer(minLength: 0)
                if !tool.script.isEmpty { CopyButton(text: tool.script, hint: "复制原始脚本") }
                if !tool.input.isEmpty || !tool.output.isEmpty || tool.deferred {
                    Button { details.toggle() } label: {
                        Image(systemName: details ? "chevron.up" : "chevron.down")
                            .frame(width: 18, height: 16).contentShape(Rectangle())
                    }.buttonStyle(.plain).help("输入和返回结果").accessibilityLabel("输入和返回结果")
                }
            }.font(.callout).foregroundStyle(.secondary)
            if !tool.script.isEmpty {
                Text(verbatim: tool.script)
                    .font(.system(size: 12, design: .monospaced)).lineSpacing(3)
                    .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10).background(.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 8))
            }
            if details {
                if !tool.input.isEmpty { CodeBlock(text: tool.input, title: "输入") }
                if tool.deferred {
                    Button(fetching ? "读取中…" : "加载工具输出", action: fetch).disabled(fetching)
                } else if !tool.output.isEmpty { CodeBlock(text: tool.output, title: "输出") }
            }
        }
    }
}

struct CopyButton: View {
    let text: String
    var hint = "复制"
    @State private var copied = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text,forType:.string)
            copied = true
            Task { try? await Task.sleep(for:.seconds(1.2)); copied = false }
        } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc").foregroundStyle(.secondary) }
        .buttonStyle(.plain).help(hint).accessibilityLabel(hint)
    }
}

struct CodeBlock: View {
    let text: String
    let title: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).foregroundStyle(.secondary)
                Spacer()
                CopyButton(text:text)
            }.font(.caption)
            ScrollView(.horizontal) {
                Text(text).font(.system(size:12, design:.monospaced)).lineSpacing(3)
                    .textSelection(.enabled).fixedSize(horizontal:true, vertical:true)
            }
        }.padding(12).background(.primary.opacity(0.05),in:RoundedRectangle(cornerRadius:10))
    }
}

struct MarkdownText: View, Equatable {
    let text: String
    var body: some View {
        let blocks = MarkdownBlock.parse(text)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(blocks.indices, id: \.self) { index in
                MarkdownBlockView(block: blocks[index]).equatable()
            }
        }.environment(\.openURL, OpenURLAction { url in
            ["https", "http"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
        })
    }
}

private func inlineText(_ text: String) -> Text {
    guard var formatted = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    else { return Text(verbatim: text) }
    for run in formatted.runs where run.inlinePresentationIntent?.contains(.code) == true {
        formatted[run.range].font = .system(size: 13, design: .monospaced)
        formatted[run.range].backgroundColor = Color.secondary.opacity(0.12)
    }
    return Text(formatted)
}

private struct MarkdownBlockView: View, Equatable {
    let block: MarkdownBlock

    var body: some View {
        switch block {
        case .text(let text):
            let content = text
                .replacingOccurrences(of: #"(?m)^- "#,with:"• ",options:.regularExpression)
            inlineText(content).font(.system(size: 14))
                .lineSpacing(5).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            inlineText(text).font(.system(size: level == 1 ? 18 : level == 2 ? 16 : 15, weight: .semibold))
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        case .quote(let text):
            inlineText(text).font(.system(size: 14)).lineSpacing(4).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Capsule().fill(.secondary.opacity(0.45)).frame(width: 3) }
        case .rule:
            Divider()
        case .code(let language, let text):
            CodeBlock(text: text, title: language.or("代码"))
        case .table(let table):
            MarkdownTableView(table: table)
        }
    }
}

private struct MarkdownTableView: View {
    let table: MarkdownTable
    @State private var available: CGFloat = 0

    var body: some View {
        let widths = table.widths(available: available)
        let border = RoundedRectangle(cornerRadius: 10, style: .continuous)
        ScrollView(.horizontal) {
            VStack(spacing: 0) {
                row(table.header, widths, header: true)
                    .background(Color.primary.opacity(0.075))
                ForEach(table.rows.indices, id: \.self) { index in
                    Divider()
                    row(table.rows[index], widths, header: false)
                        .background(Color.primary.opacity(index.isMultiple(of: 2) ? 0 : 0.025))
                }
            }
            .frame(width: widths.reduce(0, +))
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GeometryReader { proxy in
            Color.clear.onChange(of: proxy.size.width, initial: true) { _, width in available = width }
        })
        .clipShape(border)
        .overlay(border.strokeBorder(Color.primary.opacity(0.16)).allowsHitTesting(false))
        .textSelection(.enabled)
    }

    private func row(_ cells: [String], _ widths: [CGFloat], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(widths.indices, id: \.self) { i in
                let alignment = table.alignments[i]
                let text = cells.indices.contains(i) ? cells[i] : ""
                inlineText(text.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\n", options: .regularExpression))
                    .font(.system(size: 13, weight: header ? .semibold : .regular))
                    .lineSpacing(3)
                    .multilineTextAlignment(alignment == .right ? .trailing : alignment == .center ? .center : .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(width: widths[i], alignment: alignment == .right ? .trailing : alignment == .center ? .center : .leading)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .overlay(alignment: .leading) {
                        if i > 0 { Rectangle().fill(.primary.opacity(0.11)).frame(width: 1) }
                    }
                    .accessibilityLabel(header ? text : table.header[i])
                    .accessibilityValue(header ? "" : text)
                    .accessibilityAddTraits(header ? .isHeader : [])
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
