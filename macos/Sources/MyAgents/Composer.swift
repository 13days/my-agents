import SwiftUI

struct Welcome: View {
    let store: Workspace
    let chat: ThreadState
    var body: some View {
        VStack(spacing: 12) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 74,height: 74)
                .shadow(color: Color.iris.opacity(0.2), radius: 16, y: 7)
            Text("开始新的对话").font(.system(size: 27,weight: .semibold))
            HStack(spacing: 5) {
                ForEach(store.engines) { engine in
                    Button {
                        store.setEngine(engine.id, on: chat)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: engine.symbol).foregroundStyle(engine.tint)
                            Text(engine.label)
                        }
                        .font(.system(size: 13,weight: .medium)).padding(.horizontal, 13).padding(.vertical, 8)
                        .background(chat.row.engine == engine.id ? Color.iris.opacity(0.11) : .clear, in: Capsule())
                        .overlay(Capsule().strokeBorder(chat.row.engine == engine.id ? .iris.opacity(0.32) : Color.secondary.opacity(0.22)))
                    }.buttonStyle(.plain)
                }
            }.padding(.top,5)
        }
    }
}

struct QuickFolders: View {
    let store: Workspace
    let chat: ThreadState
    var body: some View {
        let folders = store.recentFolders.filter { !$0.hasPrefix("/private/tmp/") && !$0.hasPrefix("/tmp/") }
        HStack(spacing: 15) {
            Text(folders.isEmpty ? "选择项目" : "最近项目").foregroundStyle(.secondary)
            ForEach(Array(folders.prefix(3)), id: \.self) { folder in
                Button { store.setDirectory(folder, on: chat) } label: {
                    Label(folder.lastFolder, systemImage: "folder").lineLimit(1).truncationMode(.middle)
                }.buttonStyle(.plain).help(folder).foregroundStyle(chat.row.cwd == folder ? Color.iris : .secondary)
            }
            Button { store.directoryPicker(chat) } label: { Image(systemName: "folder.badge.plus") }
                .buttonStyle(.plain).help("选择其他项目 ⌘O")
        }.font(.callout).padding(.top, 20).padding(.horizontal, 35)
    }
}

struct Composer: View {
    let store: Workspace
    @Bindable var chat: ThreadState
    var stop: (StopTarget) -> Void
    @State private var options = false
    @FocusState private var focused: Bool
    @Environment(\.colorScheme) var scheme
    var disabled: Bool {
        !store.ready || !store.connected || chat.sending || chat.awaitingReceipt ||
        (chat.draft.trimmed.isEmpty && chat.pictures.isEmpty) || (chat.row.running && chat.row.target == nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if chat.active {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    if !chat.progressText.isEmpty { Text(chat.progressText).font(.callout).foregroundStyle(.secondary) }
                    Spacer()
                    if let target = chat.stop {
                        Button("停止", systemImage: "stop.fill", role: .destructive) { stop(target) }.controlSize(.small)
                    }
                }.padding(.horizontal, 5)
            }
            VStack(alignment: .leading, spacing: 12) {
                if !chat.pictures.isEmpty {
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
                                            }.buttonStyle(.plain)
                                        }
                                }
                            }
                        }
                    }.scrollIndicators(.hidden)
                }
                TextField(chat.row.running ? "补充消息…" : "输入任务、问题或代码…", text: $chat.draft, axis: .vertical)
                    .textFieldStyle(.plain).lineLimit(2...8).font(.system(size: 15)).focused($focused)
                    .onSubmit { chat.draft += "\n" }
                    .disabled(chat.sending && chat.job.isEmpty)
                    .frame(minHeight: chat.isNew ? 74 : 46, alignment: .topLeading)
                HStack(spacing: 12) {
                    Button { store.attach(chat) } label: { Image(systemName: "paperclip").font(.body) }
                        .help("添加图片").disabled(chat.sending)
                    if chat.isNew {
                        Button { store.directoryPicker(chat) } label: {
                            Label(chat.row.cwd.lastFolder.or("选择目录"), systemImage: "folder")
                                .lineLimit(1).truncationMode(.middle)
                        }.help(chat.row.cwd)
                        Button { chat.worktree.toggle() } label: {
                            Image(systemName: "arrow.triangle.branch")
                                .foregroundStyle(chat.worktree ? Color.iris : Color.secondary)
                            if chat.worktree { Text("独立工作区") }
                        }.help(chat.worktree ? "使用独立 Git 工作区" : "使用原目录，点按改为独立 Git 工作区")
                    }
                    Button { options.toggle() } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "slider.horizontal.3")
                            Text(chat.model.or(store.accountLabel(chat))).lineLimit(1).truncationMode(.middle)
                            Image(systemName: "chevron.down").font(.caption2)
                        }
                    }.popover(isPresented: $options) { ModelOptions(store: store, chat: chat) }
                        .help("账号、模型与推理强度").disabled(chat.active)
                    Spacer(minLength: 2)
                    if !chat.active { Text("⌘↩").monospaced().foregroundStyle(.tertiary) }
                    Button { store.send(chat) } label: {
                        Image(systemName: chat.row.running && chat.row.engine == "codex" ? "text.badge.plus" : "arrow.up")
                            .font(.system(size: 16, weight: .semibold)).frame(width: 32,height: 32)
                            .foregroundStyle(.white).background(disabled ? Color.secondary.opacity(0.42) : .iris, in: Circle())
                    }.keyboardShortcut(.return, modifiers: .command).disabled(disabled).help("发送 ⌘↩")
                }.font(.callout).buttonStyle(.plain).foregroundStyle(.secondary)
            }
            .padding(.leading, 17).padding(.trailing, 12).padding(.top, 16).padding(.bottom, 11)
            .background(Color(nsColor: scheme == .dark ? .controlBackgroundColor : .textBackgroundColor), in: RoundedRectangle(cornerRadius: 19))
            .overlay(RoundedRectangle(cornerRadius: 19).stroke(focused ? Color.iris.opacity(0.6) : Color.secondary.opacity(0.27),lineWidth:1))
            .shadow(color: .black.opacity(scheme == .dark ? 0.16 : 0.06),radius: 12, y: 4)
        }
        .onAppear { focused = true }
        .onChange(of: store.focusInput) { focused = true }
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
