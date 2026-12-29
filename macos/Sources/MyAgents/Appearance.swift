import SwiftUI

// Presentation only. The desktop client never opens a terminal profile or
// reads settings from another application.
struct ChatStyle: Equatable {
    static let sizes = 12...20
    let dark: Bool
    let size: CGFloat
    let mono: Bool
    let column: CGFloat

    init(dark: Bool, points: Int = 14, mono: Bool = true, width: String = "wide") {
        self.dark = dark
        self.size = CGFloat(min(Self.sizes.upperBound, max(Self.sizes.lowerBound, points)))
        self.mono = mono
        column = width == "full" ? .infinity : width == "comfortable" ? 736 : 960
    }

    func color(_ night: Int, _ day: Int) -> Color {
        let rgb = dark ? night : day
        return Color(.sRGB, red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
                     blue: Double(rgb & 255) / 255, opacity: 1)
    }

    var canvas: Color { color(0x282C34, 0xFFFFFF) }
    var sidebar: Color { color(0x21252C, 0xF4F5F7) }
    var header: Color { color(0x242830, 0xFAFBFC) }
    var lifted: Color { color(0x30343C, 0xFFFFFF) }
    var hover: Color { color(0x30353E, 0xE8EBF0) }
    var selected: Color { color(0x314259, 0xDCEBFC) }
    var bubble: Color { color(0x373B43, 0xF3F5F7) }
    var code: Color { color(0x30343C, 0xF7F8FA) }
    var chip: Color { color(0x3D4149, 0xECEEF2) }
    var line: Color { color(0x393E47, 0xE3E6EB) }
    var outline: Color { color(0x454A54, 0xD7DCE3) }
    var ink: Color { color(0xF8F9FC, 0x232932) }
    var strong: Color { color(0xFFFFFF, 0x141820) }
    var muted: Color { color(0xB4B8C0, 0x58606C) }
    var faint: Color { color(0xA0A6B0, 0x68717F) }
    var accent: Color { color(0x83B9FF, 0x175FAF) }
    var accentInk: Color { color(0x142236, 0xFFFFFF) }
    var good: Color { color(0x80DCA5, 0x137555) }
    var danger: Color { color(0xFF8588, 0xB8293B) }
    // SF Mono's Chinese fallback looks heavier on a dark canvas. Preserve
    // regular weight for small sizes and the system-font preference.
    func messageFont(_ points: CGFloat) -> Font {
        font(points, weight: dark && mono && points >= 14 ? .light : .regular)
    }
    var prose: Font { messageFont(size) }
    var lineSpacing: CGFloat { (size * 0.31).rounded() }
    var tableSize: CGFloat { (size * 13 / 14).rounded() }
    func font(_ points: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: points, weight: weight, design: mono ? .monospaced : .default)
    }
    func engineColor(_ id: String) -> Color {
        switch id {
        case "claude": return color(0xE88F68, 0xBE5427)
        case "codex": return color(0x7DD5C8, 0x137D74)
        default: return accent
        }
    }
}

/// Measure once against the detail pane, outside the scrolling transcript.
/// The composer stays centered. Text leaves room for its 5 pt action hit area
/// and for the overlaid rail, without shifting the column when history arrives.
struct ChatColumn {
    let leading: CGFloat
    let width: CGFloat
    let transcriptLeading: CGFloat
    let transcriptWidth: CGFloat

    init(viewport: CGFloat, limit: CGFloat, welcome: Bool = false) {
        let gutter: CGFloat = welcome ? 26 : (viewport < 450 ? 12 : 16)
        let available = max(0, viewport - 2 * gutter)
        width = min(available, welcome ? min(limit, 670) : limit)
        leading = (viewport - width) / 2
        transcriptLeading = leading + 5
        let end = max(leading, viewport >= 512 ? 36 : 0)
        transcriptWidth = max(0, viewport - transcriptLeading - end - 5)
    }
}

extension View {
    func chatColumn(_ column: ChatColumn, transcript: Bool = false) -> some View {
        frame(width: transcript ? column.transcriptWidth : column.width)
            .padding(.leading, transcript ? column.transcriptLeading : column.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ChatStyleKey: EnvironmentKey {
    static let defaultValue = ChatStyle(dark: false)
}
extension EnvironmentValues {
    var chatStyle: ChatStyle {
        get { self[ChatStyleKey.self] }
        set { self[ChatStyleKey.self] = newValue }
    }
}

struct ReadingSettings: View {
    @AppStorage("appearance") private var appearance = "system"
    @AppStorage("proseSize") private var size = 14
    @AppStorage("monospaced") private var mono = true
    @AppStorage("columnWidth") private var width = "wide"

    var body: some View {
        Picker("外观", selection: $appearance) {
            Text("跟随系统").tag("system")
            Text("浅色").tag("light")
            Text("深色").tag("dark")
        }.pickerStyle(.segmented)
        Picker("正文字体", selection: $mono) {
            Text("SF Mono").tag(true)
            Text("系统字体").tag(false)
        }.pickerStyle(.segmented)
        LabeledContent("字号") {
            Stepper("\(size) pt", value: $size, in: ChatStyle.sizes).monospacedDigit()
        }
        Picker("阅读宽度", selection: $width) {
            Text("舒适").tag("comfortable")
            Text("宽版").tag("wide")
            Text("全宽").tag("full")
        }.pickerStyle(.segmented)
        HStack {
            Spacer()
            Button("恢复默认") { appearance = "system"; size = 14; mono = true; width = "wide" }
                .disabled(appearance == "system" && size == 14 && mono && width == "wide")
        }
    }
}

/// A consistent hit target and hover treatment for inline toolbar actions.
struct QuietButton: ButtonStyle {
    @Environment(\.chatStyle) private var style
    @Environment(\.isEnabled) private var enabled
    var compact = false
    func makeBody(configuration: Configuration) -> some View {
        Content(configuration: configuration, style: style, enabled: enabled, compact: compact)
    }

    private struct Content: View {
        let configuration: ButtonStyleConfiguration
        let style: ChatStyle
        let enabled: Bool
        let compact: Bool
        @State private var hover = false
        var body: some View {
            configuration.label
                .font(.system(size: 12.5, weight: .medium))
                .padding(.horizontal, compact ? 5 : 6)
                .frame(minWidth: compact ? 24 : 27, minHeight: compact ? 24 : 26)
                .foregroundStyle(hover && enabled ? style.ink : (compact ? style.faint : style.muted))
                .background(configuration.isPressed ? style.chip : hover && enabled ? style.hover : .clear,
                            in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
                .opacity(enabled ? 1 : 0.6)
                .onHover { hover = $0 }
        }
    }
}
