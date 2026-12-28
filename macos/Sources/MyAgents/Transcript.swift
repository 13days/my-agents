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
                            MessageView(store: store, chat: chat, item: item,
                                        live: item.id == chat.history.last?.id && chat.sending)
                            .id(item.id)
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
                .onChange(of: chat.history.last?.text.count) {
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
    @State private var expanded = false
    @State private var fetching = false
    @State private var preview: Picture?

    var body: some View {
        let engine = store.engine(chat.row.engine)
        VStack(alignment: item.user ? .trailing : .leading, spacing: 10) {
            HStack(spacing: 7) {
                if !item.user {
                    Image(systemName: engine.symbol).foregroundStyle(engine.tint)
                    Text(engine.label).fontWeight(.semibold)
                    if !item.model.isEmpty { Text(item.model).lineLimit(1).foregroundStyle(.secondary) }
                } else {
                    Text("你").fontWeight(.medium)
                }
                Text(item.time).foregroundStyle(.secondary)
                if !item.text.isEmpty { CopyButton(text: item.text) }
            }.font(.callout)
            if !item.tools.isEmpty {
                DisclosureGroup(isExpanded: $expanded) {
                    VStack(alignment:.leading,spacing: 9) {
                        ForEach(item.tools) { tool in
                            ToolDetail(tool: tool, fetching: fetching, fetch: fetch)
                        }
                    }.padding(.vertical, 8)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "wrench.and.screwdriver")
                        Text("\(item.tools.count) 次工具调用")
                        Text(item.tools.last?.name ?? "").lineLimit(1)
                        let failed = item.tools.filter { $0.state == "error" }.count
                        if failed > 0 { Text("\(failed) 次失败").foregroundStyle(.red) }
                    }.font(.callout).foregroundStyle(.secondary)
                }
                .padding(11).background(.primary.opacity(0.035),in:RoundedRectangle(cornerRadius: 10))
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
            } else if live {
                Text(item.text).font(.system(size: 14)).lineSpacing(5).textSelection(.enabled)
            } else if !item.text.isEmpty {
                MarkdownText(text: item.text)
            }
            if !item.usage.isEmpty { Text(item.usage).font(.caption).foregroundStyle(.tertiary) }
            if item.interrupted { Label("已中断",systemImage:"stop.circle").font(.callout).foregroundStyle(.secondary) }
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

    var body: some View {
        DisclosureGroup {
            VStack(alignment: .leading) {
                if !tool.input.isEmpty { CodeBlock(text: tool.input, title:"输入") }
                if tool.deferred { Button(fetching ? "读取中…" : "加载工具输出", action:fetch).disabled(fetching) }
                else if !tool.output.isEmpty { CodeBlock(text: tool.output, title:"输出") }
            }
        } label: {
            HStack {
                Image(systemName: tool.state == "error" ? "xmark.circle" : tool.state == "done" ? "checkmark.circle" : "clock")
                    .foregroundStyle(tool.state == "error" ? Color.red : Color.secondary)
                Text(tool.name).monospaced()
            }.font(.callout)
        }
    }
}

struct CopyButton: View {
    let text: String
    @State private var copied = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text,forType:.string)
            copied = true
            Task { try? await Task.sleep(for:.seconds(1.2)); copied = false }
        } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc").foregroundStyle(.secondary) }
        .buttonStyle(.plain).help("复制")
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

struct MarkdownText: View {
    let text: String
    var body: some View {
        let blocks = text.components(separatedBy: "```")
        VStack(alignment: .leading, spacing: 10) {
            ForEach(blocks.indices, id:\.self) { index in
                let block = blocks[index]
                if index % 2 == 1 {
                    let parts = block.split(separator:"\n",maxSplits:1,omittingEmptySubsequences:false)
                    CodeBlock(text: parts.count == 2 ? String(parts[1]).trimmed : block,
                              title: parts.count == 2 ? String(parts[0]).or("代码") : "代码")
                } else if !block.trimmed.isEmpty {
                    let content = block.trimmed
                        .replacingOccurrences(of: #"(?m)^#{1,5} (.+)$"#,with:"**$1**",options:.regularExpression)
                        .replacingOccurrences(of: #"(?m)^- "#,with:"• ",options:.regularExpression)
                    let formatted = try? AttributedString(markdown: content, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
                    Text(formatted ?? AttributedString(content)).font(.system(size:14))
                        .lineSpacing(5).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                }
            }
        }.environment(\.openURL, OpenURLAction { url in
            ["https", "http"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
        })
    }
}
