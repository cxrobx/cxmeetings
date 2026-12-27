import Foundation
import Observation

struct Segment: Codable, Identifiable {
  let id: String
  let text: String
  let timestamp: Double
  let label: String
  let source: String
}

struct Card: Codable, Identifiable {
  let id: String
  let type: String
  let title: String
  let body: String
  let at: Double
}

struct Meeting: Codable, Identifiable {
  let id: String
  let title: String
  let source: String
  var startedAt: Double?
  var endedAt: Double?
  var count: Int?
  var agenda: String?
  var attendees: String?
  var segments: [Segment]?
  var cards: [Card]?
  var phase: String?
  var ends: Double?
  var message: String?
  var paused: Bool?
  var heard: Bool?
  var level: Int?
  var save: Bool?
  var saveError: Bool?
  var dropped: Int?

  var start: Date { Date(timeIntervalSince1970: (startedAt ?? 0) / 1000) }
  var words: Int {
    (segments ?? []).filter { $0.source != "system" }.reduce(0) {
      $0 + $1.text.split(whereSeparator: { $0.isWhitespace }).count
    }
  }
  var live: Bool { phase == "live" }
  var ended: Bool { phase == "ended" }
  var transcript: String {
    (segments ?? []).map { "\($0.label)  \($0.text)" }.joined(separator: "\n\n")
  }
  var duration: String? {
    guard let startedAt, let endedAt else { return nil }
    return "\(max(1, Int(((endedAt - startedAt) / 60000).rounded()))) min"
  }
  static func clock(_ ms: Double) -> String {
    let seconds = max(0, Int(ms / 1000))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }
}

struct Status: Codable {
  let account: String
  let phase: String
  let active: Meeting?
}

struct Setup {
  var link = ""
  var title = ""
  var agenda = ""
  var attendees = ""
  var minutes = 60
  var save = false
  var informed = false
  var code: String? {
    var value = link.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if let url = URLComponents(string: value), url.scheme == "https", url.host == "meet.google.com",
      url.user == nil, url.password == nil, url.port == nil
    {
      value = String(url.path.dropFirst())
    }
    guard value.range(of: "^[a-z]{3}-[a-z]{4}-[a-z]{3}$", options: .regularExpression) != nil else {
      return nil
    }
    return value
  }
  var url: URL? { code.flatMap { URL(string: "https://meet.google.com/" + $0) } }
  var request: [String: Any]? {
    guard informed, let code else { return nil }
    return [
      "code": code, "title": title, "agenda": agenda, "attendees": attendees,
      "minutes": minutes, "save": save, "informed": true,
    ]
  }
}

enum CoachAction: String, CaseIterable, Identifiable {
  case suggest, checkin, missed, wrapup, summary, ask
  var id: String { rawValue }
  var name: String {
    switch self {
    case .suggest: "Suggest what to say"
    case .checkin: "Check in"
    case .missed: "Missed anything?"
    case .wrapup: "Wrap up"
    case .summary: "Meeting notes"
    case .ask: "Ask"
    }
  }
  var symbol: String {
    switch self {
    case .suggest: "quote.bubble"
    case .checkin: "waveform.path.ecg"
    case .missed: "ear"
    case .wrapup: "flag"
    case .summary: "doc.text"
    case .ask: "arrow.up"
    }
  }
}

