import SwiftUI

enum MarkdownWebLinks {
    private static let detector = try? NSDataDetector(types:NSTextCheckingResult.CheckingType.link.rawValue)
    static let bare = NSAttributedString.Key("MyAgentsBareWebURL")

    static func valid(_ url:URL) -> Bool {
        ["http","https"].contains(url.scheme?.lowercased() ?? "") && url.host()?.isEmpty == false &&
            url.user() == nil && url.password() == nil
    }

    // Use the detector's exact boundaries, including balanced parentheses
    // and adjacent CJK punctuation. Do not turn mail, domains or paths into URLs.
    static func mark(_ output:NSMutableAttributedString, excluding protected:IndexSet = []) {
        let text = output.string
        guard text.contains("://"), let detector else { return }
        for match in detector.matches(in:text,range:NSRange(text.startIndex...,in:text)) {
            guard let url = match.url, valid(url), let chars = Range(match.range),
                  !protected.intersects(integersIn:chars), let range = Range(match.range,in:text) else { continue }
            let prefix = text[range].prefix(8).lowercased()
            guard prefix.hasPrefix("https://") || prefix.hasPrefix("http://") else { continue }
            output.addAttributes([.link:url,bare:url,.toolTip:url.absoluteString],range:match.range)
        }
    }

    static func title(_ url:URL) -> String {
        let host = url.host()?.lowercased() ?? ""
        let lark = ["feishu.cn","larkoffice.com","larksuite.com"].contains { host == $0 || host.hasSuffix("."+$0) }
        if lark, let kind = url.pathComponents.dropFirst().first {
            switch kind {
            case "docx","docs","wiki": return "打开飞书文档"
            case "sheets": return "打开飞书表格"
            case "base": return "打开多维表格"
            default: break
            }
        }
        return "打开链接"
    }
}

/// Keep the button out of the selectable text and the original Markdown.
final class MarkdownWebButton: NSButton {
    let url: URL
    let index: Int

    init(url:URL, index:Int, style:ChatStyle) {
        self.url = url
        self.index = index
        super.init(frame:.zero)
        title = MarkdownWebLinks.title(url)
        image = NSImage(systemSymbolName:"arrow.up.right",accessibilityDescription:nil)
        imagePosition = .imageTrailing
        symbolConfiguration = .init(pointSize:11,weight:.semibold)
        bezelStyle = .push
        font = .systemFont(ofSize:12,weight:.medium)
        contentTintColor = NSColor(style.accent)
        appearance = NSAppearance(named:style.dark ? .darkAqua : .aqua)
        toolTip = url.absoluteString
        setAccessibilityHelp(url.absoluteString)
        target = self
        action = #selector(openAddress)
        sizeToFit()
    }
    required init?(coder:NSCoder) { fatalError() }

    @objc private func openAddress() {
        (superview as? MarkdownReader)?.clicked(onLink:url,at:index)
    }

    override func resetCursorRects() {
        addCursorRect(bounds,cursor:.pointingHand)
    }
}
