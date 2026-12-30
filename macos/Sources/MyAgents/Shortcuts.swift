import SwiftUI

/// Stable identifiers for commands and local preferences.
enum ChatCommand: String, CaseIterable, Identifiable {
    case newChat, quickOpen, chooseProject, rename, pin, favorite, export
    case previous, next, unread, readAll, back, forward, switchPane, closePane
    case search, questions, find, send, steer, refresh, web

    enum Group: String, CaseIterable {
        case conversation = "会话", navigation = "导航与分屏", search = "查找", input = "消息输入", app = "应用"
    }

    var id: String { rawValue }
    var title: String { Self.catalog[self]!.0 }
    var group: Group { Self.catalog[self]!.1 }
    var defaults: [KeyChord] { Self.catalog[self]!.2 }
    private static let catalog = Dictionary(uniqueKeysWithValues:allCases.map { ($0,$0.definition) })

    private var definition: (String,Group,[KeyChord]) {
        switch self {
        case .newChat: return ("新建会话",.conversation,[KeyChord("n")])
        case .quickOpen: return ("快速打开会话",.conversation,[KeyChord("p")])
        case .chooseProject: return ("选择项目",.conversation,[KeyChord("o")])
        case .rename: return ("重命名会话",.conversation,[KeyChord("r",[.shift,.command]), .function(2)])
        case .pin: return ("置顶或取消置顶",.conversation,[])
        case .favorite: return ("收藏或取消收藏",.conversation,[])
        case .export: return ("导出对话为 Markdown",.conversation,[KeyChord("s",[.shift,.command])])
        case .previous: return ("上一个会话",.navigation,[KeyChord("[",[.shift,.command])])
        case .next: return ("下一个会话",.navigation,[KeyChord("]",[.shift,.command])])
        case .unread: return ("打开下一条未读回复",.navigation,[KeyChord("u",[.option,.command])])
        case .readAll: return ("全部标为已读",.navigation,[])
        case .back: return ("后退到上次浏览的会话",.navigation,[KeyChord("[")])
        case .forward: return ("前进到下一次浏览的会话",.navigation,[KeyChord("]")])
        case .switchPane: return ("切换左右窗格",.navigation,[KeyChord("j",[.option,.command])])
        case .closePane: return ("关闭右侧窗格",.navigation,[])
        case .search: return ("搜索会话或项目",.search,[KeyChord("k")])
        case .questions: return ("查找本次对话中的提问",.search,[KeyChord("f")])
        case .find: return ("搜索提问和回复",.search,[KeyChord("f",[.shift,.command])])
        case .send: return ("发送消息",.input,[KeyChord("\r",[]),KeyChord("\r")])
        case .steer: return ("运行中追加或打断",.input,[KeyChord("\r",.control)])
        case .refresh: return ("刷新",.app,[KeyChord("r")])
        case .web: return ("在浏览器中打开面板",.app,[])
        }
    }
}

struct KeyChord: Codable, Hashable {
    let key: String
    private let mask: UInt
    private static let supported: NSEvent.ModifierFlags = [.command,.option,.control,.shift]
    var flags: NSEvent.ModifierFlags { .init(rawValue:mask) }

    init(_ key: String, _ flags: NSEvent.ModifierFlags = .command) {
        self.key = key.lowercased()
        mask = flags.intersection(Self.supported).rawValue
    }

    static func function(_ number: Int) -> Self {
        KeyChord(String(UnicodeScalar(0xf703 + number)!), [])
    }

    static func isShortcutEvent(_ event:NSEvent) -> Bool {
        guard event.type == .keyDown else { return false }
        if !event.modifierFlags.intersection([.command,.control]).isEmpty { return true }
        guard let value = event.charactersIgnoringModifiers?.unicodeScalars.first?.value else { return false }
        return (0xf704...0xf716).contains(value)
    }

    private var functionNumber: Int? {
        guard let code = key.unicodeScalars.first?.value, (0xf704...0xf716).contains(code) else { return nil }
        return Int(code) - 0xf703
    }

