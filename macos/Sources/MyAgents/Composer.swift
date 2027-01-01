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
                }.buttonStyle(QuietButton()).help(store.shortcuts.hint("选择其他项目",.chooseProject))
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
        .padding(.top, 20)
    }
}

struct Composer: View {
    let store: Workspace
    @Bindable var chat: ThreadState
    var stop: (StopTarget) -> Void
    @State private var focused = false
    @Environment(\.chatStyle) private var style

    @State private var permissionInfo = false
    @State private var preview: Picture?
    @State private var receivingFiles = false
    @State private var dismissed = ""
    @State private var cursor = 0
    private var beside: Bool { chat.sideDraft != nil }
    private var disabled: Bool { !store.canSubmit(chat) }
    private var field: Binding<String> {
        Binding(get:{ chat.sideDraft?.text ?? chat.draft }, set:{ value in
            if beside { chat.sideDraft?.text = value } else { chat.draft = value }
        })
    }
    private var placeholder: String {
        if beside { return "输入旁支问题…" }
        if chat.canSteer {
            let hints = [(ChatCommand.send,"排队"),(.steer,"打断并发送")].compactMap { action, label in
                store.shortcuts[action].first.map { $0.label + " " + label }
            }
            return "补充消息…  " + hints.joined(separator:"，")
        }
        if store.isBackgroundOnly(chat.row) && store.canAskDuringBackground(chat) { return "输入新问题，后台任务会继续运行…" }
        return chat.active ? "补充消息…" : "随心输入，@ 引用文件，/ 使用命令"
    }

    var body: some View {
        VStack(alignment:.leading,spacing:4) {
            if !chat.isNew { BackgroundWorkBar(store:store,chat:chat) }
            if !chat.followups.isEmpty {
                ScrollView(.vertical) {
                    VStack(spacing:4) {
                        ForEach(chat.followups) { item in
                            HStack {
                                Text(item.label).foregroundStyle(item.unknown ? style.danger : style.accent)
                                Text(verbatim:item.prompt.or("图片消息")).lineLimit(1).foregroundStyle(style.muted)
                                Spacer()
                                if item.unknown {
                                    Button("刷新状态") { Task { await store.verifyFollowup(chat,id:item.id,job:chat.job) } }
                                } else if item.mode == "queue", item.accepted, chat.canSteer,
                                          let target = chat.stop, item.activeID == target.message, !chat.finished,
                                          !chat.followups.contains(where:\.promoted) {
                                    Button("立即执行") { Task { await store.prioritize(item.id,in:chat,target:target) } }
                                        .buttonStyle(.link).help("中断当前回复，优先执行这条消息")
                                }
                            }.frame(height:22)
                        }
                    }
                }.frame(height:CGFloat(min(3,chat.followups.count) * 26)).padding(.horizontal,8).font(.callout)
            }
            if chat.pendingFork != nil || (chat.active && chat.history.last?.user != false) {
                ProcessingLine(text: chat.pendingFork != nil ? "正在创建分支…" : chat.progressText)
                    .padding(.horizontal,5).padding(.bottom,4)
            }
            VStack(alignment:.leading,spacing:2) {
                if let draft = chat.sideDraft {
                    HStack(spacing:6) {
                        ForkGlyph()
                        Text("旁支提问").fontWeight(.medium)
                        Text(verbatim:draft.preview).lineLimit(1).foregroundStyle(style.faint)
                        Spacer(minLength:0)
                        Button { chat.sideDraft = nil } label: { Image(systemName:"xmark") }
                            .buttonStyle(QuietButton(compact:true)).help("取消旁支提问")
                    }.font(.system(size:12)).padding(.horizontal,8).disabled(chat.pendingFork != nil)
                } else {
                    if let reply = chat.reply {
                        HStack(spacing:6) {
                            Button { chat.jumpToReply = reply.itemID } label: {
                                HStack(spacing:6) {
                                    Image(systemName:"arrowshape.turn.up.left")
                                    Text("回复 " + reply.label).fixedSize()
                                    Text(verbatim:reply.summary).lineLimit(1).foregroundStyle(style.faint)
                                }
                            }.buttonStyle(.plain).help(reply.excerpt)
                            Spacer(minLength:0)
                            Button { chat.reply = nil } label: { Image(systemName:"xmark") }
                                .buttonStyle(QuietButton(compact:true)).help("取消引用")
                        }.font(.system(size:12)).padding(.horizontal,8)
                    }
                }
                if !chat.draftPictures.isEmpty { attachments }
                if chat.importingPictures { ProgressView("正在处理图片…").controlSize(.small).padding(.horizontal,8) }
                editor
                controls
            }
            .padding(6)
            .background(style.composer, in: RoundedRectangle(cornerRadius:12))
            .overlay(RoundedRectangle(cornerRadius:12).strokeBorder(receivingFiles ? style.accent : focused ? style.accent.opacity(0.42) : style.outline))
            .dropDestination(for:URL.self) { urls,_ in store.dropFiles(urls,into:chat) }
                isTargeted: { receivingFiles = $0 }
            .overlay(alignment:.topLeading) {
                if !choices.isEmpty { suggestions.alignmentGuide(.top) { $0[.bottom]+5 } }
            }
            if !chat.isNew { workspaceInfo }
        }
        .onAppear { focused = store.activeChat === chat }
        .sheet(item:$preview) { PicturePreview(image:$0) }
        .onChange(of:chat.focusInput) { focused = true }
        .onChange(of:focused) { if focused { store.viewConversation(chat) } }
    }