enum ConnectionError: LocalizedError {
  case forbidden, conflict, unavailable
  var errorDescription: String? {
    switch self {
    case .forbidden: "The mini only accepts your paired Duo. Check the active Tailscale account."
    case .conflict: "The session changed or another request is running. Check the latest status."
    case .unavailable: "The mini couldn’t complete that request. Try again."
    }
  }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

@MainActor
protocol Transport {
  func send(_ path: String, body: [String: Any]?) async throws -> Data
}

struct Mini: Transport {
  static let base = URL(string: "https://mini.example.ts.net:17895/v1/")!
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.urlCredentialStorage = nil
    return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
  }()
  func send(_ path: String, body: [String: Any]?) async throws -> Data {
    var req = URLRequest(url: Self.base.appending(path: path))
    req.setValue("ios-v1", forHTTPHeaderField: "X-CXMeetings")
    req.timeoutInterval = path == "ask" ? 125 : path == "stop" ? 35 : 10
    if let body {
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await session.data(for: req)
    switch (response as? HTTPURLResponse)?.statusCode {
    case 200: return data
    case 403: throw ConnectionError.forbidden
    case 409: throw ConnectionError.conflict
    default: throw ConnectionError.unavailable
    }
  }
}

@Observable @MainActor
final class Store {
  var status: Status?
  var meetings = [Meeting]()
  var selected: Meeting?
  var loadingID: String?
  var error: String?
  var offline: String?
  var command: String?
  var questionPending: CoachAction?
  var refreshing = false
  var showingSetup = false
  var draft = Setup()
  var replies = [Card]()
  private var revision = 0
  private let api: any Transport
  var active: Meeting? { status?.active }
  var online: Bool { status != nil && offline == nil }
  init(api: any Transport) { self.api = api }
  private func request<T: Decodable>(_ path: String, _ body: [String: Any]? = nil) async throws -> T
  {
    let data = try await api.send(path, body: body)
    return try JSONDecoder().decode(T.self, from: data)
  }
  private func apply(_ new: Status) {
    if active?.id != new.active?.id {
      replies = []
      selected = nil
      loadingID = nil
    }
    if new.active != nil {
      showingSetup = false
      draft = Setup()
    }
    status = new
    offline = nil
  }
  func refresh(library: Bool = false) async {
    guard !refreshing, command == nil else { return }
    refreshing = true
    defer { refreshing = false }
    let version = revision
    do {
      let result: Status = try await request("status")
      guard version == revision else { return }
      let reload = active != nil && result.active == nil
      apply(result)
      if (library || reload || meetings.isEmpty) && result.active == nil {
        let rows: [Meeting] = try await request("library")
        if version == revision { meetings = rows }
      }
    } catch {
      if version == revision && !Task.isCancelled {
        offline =
          (error as? ConnectionError)?.localizedDescription
          ?? "Can’t reach the Mac mini. Check Tailscale. A running session may still be recording."
      }
    }
  }
  func open(_ item: Meeting) async {
    guard UUID(uuidString: item.id) != nil else { return }
    loadingID = item.id
    defer { if loadingID == item.id { loadingID = nil } }
    do {
      let detail: Meeting = try await request("library/" + item.id)
      if loadingID == detail.id && active == nil {
        replies = []
        selected = detail
      }
    } catch { if loadingID == item.id { self.error = error.localizedDescription } }
  }
  func control(_ path: String) async {
    guard command == nil else { return }
    var body = [String: Any]()
    if path == "start" {
      guard active == nil, let confirmed = draft.request else { return }
      body = confirmed
      draft.informed = false
    } else {
      guard let id = active?.id else { return }
      body["id"] = id
    }
    error = nil
    command = path
    revision += 1
    do {
      let result: Status = try await request(path, body)
      apply(result)
    } catch {
      self.error =
        path == "stop"
        ? "Couldn’t confirm that the mini left. Check Meet, then try Stop again."
        : error.localizedDescription
    }
    command = nil
    if path == "clear" || error != nil { await refresh(library: true) }
  }
  func ask(_ kind: CoachAction, about item: Meeting, text: String = "") async {
    guard questionPending == nil else { return }
    questionPending = kind
    defer { questionPending = nil }
    do {
      let card: Card = try await request(
        "ask", ["id": item.id, "action": kind.rawValue, "question": text])
      if (active ?? selected)?.id == item.id { replies.insert(card, at: 0) }
    } catch { if (active ?? selected)?.id == item.id { self.error = error.localizedDescription } }
  }
}
