import Foundation
import Observation

struct Segment: Codable, Identifiable {
  let id: String
  let text: String
  let timestamp: Double
  let label: String
  let source: String
  var signals: [String]?
}

struct Card: Codable, Identifiable {
  let id: String
  let type: String
  let title: String
  let body: String
  let at: Double
  var review: Scorecard?
}

/// The numbers behind a self-review. A review from an older or newer mini may
/// lack any of them, and that must never blank the meeting.
struct Scorecard: Codable {
  var scores: [String: Double] = [:]
  var goals: [String] = []
  var talkRatio: Double?
  var trend: String?
  private enum CodingKeys: String, CodingKey { case scores, goals, talkRatio, trend }
  init(from decoder: Decoder) throws {
    let box = try decoder.container(keyedBy: CodingKeys.self)
    scores = ((try? box.decode([String: Double?].self, forKey: .scores)) ?? [:]).compactMapValues { $0 }
    goals = (try? box.decode([String].self, forKey: .goals)) ?? []
    talkRatio = try? box.decode(Double.self, forKey: .talkRatio)
    trend = try? box.decode(String.self, forKey: .trend)
  }
}

/// One next step from the notes, whoever owns it.
struct Step: Codable, Identifiable, Equatable {
  let id: String
  let text: String
  let owner: String
  let mine: Bool
  var done: Bool
  /// What belongs to it, when the notes list that underneath.
  var parts: [String]?
}

/// Notes or a review being written again on the mini.
struct Rewrite: Codable, Equatable {
  var running = false
  var error: String?
}

struct Meeting: Codable, Identifiable {
  let id: String
  let title: String
  let source: String
  /// Still on the call, or the mini is still writing it up.
  var open: Bool?
  /// False for the Mac's own copy, which can only be read here.
  var editable: Bool?
  var startedAt: Double?
  var endedAt: Double?
  var count: Int?
  var agenda: String?
  var attendees: String?
  var segments: [Segment]?
  var cards: [Card]?
  var steps: [Step]?
  var rewrites: [String: Rewrite]?
  var phase: String?
  var ends: Double?
  var message: String?
  var paused: Bool?
  var heard: Bool?
  var level: Int?
  var save: Bool?
  var saveError: Bool?
  var dropped: Int?

  var words: Int {
    (segments ?? []).filter { $0.source != "system" }.reduce(0) {
      $0 + $1.text.split(whereSeparator: { $0.isWhitespace }).count
    }
  }
  /// Nobody can be scored when their own voice isn’t marked: one stream for
  /// everyone, or a microphone that never picked them up.
  var mixed: Bool {
    guard let segments, !segments.isEmpty else { return false }
    return segments.contains { $0.label == "[Mixed]" } || !segments.contains { $0.source == "mic" }
  }
  /// The mini needs about a sentence to work from.
  var short: Bool { (segments ?? []).reduce(0) { $0 + $1.text.count } < 40 }
  var live: Bool { phase == "live" }
  var ended: Bool { phase == "ended" }
  var transcript: String {
    (segments ?? []).map { "\($0.label)  \($0.text)" }.joined(separator: "\n\n")
  }

}

struct Status: Codable {
  let account: String
  let phase: String
  let active: Meeting?
}

struct Appearance: Codable {
  var mode: String?
  let tokens: [String: String]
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

}

enum ConnectionError: LocalizedError {
  case forbidden, conflict, unavailable
  /// Someone saved a newer one since this was opened.
  case newer
  /// The mini's own words about what went wrong.
  case said(String)
  /// The same words again would only be turned away again.
  case refused(String)
  var errorDescription: String? {
    switch self {
    case .forbidden: "The mini only accepts your paired Duo. Check the active Tailscale account."
    case .conflict: "The session changed or another request is running. Check the latest status."
    case .newer: "This was changed on another device."
    case .unavailable: "The mini couldn’t complete that request. Try again."
    case .said(let words), .refused(let words): words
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
  nonisolated static var base: URL {
    #if DEBUG && targetEnvironment(simulator)
      if CommandLine.arguments.contains("--desktop-test") {
        return URL(string: "http://127.0.0.1:17897/v1/")!
      }
    #endif
    return URL(string: "https://mini.example.ts.net:17895/v1/")!
  }
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.urlCredentialStorage = nil
    return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
  }()
  private static func url(_ path: String) -> URL {
    let parts = path.split(separator: "?", maxSplits: 1)
    var url = URLComponents(
      url: base.appending(path: String(parts[0])), resolvingAgainstBaseURL: false)!
    if parts.count == 2 { url.query = String(parts[1]) }
    return url.url!
  }

  /// Mail, search and CXTasks can take longer than a read does.
  private static func patience(_ path: String) -> TimeInterval {
    if path == "ask" { return 125 }
    if path == "stop" { return 35 }
    let slow = ["task/file", "mail-save", "mail-accounts", "follow-up/history"]
    return slow.contains { path.contains($0) } ? 60 : 10
  }

  func send(_ path: String, body: [String: Any]?) async throws -> Data {
    var req = URLRequest(url: Self.url(path))
    req.setValue("ios-v1", forHTTPHeaderField: "X-CXMeetings")
    req.timeoutInterval = Self.patience(path)
    if let body {
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await session.data(for: req)
    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
    if path.hasPrefix("desk/"), [400, 404, 409, 502, 503].contains(code),
      let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let words = reply["error"] as? String ?? (reply["draft"] as? [String: Any])?["error"] as? String
    {
      throw code == 400 ? ConnectionError.refused(words) : .said(words)
    }
    switch code {
    case 200: return data
    case 403: throw ConnectionError.forbidden
    case 409: throw ConnectionError.conflict
    case 412: throw ConnectionError.newer
    default: throw ConnectionError.unavailable
    }
  }

  /// A long answer that arrives as one JSON object per line, bare or as an event stream.
  func lines(_ path: String, body: [String: Any]) -> AsyncThrowingStream<[String: Any], Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        do {
          var req = URLRequest(url: Self.url(path))
          req.httpMethod = "POST"
          req.timeoutInterval = 300
          req.setValue("ios-v1", forHTTPHeaderField: "X-CXMeetings")
          req.setValue("application/json", forHTTPHeaderField: "Content-Type")
          req.httpBody = try JSONSerialization.data(withJSONObject: body)
          let (bytes, response) = try await session.bytes(for: req)
          guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw ConnectionError.unavailable
          }
          for try await line in bytes.lines {
            let json = line.hasPrefix("data: ") ? line.dropFirst(6) : line[...]
            if let event = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
            {
              continuation.yield(event)
            }
          }
          continuation.finish()
        } catch { continuation.finish(throwing: error) }
      }
      continuation.onTermination = { _ in task.cancel() }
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
  var appearance: Appearance?
  var theme: String?
  var light: Bool { (theme ?? appearance?.mode) == "light" }
  var displayFailed = false
  func loadAppearance() async {
    if let look: Appearance = try? await request("appearance") {
      appearance = look
    }
  }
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