    init?(event: NSEvent) {
        guard event.type == .keyDown else { return nil }
        let flags = event.modifierFlags.intersection(Self.supported)
        // Shift also changes punctuation in charactersIgnoringModifiers.
        // Store the base character separately, including for ⇧⌘[.
        let value: String
        switch event.keyCode {
        case 36, 76: value = "\r"
        case 53, 48, 51, 117: return nil
        default:
            if let key = event.charactersIgnoringModifiers, let code = key.unicodeScalars.first?.value,
               (0xf700...0xf8ff).contains(code) {
                value = key
            } else {
                guard let base = event.characters(byApplyingModifiers:flags.contains(.command) ? .command : []) else { return nil }
                value = base
            }
        }
        guard value.unicodeScalars.count == 1 else { return nil }
        self.init(value,flags)
    }

    var label: String {
        var label = ""
        if flags.contains(.control) { label += "⌃" }
        if flags.contains(.option) { label += "⌥" }
        if flags.contains(.shift) { label += "⇧" }
        if flags.contains(.command) { label += "⌘" }
        if let number = functionNumber { return label + "F\(number)" }
        return label + (key == "\r" ? "↩" : key.uppercased())
    }

    var shortcut: KeyboardShortcut {
        var modifiers: EventModifiers = []
        if flags.contains(.command) { modifiers.insert(.command) }
        if flags.contains(.option) { modifiers.insert(.option) }
        if flags.contains(.control) { modifiers.insert(.control) }
        if flags.contains(.shift) { modifiers.insert(.shift) }
        return KeyboardShortcut(KeyEquivalent(Character(key)), modifiers:modifiers, localization:.custom)
    }

    func problem(for command: ChatCommand) -> String? {
        guard key.unicodeScalars.count == 1, key == key.lowercased(), flags.isSubset(of:Self.supported) else {
            return "无法识别这个按键。"
        }
        if key == "\r" {
            if flags.isEmpty { return command == .send ? nil : "单独按回车只用于输入框发送消息。" }
            if !flags.contains(.command) && !flags.contains(.control) { return "请保留换行键。" }
        } else if functionNumber == nil {
            guard let byte = key.utf8.first, (33...126).contains(byte), key.utf8.count == 1 else {
                return "请选择字母、数字、符号、回车或功能键。"
            }
            if flags.intersection([.control,.command]).isEmpty {
                return "请同时按住 ⌘ 或 ⌃，也可以直接按功能键。"
            }
        }
        if Self.reserved.contains(self) { return "请保留 \(label) 的系统或文本编辑功能。" }
        return nil
    }

    private static let reserved: Set<Self> = {
        var keys = Set("acvxzqwhm,\u{60}".map { KeyChord(String($0)) })
        for key in ["z","v","q","3","4","5","6","/"] { keys.insert(KeyChord(key,[.shift,.command])) }
        for key in ["h","w","m"] { keys.insert(KeyChord(key,[.option,.command])) }
        for key in ["q","f"] { keys.insert(KeyChord(key,[.control,.command])) }
        keys.insert(KeyChord("v",[.option,.shift,.command]))
        return keys
    }()
}

@MainActor @Observable final class ShortcutMap {
    static let storageKey = "chatShortcuts.v1"
    @ObservationIgnored weak var window: NSWindow?
    private let prefs: UserDefaults
    private struct Configuration {
        let overrides: [String:[KeyChord]]
        var owners: [KeyChord:ChatCommand] = [:]
        var menu: [ChatCommand:KeyChord] = [:]

        init(_ overrides:[String:[KeyChord]]) {
            self.overrides = overrides
            for action in ChatCommand.allCases {
                let keys = overrides[action.id] ?? action.defaults
                for key in keys { owners[key] = action }
                // Bare Return belongs exclusively to the composer, never the menu.
                menu[action] = keys.first { $0 != KeyChord("\r",[]) }
            }
        }
    }
    private var configuration: Configuration
    private var overrides: [String:[KeyChord]] { configuration.overrides }
    var menu: [ChatCommand:KeyChord] { configuration.menu }

