import SwiftUI

struct Welcome: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style

    var body: some View {
        VStack(spacing: 15) {
            Text("开始新对话").font(.system(size: 24, weight: .semibold)).foregroundStyle(style.strong)
            HStack(spacing: 4) {
                ForEach(store.engines) { engine in
                    let active = chat.row.engine == engine.id
                    Button { store.setEngine(engine.id, on: chat) } label: {
                        HStack(spacing: 7) {
                            Image(systemName: engine.symbol).foregroundStyle(style.engineColor(engine.id))
                            Text(engine.label).lineLimit(1).foregroundStyle(active ? style.strong : style.muted)
                        }
                        .font(.system(size: 13, weight: .medium))
                        .padding(.horizontal, 11).frame(height: 29)
                        .background(active ? style.bubble : .clear, in: RoundedRectangle(cornerRadius: 7))
                        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(active ? style.outline : .clear))
                        .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                }
            }
        }.padding(.horizontal, 16)
    }
}

struct QuickFolders: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style

    var body: some View {
        let folders = store.recentFolders.filter { !$0.hasPrefix("/private/tmp/") && !$0.hasPrefix("/tmp/") }
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(folders.isEmpty ? "工作目录" : "最近项目").font(.system(size: 12, weight: .medium))
                Spacer()
                Button { store.directoryPicker(chat) } label: {
                    Label("打开目录", systemImage: "folder.badge.plus")
                }.buttonStyle(QuietButton()).help("选择其他项目 ⌘O")
            }.padding(.leading, 9).foregroundStyle(style.muted)
            ForEach(Array(folders.prefix(3)), id: \.self) { path in
                Button { store.setDirectory(path, on: chat) } label: {
                    HStack(spacing: 9) {
                        Image(systemName: "folder").foregroundStyle(style.faint)
                        Text(path.lastFolder).fontWeight(.medium).foregroundStyle(style.ink).lineLimit(1)
                        Text(((path as NSString).deletingLastPathComponent as NSString).abbreviatingWithTildeInPath)
                            .foregroundStyle(style.faint).lineLimit(1).truncationMode(.middle).layoutPriority(-1)
                        Spacer()
                        if chat.row.cwd == path { Image(systemName: "checkmark").foregroundStyle(style.accent) }
                    }.frame(maxWidth: .infinity, minHeight: 22, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(QuietButton()).help(path)
            }
        }
        .frame(maxWidth: min(style.column, 666)).padding(.horizontal, 26).padding(.top, 20)
    }
}

struct Composer: View {
    let store: Workspace
    @Bindable var chat: ThreadState
    var stop: (StopTarget) -> Void
    @State private var options = false
    @FocusState private var focused: Bool
    @Environment(\.chatStyle) private var style

    var disabled: Bool {
        !store.ready || !store.connected || chat.sending || chat.awaitingReceipt ||
        (chat.draft.trimmed.isEmpty && chat.pictures.isEmpty) || (chat.row.running && chat.row.target == nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if chat.active {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).tint(style.accent)
                    Text(chat.progressText).font(.system(size: 13)).foregroundStyle(style.ink)
                    Spacer()
                    if let target = chat.stop {
                        Button { stop(target) } label: {
                            Label("停止", systemImage: "stop.fill").foregroundStyle(style.danger)
                        }.buttonStyle(QuietButton())
                    }
                }.padding(.horizontal, 4)
            }
            VStack(alignment: .leading, spacing: 10) {
                if !chat.pictures.isEmpty { attachments }
                TextField("", text: $chat.draft,
                          prompt: Text(chat.row.running ? "补充消息…" : "输入任务、问题或代码…").foregroundColor(style.faint),
                          axis: .vertical)
                    .textFieldStyle(.plain).lineLimit(2...8).font(style.prose).focused($focused)
                    .accessibilityLabel("消息输入框")
                    .onSubmit { chat.draft += "\n" }
                    .disabled(chat.sending && chat.job.isEmpty)
                    .frame(minHeight: chat.isNew ? 62 : 40, alignment: .topLeading)
                    .padding(.horizontal, 5)
                controls
            }
            .padding(.horizontal, 10).padding(.top, 13).padding(.bottom, 9)
            .background(style.lifted, in: RoundedRectangle(cornerRadius: 13))
            .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(focused ? style.accent.opacity(0.62) : style.outline))
            .shadow(color: .black.opacity(style.dark ? 0.05 : 0.045), radius: 4, y: 2)
        }
        .onAppear { focused = true }
        .onChange(of: store.focusInput) { focused = true }
    }

    private var controls: some View {
        HStack(spacing: 3) {
            Button { store.attach(chat) } label: { Image(systemName: "plus").font(.system(size: 15, weight: .medium)) }
                .help("添加图片").accessibilityLabel("添加图片").disabled(chat.sending)
            if chat.isNew {
                Button { store.directoryPicker(chat) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "folder")
                        Text(chat.row.cwd.lastFolder.or("选择目录")).lineLimit(1).truncationMode(.middle)
                    }
                }.help(chat.row.cwd)
                Button { chat.worktree.toggle() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.triangle.branch")
                        if chat.worktree { Text("独立工作区").lineLimit(1) }
                    }.foregroundStyle(chat.worktree ? style.accent : style.muted)
                }.help(chat.worktree ? "使用独立 Git 工作区" : "使用原目录，点按改为独立 Git 工作区")
                    .accessibilityLabel("独立 Git 工作区")
                    .accessibilityAddTraits(chat.worktree ? .isSelected : [])
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                    Text(chat.row.folder).lineLimit(1).truncationMode(.middle)
                }.font(.system(size: 12)).foregroundStyle(style.faint).help(chat.row.cwd)
                if !chat.row.branch.isEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.branch")
                        Text(chat.row.branch).lineLimit(1).truncationMode(.middle)
                    }.font(.system(size: 11.5)).foregroundStyle(style.faint)
                        .padding(.leading, 6).help(chat.row.branch).layoutPriority(-1)
                }
            }
            Spacer(minLength: 6)
            Button { options.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "slider.horizontal.3")
                    Text(chat.model.or(store.accountLabel(chat))).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.system(size: 9))
                }
            }.popover(isPresented: $options) { ModelOptions(store: store, chat: chat).buttonStyle(.automatic) }
                .help("账号、模型与推理强度").disabled(chat.active)
            Button { store.send(chat) } label: {
                Image(systemName: chat.row.running && chat.row.engine == "codex" ? "text.badge.plus" : "arrow.up")
                    .font(.system(size: 15, weight: .semibold)).frame(width: 29,height: 29)
                    .foregroundStyle(disabled ? style.faint : style.accentInk)
                    .background(disabled ? style.chip : style.accent, in: Circle())
            }.buttonStyle(.plain).keyboardShortcut(.return, modifiers: .command)
                .disabled(disabled).help("发送 ⌘↩").accessibilityLabel("发送")
        }.buttonStyle(QuietButton())
    }

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack {
                ForEach(chat.pictures) { image in
                    if let ns = NSImage(data: image.data) {
                        Image(nsImage: ns).resizable().aspectRatio(contentMode: .fill)
                            .frame(width: 58, height: 48).clipShape(RoundedRectangle(cornerRadius: 7))
                            .overlay(alignment: .topTrailing) {
                                Button { chat.pictures.removeAll { $0.id == image.id } } label: {
                                    Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.6))
                                }.buttonStyle(.plain).help("移除图片")
                            }
                    }
                }
            }
        }.scrollIndicators(.hidden)
    }
}