    private var editor: some View {
        ComposerEditor(text:field, focused:$focused, style:style, editable:chat.pendingFork == nil,
                       pasteImages:{ store.importPictures($0,into:chat) }, handleKey:handleKey,
                       dropFiles:{ store.dropFiles($0,into:chat) })
            .accessibilityLabel(beside ? "旁支问题" : "消息输入框")
            .frame(minHeight:chat.isNew ? 62 : 48,alignment:.topLeading)
            .overlay(alignment:.topLeading) {
                if field.wrappedValue.isEmpty {
                    Text(placeholder).font(style.font(style.size)).foregroundStyle(style.faint)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .padding(.horizontal,8).padding(.top,4)
            .onChange(of:field.wrappedValue) { cursor = 0; dismissed = "" }
    }

    private func handleKey(_ event:NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command,.control,.option,.shift])
        let key = event.keyCode
        let isReturn = key == 36 || key == 76
        if key == 53 {
            let entries = choices
            if !entries.isEmpty { dismissed = field.wrappedValue }
            else if beside { chat.sideDraft = nil }
            else if chat.reply != nil { chat.reply = nil }
            else { return false }
            return true
        }
        if modifiers.isEmpty && (isReturn || key == 48 || key == 125 || key == 126) {
            let entries = choices
            if !entries.isEmpty {
                if isReturn || key == 48 { pick(entries[min(entries.count-1,cursor)].0) }
                else { cursor = (cursor + (key == 125 ? 1 : entries.count-1)) % entries.count }
                return true
            }
        }
        guard isReturn || KeyChord.isShortcutEvent(event),
              let chord = KeyChord(event:event) else { return false }
        let steer = store.shortcuts[.steer].contains(chord)
        guard steer ? chat.active && !beside : store.shortcuts[.send].contains(chord) else { return false }
        if !event.isARepeat { store.submit(chat,steer:steer && chat.canSteer) }
        return true
    }

    private var choices: [(String,String)] {
        let draft = field.wrappedValue
        guard focused, !beside, draft != dismissed else { return [] }
        if draft.hasPrefix("/"), !draft.contains(where:\.isWhitespace), chat.supportsFork {
            return [("/fork","从最近的答复分叉"),("/btw","在旁边提问"),("/side","打开旁支")].filter { $0.0.hasPrefix(draft) && $0.0 != draft }
        }
        guard let word = draft.split(whereSeparator:\.isWhitespace).last, word.first == "@",
              draft.last?.isWhitespace == false else { return [] }
        let match = String(word.dropFirst())
        var results: [(String,String)] = []
        for item in chat.history.reversed() {
            for tool in item.tools {
                let path = tool.path
                guard !path.isEmpty, match.isEmpty || path.localizedCaseInsensitiveContains(match),
                      !results.contains(where: { $0.0 == path }) else { continue }
                results.append((path,path.lastFolder))
                if results.count == 6 { return results }
            }
        }
        if results.isEmpty { return [("","选择本机文件…")] }
        return results
    }

