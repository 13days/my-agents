import SwiftUI

struct ShortcutSettings: View {
    let map: ShortcutMap
    @State private var query = ""
    @State private var exact: KeyChord?
    @State private var filter = Filter.all
    @State private var recording: Recording?
    @State private var reset: Reset?
    @FocusState private var searching: Bool

    private enum Filter: String, CaseIterable {
        case all = "全部", modified = "已修改", empty = "未设置"
    }
    private struct Reset: Identifiable {
        let id = UUID()
        let command: ChatCommand?
    }
    private struct Recording: Identifiable {
        let id = UUID()
        let command: ChatCommand?
        let index: Int
    }

    private var results: [ChatCommand] {
        ChatCommand.allCases.filter { action in
            switch filter {
            case .modified where !map.modified(action): return false
            case .empty where !map[action].isEmpty: return false
            default:
                if let exact, exact.label == query { return map[action].contains(exact) }
                return map.matches(action,query:query)
            }
        }
    }

    var body: some View {
        let visible = results
        VStack(spacing:0) {
            HStack(spacing:10) {
                HStack(spacing:7) {
                    Button { searching = true } label: {
                        Image(systemName:"magnifyingglass").foregroundStyle(.secondary)
                    }.buttonStyle(.plain).keyboardShortcut("f").accessibilityLabel("搜索快捷键")
                    TextField("搜索操作或快捷键",text:$query)
                        .textFieldStyle(.plain)
                        .focused($searching)
                        .onChange(of:query) { _, text in if text != exact?.label { exact = nil } }
                        .onExitCommand { query = "" }
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName:"xmark.circle.fill") }
                            .buttonStyle(.plain).foregroundStyle(.secondary).accessibilityLabel("清除搜索")
                    }
                }
                .padding(.horizontal,10).frame(height:30)
                .background(Color(nsColor:.textBackgroundColor),in:RoundedRectangle(cornerRadius:8))
                .overlay(RoundedRectangle(cornerRadius:8).strokeBorder(searching ? Color.accentColor : Color(nsColor:.separatorColor)))
                Button { recording = Recording(command:nil,index:0) } label: {
                    Label("按键查找",systemImage:"keyboard")
                }.help("按下组合键，查找正在使用它的操作")
            }.padding(.bottom,12)
            HStack {
                Picker("筛选快捷键",selection:$filter) {
                    ForEach(Filter.allCases,id:\.self) { Text($0.rawValue).tag($0) }
                }.labelsHidden().pickerStyle(.segmented).frame(width:230)
                Spacer()
                Text("\(visible.count) 项操作").font(.callout).foregroundStyle(.secondary).monospacedDigit()
            }
            .padding(.bottom,12)
            Divider()
            if visible.isEmpty {
                ContentUnavailableView {
                    Label("没有匹配的操作",systemImage:"keyboard")
                } actions: {
                    Button("显示全部") { query = ""; filter = .all }
                }
            } else {
                ScrollView {
                    VStack(alignment:.leading,spacing:16) {
                        ForEach(ChatCommand.Group.allCases,id:\.self) { group in
                            let items = visible.filter { $0.group == group }
                            if !items.isEmpty {
                                VStack(alignment:.leading,spacing:6) {
                                    Text(group.rawValue).font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                                    VStack(spacing:0) {
                                        ForEach(items) { action in
                                            if action != items.first { Divider().padding(.leading,12) }
                                            row(action)
                                        }
                                    }
                                    .background(.quaternary.opacity(0.45),in:RoundedRectangle(cornerRadius:10))
                                    .overlay(RoundedRectangle(cornerRadius:10).strokeBorder(.quaternary))
                                    if group == .input {
                                        Text("⇧↩ 始终换行。移除单独的 ↩ 后，回车也会换行。\n「运行中追加或打断」在 Codex 中打断并发送，在 Claude Code 中追加消息。")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.vertical,14).padding(.trailing,6)
                }
            }
            Divider()
            HStack {
                Text("点击快捷键修改或移除，点 ＋ 添加。仅保存在此 Mac。")
                    .font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("全部恢复默认…") { reset = Reset(command:nil) }
                    .disabled(!map.hasChanges)
            }.padding(.top,14)
        }
        .padding(20)
        .sheet(item:$recording) { request in
            ShortcutRecorder(map:map, command:request.command, index:request.index) { key in
                filter = .all
                exact = key
                query = key.label
            }
        }
        .alert(item:$reset) { request in
            if let action = request.command {
                let owners = map.conflicts(action.defaults,for:action).map(\.title).joined(separator:"、")
                return Alert(title:Text("恢复「\(action.title)」的默认快捷键？"),
                             message:Text("将从「\(owners)」移除已占用的按键。"),
                             primaryButton:.default(Text("移回并恢复")) {
                                map.set(action.defaults,for:action,reassign:true)
                             },secondaryButton:.cancel(Text("取消")))
            }
            return Alert(title:Text("恢复全部默认快捷键？"),message:Text("将清除本机自定义的快捷键，其他设置保持不变。"),
                         primaryButton:.destructive(Text("恢复默认")) { map.resetAll() },
                         secondaryButton:.cancel(Text("取消")))
        }
    }

    private func row(_ action:ChatCommand) -> some View {
        let keys = map[action]
        return HStack(spacing:8) {
            Text(action.title).lineLimit(1)
            if map.modified(action) {
                Circle().fill(Color.accentColor).frame(width:6,height:6).help("已修改")
                    .accessibilityLabel("已修改")
            }
            Spacer(minLength:6)
            ForEach(Array(keys.enumerated()),id:\.element) { index, key in
                Button { recording = Recording(command:action,index:index) } label: {
                    Keycap(text:key.label)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("修改\(action.title)的快捷键 \(key.label)")
                .help("点按修改或移除 \(key.label)")
            }
            if keys.isEmpty {
                Button("未设置") { recording = Recording(command:action,index:0) }
                    .buttonStyle(.plain).foregroundStyle(.secondary).font(.callout)
            }
            Button { recording = Recording(command:action,index:keys.count) } label: {
                Image(systemName:"plus").frame(width:19,height:24).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).disabled(keys.count == 2)
            .help(keys.count == 2 ? "最多可设置两组快捷键" : "添加快捷键")
            .accessibilityLabel("为\(action.title)添加快捷键")
            Button {
                if !map.set(action.defaults,for:action) { reset = Reset(command:action) }
            } label: {
                Image(systemName:"arrow.counterclockwise").frame(width:19,height:24).contentShape(Rectangle())
            }.buttonStyle(.borderless).disabled(!map.modified(action))
                .help("恢复默认  " + action.defaults.map(\.label).joined(separator:" / "))
                .accessibilityLabel("恢复\(action.title)的默认快捷键")
        }
        .frame(height:42).padding(.horizontal,12)
    }
}

private struct Keycap: View {
    let text: String
    @State private var hover = false

    var body: some View {
        Text(text).font(.system(size:13,weight:.medium)).tracking(0.6)
            .lineLimit(1).fixedSize()
            .padding(.horizontal,8).frame(minWidth:38,minHeight:25)
            .background(Color(nsColor:.controlBackgroundColor),in:RoundedRectangle(cornerRadius:6))
            .overlay(RoundedRectangle(cornerRadius:6).strokeBorder(hover ? Color.accentColor : Color(nsColor:.separatorColor)))
            .onHover { hover = $0 }
    }
}
/// A key is captured only while this sheet is open in the key window. A local
/// monitor sees menu equivalents before macOS routes them to an existing action.
struct KeyCapture: NSViewRepresentable {
    let receive: (NSEvent) -> Bool

    final class Field: NSView {
        var receive: ((NSEvent) -> Bool)?
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stop()
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self] event in
                guard let self, let window = self.window, window.isVisible,
                      (event.window ?? NSApp.keyWindow) === window, window.attachedSheet == nil else { return event }
                if event.isARepeat { return nil }
                return self.receive?(event) == true ? nil : event
            }
        }

        func stop() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
    }

    func makeNSView(context: Context) -> Field { Field() }
    func updateNSView(_ field:Field, context:Context) { field.receive = receive }
    static func dismantleNSView(_ field:Field, coordinator:()) { field.stop(); field.receive = nil }
}