struct ModelOptions: View {
    let store: Workspace
    @Bindable var chat: ThreadState
    @State private var catalog = Record()
    @State private var loading = false
    @State private var error = ""
    @State private var refresh = 0
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("模型设置").font(.headline)
                Spacer()
                if loading { ProgressView().controlSize(.small) }
                Button { refresh += 1 } label: { Image(systemName: "arrow.clockwise") }.buttonStyle(.plain)
            }
            Picker("账号", selection: Binding(get: { store.pin(chat) }, set: { chat.account = $0; chat.model = "" })) {
                Text("跟随面板").tag("")
                ForEach(store.accounts(chat), id:\.fieldsID) { item in
                    Text(item.string("name")).tag(item.string("id"))
                }
            }
            let preferred = catalog.string("preferredModel").or(catalog.string("sharedDefault")).or(catalog.string("defaultModel"))
            Picker("模型", selection: $chat.model) {
                Text(preferred.isEmpty ? "自动选择" : "默认 · \(preferred)").tag("")
                let models = catalog.list("models")
                if !chat.model.isEmpty && !models.contains(where: { $0.string("id") == chat.model }) {
                    Text(chat.model).tag(chat.model)
                }
                ForEach(models, id:\.fieldsID) { model in Text(model.string("id")).tag(model.string("id")) }
            }
            if ["claude","codex"].contains(chat.row.engine) {
                Picker("推理强度", selection: $chat.effort) {
                    Text("跟随默认").tag("")
                    ForEach(["low","medium","high","xhigh"], id:\.self) { Text($0) }
                }
            }
            if !catalog.string("forcedModel").isEmpty {
                Text("账号映射到 \(catalog.string("forcedModel"))，实际模型以服务返回为准。")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.orange) }
            HStack {
                Text("选择在下一次发送时生效").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("完成") { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }.padding(18).frame(width: 370)
        .task(id: "\(store.pin(chat))-\(refresh)") {
            loading = true
            catalog = Record(); error = ""
            do {
                var query = ["engine":chat.row.engine, "accountId":store.pin(chat), "sessionId":chat.row.id]
                if refresh > 0 { query["refresh"] = "1" }
                let response = try await store.panel.json("proxy/models", query)
                guard !Task.isCancelled else { return }
                catalog = response
            } catch {
                if !Task.isCancelled { self.error = "无法获取模型列表 · \(error.localizedDescription)" }
            }
            if !Task.isCancelled { loading = false }
        }
    }
}

extension Record {
    var fieldsID: String { string("id") }
}

struct PermissionBar: View {
    let store: Workspace
    let chat: ThreadState
    let permission: Record
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("请求执行 " + permission.string("tool"), systemImage: "lock.shield")
                Spacer()
                Button("拒绝") { Task { await store.answer(permission, allow: false, in: chat) } }
                Button("允许一次") { Task { await store.answer(permission, allow: true, in: chat) } }
            }
            ScrollView { Text(Invocation.describe(permission.fields["input"])).font(.system(.callout,design: .monospaced)).textSelection(.enabled) }
                .frame(maxHeight: 95)
        }.padding().background(.orange.opacity(0.09))
    }
}