    private var suggestions: some View {
        let entries = choices
        return VStack(alignment:.leading,spacing:2) {
            ForEach(entries.indices,id:\.self) { i in
                Button { pick(entries[i].0) } label: {
                    HStack(spacing:9) {
                        Text(verbatim:entries[i].0).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength:4)
                        Text(entries[i].1).foregroundStyle(style.muted).lineLimit(1)
                    }.font(.system(size:12)).padding(.horizontal,9).frame(height:28)
                        .background(cursor == i ? style.selected : .clear,in:RoundedRectangle(cornerRadius:6))
                        .contentShape(Rectangle())
                }.buttonStyle(.plain).onHover { if $0 { cursor = i } }
            }
        }.padding(5).background(style.lifted,in:RoundedRectangle(cornerRadius:10))
            .overlay(RoundedRectangle(cornerRadius:10).strokeBorder(style.outline)).shadow(radius:6)
    }

    private func pick(_ choice: String) {
        if chat.draft.hasPrefix("/") {
            chat.draft = choice + " "
        } else if let at = chat.draft.lastIndex(of:"@") {
            guard let path = choice.isEmpty ? chooseFile() : choice else { return }
            chat.draft = String(chat.draft[...at]) + (path.contains(" ") ? "\"\(path)\"" : path) + " "
        }
        focused = true
    }

    private func chooseFile() -> String? {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = true
        picker.prompt = "引用路径"
        if !chat.row.cwd.isEmpty { picker.directoryURL = URL(fileURLWithPath:chat.row.cwd) }
        return picker.runModal() == .OK ? picker.url?.path : nil
    }

    private var controls: some View {
        HStack(spacing:4) {
            if beside {
                Text("在新分支中发送 · 共用工作目录").font(.system(size:11.5)).foregroundStyle(style.faint).lineLimit(1)
                    .padding(.leading,8)
            } else {
                Menu {
                    Button("添加图片…",systemImage:"photo") { store.attach(chat) }
                    Button("引用文件或目录…",systemImage:"at") {
                        if let path = chooseFile() {
                            chat.draft += (chat.draft.isEmpty ? "" : " ") + "@\"" + path + "\" "
                            focused = true
                        }
                    }
                    if let point = chat.latestFork {
                        Divider()
                        Button("从最近的答复分叉") { store.startFork(chat,at:point) }
                        Button("旁支提问") { store.askBeside(chat,at:point,preview:"最近的答复") }
                    }
                } label: {
                    Image(systemName:"plus").font(.system(size:15)).frame(width:30,height:30)
                }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("添加图片或引用文件")
                Button { permissionInfo.toggle() } label: { Image(systemName: "exclamationmark.shield") }
                    .help("当前执行权限").popover(isPresented:$permissionInfo) {
                        VStack(alignment:.leading,spacing:6) {
                            Text("执行权限").font(.headline)
                            Text(chat.permission == nil ? "沿用执行机和智能体的权限设置。有审批请求时会在输入框上方显示。" : "当前有一项操作等待审批，请在输入框上方处理。")
                                .fixedSize(horizontal:false,vertical:true)
                        }.frame(width:238).padding()
                    }
                if chat.isNew {
                    Button { store.directoryPicker(chat) } label: {
                        Label(chat.row.cwd.lastFolder.or("选择目录"),systemImage:"folder").lineLimit(1).truncationMode(.middle)
                    }.help(chat.row.cwd)
                    Button { chat.worktree.toggle() } label: {
                        Image(systemName:"arrow.triangle.branch").foregroundStyle(chat.worktree ? style.accent : style.muted)
                    }.help(chat.worktree ? "使用独立 Git 工作区" : "使用原目录，点按改为独立 Git 工作区")
                        .accessibilityLabel("独立 Git 工作区").accessibilityAddTraits(chat.worktree ? .isSelected : [])
                }
            }
            Spacer(minLength:0)
            if !beside {
                ComposerModel(store:store,chat:chat)
                if !chat.isNew && chat.row.engine == "codex" { ContextMeter(panel:store.panel,chat:chat) }
                Button {
                    focused = true
                    DispatchQueue.main.async {
                        guard store.activeChat === chat else { return }
                        if !NSApp.sendAction(NSSelectorFromString("startDictation:"),to:nil,from:nil) {
                            chat.error = "当前系统未启用听写，可在系统设置的键盘中启用。"
                        }
                    }
                } label: { Image(systemName:"mic").font(.system(size:15)) }
                    .help("使用 macOS 听写").accessibilityLabel("听写")
            }
            if let target = chat.stop {
                Button { stop(target) } label: {
                    Image(systemName:"stop.fill").font(.system(size:13))
                        .frame(width:32,height:32).foregroundStyle(style.danger)
                        .background(style.danger.opacity(0.12),in:Circle())
                }.buttonStyle(.plain).help("停止当前任务").accessibilityLabel("停止当前任务")
            }
            if chat.stop == nil || !disabled || beside {
                if chat.canSteer && !disabled {
                    Button { store.submit(chat,steer:true) } label: {
                        Image(systemName:"arrow.turn.up.right")
                    }.help(store.shortcuts.hint("打断当前回复并发送",.steer)).accessibilityLabel("打断并发送")
                }
                Button { store.submit(chat) } label: {
                    Image(systemName: !beside && chat.row.running && chat.row.engine == "codex" ? "text.badge.plus" : "arrow.up")
                        .font(.system(size:15,weight:.semibold)).frame(width:32,height:32)
                        .foregroundStyle(disabled ? style.faint : style.accentInk)
                        .background(disabled ? style.outline : style.accent,in:Circle())
                }.buttonStyle(.plain).disabled(disabled)
                    .help(store.shortcuts.hint(beside ? "创建分支并发送" : chat.canSteer ? "排队发送" : chat.active ? "追加消息" : "发送",.send) + " · 换行 ⇧↩")
                    .accessibilityLabel(beside ? "创建分支并发送" : chat.canSteer ? "排队发送" : chat.active ? "追加消息" : "发送")
            }
        }.buttonStyle(QuietButton())
    }

    private var workspaceInfo: some View {
        HStack(spacing:10) {
            Label(chat.row.machine == "local" ? "本机" : chat.row.machine,systemImage:"server.rack")
                .frame(maxWidth:120,alignment:.leading).fixedSize(horizontal:true,vertical:false).help(chat.row.machine)
            Label(chat.row.folder,systemImage:"folder").help(chat.row.cwd)
            if !chat.row.branch.isEmpty {
                Label(chat.row.branch,systemImage:"arrow.triangle.branch").layoutPriority(-1).help(chat.row.branch)
            }
            Spacer(minLength:0)
        }.font(style.font(11.5)).foregroundStyle(style.faint).lineLimit(1).truncationMode(.middle)
            .padding(.horizontal,12).frame(height:22)
    }

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack {
                ForEach(chat.draftPictures) { image in
                    if let thumb = image.thumbnail {
                        Button { preview = image } label: {
                            Image(decorative:thumb,scale:2).resizable().aspectRatio(contentMode: .fill)
                                .frame(width: 58, height: 48).clipShape(RoundedRectangle(cornerRadius: 7))
                        }.buttonStyle(.plain).accessibilityLabel("预览待发送图片")
                            .overlay(alignment: .topTrailing) {
                                Button { chat.draftPictures.removeAll { $0.id == image.id } } label: {
                                    Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.6))
                                }.buttonStyle(.plain).help("移除图片")
                            }
                    }
                }
            }
        }.frame(height:48).scrollIndicators(.hidden)
    }
}