    init(defaults: UserDefaults = .standard) {
        prefs = defaults
        let stored = defaults.data(forKey:Self.storageKey)
            .flatMap { try? JSONDecoder().decode([String:[KeyChord]].self,from:$0) } ?? [:]
        // Never dispatch corrupt or ambiguous preferences after an upgrade.
        var used = Set<KeyChord>()
        var valid: [String:[KeyChord]] = [:]
        for command in ChatCommand.allCases {
            let keys = stored[command.id] ?? command.defaults
            guard keys.count <= 2, keys.allSatisfy({ $0.problem(for:command) == nil && used.insert($0).inserted }) else {
                configuration = Configuration([:])
                return
            }
            if keys != command.defaults { valid[command.id] = keys }
        }
        configuration = Configuration(valid)
    }

    subscript(_ command: ChatCommand) -> [KeyChord] { overrides[command.id] ?? command.defaults }
    func owner(of key: KeyChord) -> ChatCommand? {
        configuration.owners[key]
    }
    func modified(_ command: ChatCommand) -> Bool { overrides[command.id] != nil }
    var hasChanges: Bool { !overrides.isEmpty }
    func labels(_ command: ChatCommand) -> String {
        self[command].map(\.label).joined(separator:" / ")
    }
    func hint(_ text: String, _ command: ChatCommand) -> String {
        self[command].isEmpty ? text : text + "  " + labels(command)
    }
    func primary(_ command: ChatCommand) -> KeyboardShortcut? {
        menu[command]?.shortcut
    }
    func conflicts(_ keys:[KeyChord], for command:ChatCommand) -> [ChatCommand] {
        ChatCommand.allCases.filter { $0 != command && !Set(self[$0]).isDisjoint(with:keys) }
    }

    @discardableResult
    func set(_ keys:[KeyChord], for command:ChatCommand, reassign:Bool = false) -> Bool {
        guard keys.count <= 2, Set(keys).count == keys.count,
              keys.allSatisfy({ $0.problem(for:command) == nil }) else { return false }
        let others = conflicts(keys,for:command)
        guard reassign || others.isEmpty else { return false }
        var next = overrides
        for other in others {
            let kept = self[other].filter { !keys.contains($0) }
            next[other.id] = kept == other.defaults ? nil : kept
        }
        next[command.id] = keys == command.defaults ? nil : keys
        if next.isEmpty { resetAll(); return true }
        guard let encoded = try? JSONEncoder().encode(next) else { return false }
        prefs.set(encoded,forKey:Self.storageKey)
        configuration = Configuration(next)
        return true
    }

    func resetAll() {
        prefs.removeObject(forKey:Self.storageKey)
        configuration = Configuration([:])
    }

    func matches(_ command:ChatCommand, query:String) -> Bool {
        let words = query.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
        if words.isEmpty { return true }
        let terms = [command.title,command.group.rawValue,command.id,command == .rename ? "改名 修改标题" : ""]
            .joined(separator:" ").lowercased().replacingOccurrences(of:"对话",with:"会话")
        if words.replacingOccurrences(of:"对话",with:"会话").split(whereSeparator:\.isWhitespace)
            .allSatisfy({ terms.contains($0) }) { return true }
        var normalized = words
        for (name,symbol) in [("command","⌘"),("cmd","⌘"),("shift","⇧"),("option","⌥"),("alt","⌥"),
                               ("control","⌃"),("ctrl","⌃"),("return","↩"),("enter","↩"),("回车","↩")] {
            normalized = normalized.replacingOccurrences(of:name,with:symbol)
        }
        normalized.removeAll { $0 == "+" || $0.isWhitespace }
        return self[command].contains { key in
            let label = key.label.lowercased()
            let modifiers = "⌃⌥⇧⌘"
            let requested = Set(normalized.filter(modifiers.contains))
            let value = normalized.filter { !modifiers.contains($0) }
            if value.isEmpty { return !requested.isEmpty && requested.isSubset(of:label) }
            return (requested.isEmpty || requested == Set(label.filter(modifiers.contains)))
                && label.drop(while:modifiers.contains) == value
        }
    }
}