struct ShortcutRecorder: View {
    let map: ShortcutMap
    let command: ChatCommand?
    let index: Int
    let lookup: (KeyChord) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var candidate: KeyChord?
    @State private var issue: String?

    private var current: [KeyChord] { command.map { map[$0] } ?? [] }
    private var existing: KeyChord? { current.indices.contains(index) ? current[index] : nil }
    private var owner: ChatCommand? { candidate.flatMap { map.owner(of:$0) } }
    private var conflict: Bool { owner != nil && owner != command }
    private var canSave: Bool { candidate != nil && issue == nil && candidate != existing }

    @ViewBuilder private var message: some View {
        if let issue {
            Label(issue,systemImage:"exclamationmark.circle").foregroundStyle(.orange)
        } else if let owner, conflict {
            Text("已用于「\(owner.title)」。转移后，该操作会失去这组按键。").foregroundStyle(.orange)
        } else if candidate != nil && candidate == existing {
            Text("这就是当前快捷键。可以直接按另一组键。")
        } else if command == nil {
            Text("按下组合键，查看它对应的操作。")
        } else {
            Text("按住 ⌘ 或 ⌃ 再按一个键，也可使用 F1–F19。若按键控制亮度或音量，请同时按住 Fn。")
        }
    }

    var body: some View {
        VStack(spacing:16) {
            Text(command?.title ?? "按键查找").font(.headline)
            Text(candidate?.label ?? "请按下快捷键")
                .font(.system(size:candidate == nil ? 15 : 23,weight:.medium))
                .foregroundStyle(candidate == nil ? Color.secondary : .primary)
                .frame(maxWidth:.infinity,minHeight:66)
                .background(Color.accentColor.opacity(0.08),in:RoundedRectangle(cornerRadius:10))
                .overlay(RoundedRectangle(cornerRadius:10).strokeBorder(Color.accentColor.opacity(0.75)))
            message.font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).frame(minHeight:32)
            HStack {
                if let command, let existing {
                    Button("移除 \(existing.label)",role:.destructive) {
                        map.set(current.filter { $0 != existing },for:command)
                        dismiss()
                    }
                }
                Spacer()
                Button("取消",role:.cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                if command != nil {
                    Button(conflict ? "转移并保存" : "保存",action:save)
                        .keyboardShortcut(.defaultAction).disabled(!canSave)
                }
            }
        }
        .padding(22).frame(width:420)
        .background(KeyCapture(receive:capture))
    }

    private func capture(_ event:NSEvent) -> Bool {
        if event.keyCode == 53 { dismiss(); return true }
        if event.keyCode == 48 || (event.keyCode == 49 && event.modifierFlags.intersection([.control,.option,.command]).isEmpty) { return false }
        if canSave && (event.keyCode == 36 || event.keyCode == 76) &&
            event.modifierFlags.intersection([.command,.option,.shift,.control]).isEmpty {
            save()
            return true
        }
        guard let key = KeyChord(event:event), key.problem(for:.send) == nil else {
            candidate = nil
            issue = KeyChord(event:event)?.problem(for:.send) ?? "请选择字母、数字、符号或功能键。"
            return true
        }
        guard let command else {
            lookup(key)
            dismiss()
            return true
        }
        candidate = key
        issue = key.problem(for:command)
        if current.contains(key), key != existing { issue = "这组按键已添加到此操作。" }
        return true
    }

    private func save() {
        guard let command, let candidate, canSave else { return }
        var keys = current
        if keys.indices.contains(index) { keys[index] = candidate }
        else { keys.append(candidate) }
        if map.set(keys,for:command,reassign:conflict) { dismiss() }
    }
}