struct ComposerModel: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style
    @State private var open = false
    @State private var observation: (key:ModelLookup, request:Record)?

    var body: some View {
        let key = ModelLookup(chat)
        let request = observation?.key == key ? observation?.request : nil
        let info = store.modelDisplay(chat,request:request)
        Button { open.toggle() } label: {
            HStack(spacing:5) {
                Image(systemName:store.engine(chat.row.engine).symbol)
                ViewThatFits(in:.horizontal) {
                    Text(verbatim:info.title).fixedSize()
                    VStack(alignment:.trailing,spacing:1) {
                        Text(verbatim:info.account).font(.caption).foregroundStyle(style.muted)
                        Text(verbatim:info.model + info.suffix)
                    }.lineLimit(1).truncationMode(.middle)
                }.foregroundStyle(style.ink)
                if !chat.effort.isEmpty {
                    Text(["low":"低","medium":"中","high":"高","xhigh":"极高"][chat.effort] ?? chat.effort)
                        .lineLimit(1).foregroundStyle(style.faint)
                }
                Image(systemName:"chevron.down").font(.system(size:9))
            }
        }
        .help(chat.active ? info.help : "账号、模型与推理强度")
        .accessibilityLabel(info.title)
        .accessibilityHint(chat.active ? "查看本轮代理和模型详情" : "设置下一轮使用的代理和模型")
        .popover(isPresented:$open) {
            if chat.active {
                VStack(alignment:.leading,spacing:10) {
                    Text("本轮模型").font(.headline)
                    Grid(alignment:.leading,horizontalSpacing:16,verticalSpacing:8) {
                        GridRow { Text("代理").foregroundStyle(.secondary); Text(verbatim:info.account) }
                        GridRow { Text("模型").foregroundStyle(.secondary); Text(verbatim:info.model) }
                        GridRow { Text("来源").foregroundStyle(.secondary); Text(verbatim:info.source) }
                        if let mapped = request?.string("model"), !mapped.isEmpty, mapped != info.model {
                            GridRow { Text("代理转发").foregroundStyle(.secondary); Text(verbatim:mapped) }
                        }
                        let requested = (request?.string("requestedModel") ?? "").or(chat.sending ? chat.launchModel : "")
                        if !requested.isEmpty && requested != info.model && requested != request?.string("model") {
                            GridRow { Text("请求模型").foregroundStyle(.secondary); Text(verbatim:requested) }
                        }
                    }.textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                    Text("本轮结束后可更改模型设置。").font(.caption).foregroundStyle(.secondary)
                }.padding(16).frame(width:330,alignment:.leading)
            } else {
                ModelOptions(store:store,chat:chat).buttonStyle(.automatic)
            }
        }
        .onChange(of:chat.active) { open = false }
        .task(id:key) {
            observation = nil
            guard let key else { return }
            // Query only the visible running turn. No catalog discovery and
            // no writes. The regular stream updates the label between reads.
            while !Task.isCancelled {
                if NSApp.isActive, let result = try? await store.panel.json("sessions/\(key.session)/model-state",["view":"request"]),
                   !Task.isCancelled, key == ModelLookup(chat), let record = key.request(result) {
                    observation = (key,record)
                }
                do { try await Task.sleep(for:.seconds(observation == nil ? 4 : 12)) }
                catch { return }
            }
        }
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

private struct ContextMeter: View {
    let panel: Panel
    let chat: ThreadState
    @State private var usage = Record()
    @State private var open = false
    @Environment(\.chatStyle) private var style

    var body: some View {
        let latest = usage.object("latest")
        let tokens = latest.integer("tokens")
        let capacity = latest.integer("window")
        let ratio = capacity > 0 ? min(1, Double(tokens)/Double(capacity)) : 0
        Button { open.toggle() } label: {
            ZStack {
                Circle().stroke(style.outline, lineWidth:2)
                Circle().trim(from:0,to:ratio).stroke(style.muted,lineWidth:2).rotationEffect(.degrees(-90))
                if capacity == 0 { Text("?").font(.system(size:9)) }
            }.frame(width:14,height:14)
        }
        .help("上下文用量").accessibilityLabel("上下文用量")
        .popover(isPresented:$open) {
            VStack(alignment:.leading,spacing:8) {
                Text("上下文用量").font(.headline)
                if capacity > 0 { Text("\(tokens.formatted()) / \(capacity.formatted()) tokens · \(Int(ratio * 100))%") }
                else if tokens > 0 { Text("最近上下文 \(tokens.formatted()) tokens") }
                else { Text("暂无此会话的上下文记录") }
                if let total = usage.object("total").fields["tokens"] as? Int {
                    Text("会话累计 \(total.formatted()) tokens").foregroundStyle(.secondary)
                }
            }.monospacedDigit().padding()
        }
        .task(id:"\(chat.row.id)-\(chat.active)-\(open)") {
            guard open || !chat.active, let data = try? await panel.json("sessions/\(chat.row.id)", ["view":"usage"]),
                  !Task.isCancelled, data.string("id") == chat.row.id, data.string("engine") == "codex",
                  data.string("machineId") == chat.row.machine || chat.row.machine == "local" else { return }
            usage = data.object("contextUsage")
        }
    }
}
