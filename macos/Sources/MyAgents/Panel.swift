import Foundation

// The panel accepts same-machine requests on loopback. Never copy credentials
// from the panel or follow redirects with a message body.
struct Endpoint: Equatable {
    let port: Int
    var base: URL { URL(string: "http://127.0.0.1:\(port)")! }

    static func discover(home: URL = FileManager.default.homeDirectoryForCurrentUser,
                         environment: [String:String] = ProcessInfo.processInfo.environment) -> Self {
        let service = home.appendingPathComponent("Library/LaunchAgents/io.my-agents.gateway.plist")
        let data = try? Data(contentsOf: service)
        let plist = data.flatMap { try? PropertyListSerialization.propertyList(from: $0, format: nil) as? [String:Any] }
        let vars = plist?["EnvironmentVariables"] as? [String:Any]
        let raw = environment["MY_AGENTS_MAC_PORT"] ?? vars?["PORT"].map { String(describing: $0) } ?? ""
        let number = Int(raw) ?? 4321
        return Endpoint(port: (1...65535).contains(number) ? number : 4321)
    }
}

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct PanelError: LocalizedError {
    var message: String
    var rejected = false
    var errorDescription: String? { message }
}

// The same event stream can contain tool-specific nested objects and text.
struct Record {
    var fields: [String:Any]
    init(_ object: Any? = nil) { fields = object as? [String:Any] ?? [:] }
    func string(_ key: String) -> String { fields[key] as? String ?? "" }
    func flag(_ key: String) -> Bool { fields[key] as? Bool ?? false }
    func integer(_ key: String) -> Int { (fields[key] as? NSNumber)?.intValue ?? 0 }
    func object(_ key: String) -> Record { Record(fields[key]) }
    func list(_ key: String) -> [Record] { (fields[key] as? [[String:Any]] ?? []).map(Record.init) }
    static func read(_ data: Data) throws -> Self {
        guard let value = try JSONSerialization.jsonObject(with: data) as? [String:Any] else {
            throw PanelError(message: "服务返回了无法识别的数据")
        }
        return Record(value)
    }
}

struct Event {
    let name: String
    let data: Record
    let cursor: String
}

struct EventReader {
    var name = ""
    var cursor = ""
    // my-agents sends exactly one JSON data line per event. AsyncBytes.lines
    // skips blank lines, so finish a frame on its data line.
    mutating func feed(_ line: String) throws -> Event? {
        if line.hasPrefix("id: ") { cursor = String(line.dropFirst(4)) }
        if line.hasPrefix("event: ") { name = String(line.dropFirst(7)) }
        guard line.hasPrefix("data: "), !name.isEmpty else { return nil }
        defer { name = ""; cursor = "" }
        return try Event(name: name, data: Record.read(Data(line.dropFirst(6).utf8)), cursor: cursor)
    }
}

final class Panel {
    let endpoint: Endpoint
    let transcriptImages = TranscriptImages()
    private let session: URLSession

    init(endpoint: Endpoint = .discover()) {
        self.endpoint = endpoint
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.connectionProxyDictionary = [:]
        config.httpMaximumConnectionsPerHost = 12
        session = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
    }

    func request(_ path: String, query: [String:String] = [:], method: String = "GET",
                 body: [String:Any]? = nil) throws -> URLRequest {
        var parts = URLComponents(url: endpoint.base, resolvingAgainstBaseURL: false)!
        parts.path = "/api/" + path
        if !query.isEmpty { parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard let url = parts.url else { throw PanelError(message: "请求地址无效", rejected: true) }
        var result = URLRequest(url: url, timeoutInterval: 45)
        result.httpMethod = method
        if let body {
            result.setValue("application/json", forHTTPHeaderField: "Content-Type")
            result.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return result
    }

    private func check(_ response: URLResponse, _ data: Data) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let info = try? Record.read(data)
            let error = info?.string("error") ?? ""
            throw PanelError(message: error.isEmpty ? "面板请求失败（HTTP \(status)）" : String(error.prefix(500)),
                             rejected: info?.string("delivery") == "not_sent" ||
                                (response.url?.lastPathComponent == "input" && (400..<500).contains(status) &&
                                 status != 408 && info?.string("delivery") != "unknown"))
        }
    }

    @discardableResult
    func json(_ path: String, _ query: [String:String] = [:], method: String = "GET",
              body: [String:Any]? = nil) async throws -> Record {
        let (data, response) = try await session.data(for: request(path, query: query, method: method, body: body))
        try check(response, data)
        return try Record.read(data)
    }

    func events(_ path: String, query: [String:String] = [:], body: [String:Any]? = nil,
                receive: @MainActor (Event) throws -> Bool) async throws {
        var req = try request(path, query: query, method: body == nil ? "GET" : "POST", body: body)
        req.timeoutInterval = 150
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await session.bytes(for: req)
        defer { bytes.task.cancel() } // disconnect the observer only
        guard response.mimeType == "text/event-stream", (response as? HTTPURLResponse)?.statusCode == 200 else {
            var error = Data()
            for try await byte in bytes.prefix(16384) { error.append(byte) }
            try check(response, error)
            throw PanelError(message: "未收到会话事件流")
        }
        var reader = EventReader()
        for try await line in bytes.lines {
            if let event = try reader.feed(line), try await receive(event) { return }
        }
        throw PanelError(message: "事件连接中断")
    }
}

// Decode transcripts, tool inputs and images away from Workspace's main actor.
// A request can include many tool calls even if the UI only shows one summary.
struct ChatPage {
    let start: Int
    let messages: [ChatMessage]
    let monitors: [String:ReplyWork]
    let model: String
    let effort: String
    let revision: String
    let byteCount: Int
}

extension Panel {
    func chatPage(session: String, query: [String:String]) async throws -> ChatPage? {
        var query = query
        query["replyProxies"] = "1"
        let (data, response) = try await self.session.data(for: request("sessions/\(session)/messages", query: query))
        try check(response, data)
        try Task.checkCancellation()
        let page = try Record.read(data)
        try Task.checkCancellation()
        if page.flag("unchanged"), query["since"] != nil { return nil }
        let provisional = page.flag("checkpoint") || page.flag("liveReplay")
        guard page.string("id") == session, let start = page.fields["historyBefore"] as? Int,
              start >= 0, !provisional || query["before"] == nil else {
            throw PanelError(message:"原生会话记录尚未同步")
        }
        let monitors = ReplyWork.index(page,session:session)
        let messages = try page.list("messages").enumerated().map { i, row in
            try Task.checkCancellation()
            var item = ChatMessage(row,index:start+i,monitors:monitors)
            if provisional { item.assistantIndex = nil }
            return item
        }
        return ChatPage(start:start, messages:messages, monitors:monitors, model:page.string("modelChoice"),
                        effort:page.string("effort"), revision:provisional ? "" : page.string("revision"),
                        byteCount:data.count)
    }
}
