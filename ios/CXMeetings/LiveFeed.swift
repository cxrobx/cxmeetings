import Foundation
import Observation

struct LiveCard: Identifiable, Equatable {
  let id: String
  var type: String
  var title: String
  var detail = ""
  var state: String
  var body = ""
  var at = Date.now
  var suggested: Bool { state == "suggested" }
  var running: Bool { ["approved", "queued", "running"].contains(state) }
  var finished: Bool { state == "completed" }
  var failed: Bool { state == "failed" }

  /// The first sentence worth reading, without its Markdown.
  var preview: String {
    let source = body.isEmpty ? detail : body
    let line =
      source.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
      .first { !$0.isEmpty && !$0.hasPrefix("#") && !$0.hasPrefix("---") && !$0.hasPrefix("|") }
    return (line ?? source).replacingOccurrences(
      of: #"^[-*>] +(\[.\] +)?|\*\*|`|\[([^\]]+)\]\([^)]*\)"#, with: "$2",
      options: .regularExpression)
  }
}

struct Say: Equatable {
  var id: String
  var line: String
  var why: String
  var asked: Bool
  var expires: Date
}

struct Pulse: Equatable {
  struct Item: Equatable, Hashable {
    let text: String
    let why: String
  }
  var id: String
  var mode: String
  var status: String
  var read: String
  var items: [Item]
  var asked: Bool
  var heading: String {
    switch mode {
    case "closeout": "Before you wrap up"
    case "missed": "What went by"
    default: standing
    }
  }
  var standing: String {
    switch status {
    case "on_track": "On track"
    case "drifting": "Drifting"
    case "stuck": "Stuck"
    default: ""
    }
  }
}

struct AgendaItem: Identifiable, Equatable {
  let id: String
  let text: String
  let state: String
}

/// The live meeting, over the same socket the dashboard uses. It can ask, approve
/// and pause. Starting and stopping stay separate, confirmed requests.
@Observable @MainActor
final class LiveFeed {
  private(set) var segments = [Segment]()
  private(set) var cards = [LiveCard]()
  private(set) var agenda = [AgendaItem]()
  private(set) var say: Say?
  private(set) var draftLine = ""
  private(set) var pulse: Pulse?
  private(set) var asking: String?
  private(set) var note: String?
  private(set) var title = ""
  private(set) var started: Date?
  private(set) var paused = false
  private(set) var pausedAt: Date?
  private(set) var pausedFor: TimeInterval = 0
  private(set) var coach = true
  private(set) var factcheck = false
  private(set) var connected = false
  private(set) var sessionID: String?

  @ObservationIgnored private var socket: URLSessionWebSocketTask?
  /// Reconnecting replays the coach's last line, which may be one already dismissed.
  @ObservationIgnored private var dismissed: String?
  @ObservationIgnored private var loop: Task<Void, Never>?
  @ObservationIgnored private let session = URLSession(
    configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)

  var covered: Int { agenda.filter { $0.state == "covered" }.count }
  var waiting: [LiveCard] { cards.filter(\.suggested) }
  var working: [LiveCard] { cards.filter { !$0.suggested && !["cancelled", "expired", "dismissed"].contains($0.state) } }

  func elapsed(_ now: Date) -> TimeInterval {
    guard let started else { return 0 }
    return max(0, (paused ? pausedAt ?? now : now).timeIntervalSince(started) - pausedFor)
  }

  func open() {
    guard loop == nil else { return }
    loop = Task { [weak self] in
      while !Task.isCancelled {
        await self?.run()
        self?.connected = false
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  /// Drops the socket but keeps the meeting on screen, for the background.
  func sleep() {
    loop?.cancel()
    loop = nil
    socket?.cancel(with: .goingAway, reason: nil)
    socket = nil
    connected = false
  }

  func close() {
    sleep()
    segments = []
    cards = []
    agenda = []
    say = nil
    draftLine = ""
    pulse = nil
    asking = nil
    note = nil
    title = ""
    started = nil
    paused = false
    pausedAt = nil
    pausedFor = 0
    sessionID = nil
  }

  private func run() async {
    var parts = URLComponents(
      url: Mini.base.appending(path: "live"), resolvingAgainstBaseURL: false)!
    parts.scheme = parts.scheme == "http" ? "ws" : "wss"
    var request = URLRequest(url: parts.url!)
    request.setValue("ios-v1", forHTTPHeaderField: "X-CXMeetings")
    request.timeoutInterval = 15
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = 4 * 1024 * 1024
    socket = task
    task.resume()
    await snapshot()
    do {
      while !Task.isCancelled {
        let message = try await task.receive()
        connected = true
        let data: Data? =
          switch message {
          case .string(let text): Data(text.utf8)
          case .data(let data): data
          @unknown default: nil
          }
        if let data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
          receive(object)
        }
      }
    } catch {
      task.cancel(with: .goingAway, reason: nil)
    }
  }

  /// What was said and found before this connection.
  private func snapshot() async {
    let mini = Mini()
    func read(_ path: String, _ key: String) async -> [[String: Any]] {
      guard let data = try? await mini.send(path, body: nil),
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { return [] }
      return object[key] as? [[String: Any]] ?? []
    }
    for row in await read("desk/transcript", "segments") { addLine(row) }
    for row in await read("desk/present/actions", "actions") { addCard(row) }
  }

  func receive(_ message: [String: Any]) {
    func string(_ key: String) -> String { message[key] as? String ?? "" }
    switch message["type"] as? String {
    case "session.state":
      if let id = message["sessionId"] as? String, id != sessionID, string("state") == "live" {
        if sessionID != nil {
          segments = []
          cards = []
        }
        sessionID = id
      }
      if let at = date(message["startedAt"]) { started = at }
      if let name = message["title"] as? String { title = name }
    case "session.paused":
      paused = message["paused"] as? Bool == true
      pausedAt = date(message["pausedAt"])
      let total = (message["pausedMs"] as? Double ?? 0) / 1000
      pausedFor = paused ? max(0, total - (pausedAt.map { Date.now.timeIntervalSince($0) } ?? 0)) : total
    case "transcript.update":
      if let row = message["segment"] as? [String: Any] { addLine(row) }
    case "action.suggested":
      if let row = message["action"] as? [String: Any] { addCard(row) }
    case "action.status":
      guard let i = cards.firstIndex(where: { $0.id == string("actionId") }) else { return }
      cards[i].state = string("state")
      if let result = message["result"] as? [String: Any] {
        let text = Self.answer(result)
        if !text.isEmpty { cards[i].body = text }
      }
    case "action.stream":
      guard let i = cards.firstIndex(where: { $0.id == string("actionId") }) else { return }
      cards[i].body += string("delta")
    case "agenda.status":
      let rows = (message["status"] as? [String: Any])?["items"] as? [[String: Any]] ?? []
      agenda = rows.compactMap {
        guard let id = $0["id"] as? String, let text = $0["text"] as? String else { return nil }
        return AgendaItem(id: id, text: text, state: $0["state"] as? String ?? "pending")
      }
    case "coach.suggestion":
      if let row = message["suggestion"] as? [String: Any] { suggest(row) }
    case "coach.history":
      if say == nil, let row = (message["suggestions"] as? [[String: Any]])?.last { suggest(row) }
    case "coach.partial":
      draftLine = string("phrasing").isEmpty ? string("headline") : string("phrasing")
    case "pulse.update":
      if let row = message["pulse"] as? [String: Any] { read(row) }
    case "ask.state":
      let kind = string("kind")
      switch string("phase") {
      case "started":
        asking = kind
        note = nil
        draftLine = kind == "suggest" ? string("preview") : ""
      default:
        if asking == kind { asking = nil }
        draftLine = ""
        if string("phase") == "failed" || message["empty"] as? Bool == true { note = string("body") }
      }
    case "feature.state":
      if let flags = message["features"] as? [String: Any] {
        coach = flags["coach"] as? Bool ?? coach
        factcheck = flags["factcheck"] as? Bool ?? factcheck
      }
    default: break
    }
  }

  private func date(_ value: Any?) -> Date? {
    if let ms = value as? Double { return Date(timeIntervalSince1970: ms / 1000) }
    return (value as? String).flatMap { Date(iso: $0) }
  }

  private func addLine(_ row: [String: Any]) {
    guard let id = row["id"] as? String, let text = row["text"] as? String else { return }
    let at = (date(row["timestamp"]) ?? .now).timeIntervalSince1970 * 1000
    let line = Segment(
      id: id, text: text, timestamp: at, label: row["label"] as? String ?? "",
      source: row["source"] as? String ?? "meeting")
    if let i = segments.lastIndex(where: { $0.id == id }) {
      segments[i] = line
    } else {
      let i = segments.lastIndex { $0.timestamp <= at }.map { $0 + 1 } ?? 0
      segments.insert(line, at: i)
    }
  }

  private func addCard(_ row: [String: Any]) {
    guard let id = row["id"] as? String else { return }
    let old = cards.firstIndex { $0.id == id }
    var card = LiveCard(
      id: id, type: row["type"] as? String ?? "", title: row["title"] as? String ?? "",
      state: row["state"] as? String ?? "suggested")
    card.detail =
      (row["attention"] as? [String: Any])?["why"] as? String ?? row["description"] as? String ?? ""
    if let result = row["result"] as? [String: Any] { card.body = Self.answer(result) }
    if let at = date(row["completedAt"]) { card.at = at }
    if let old {
      card.at = cards[old].at
      if card.body.isEmpty { card.body = cards[old].body }
      cards[old] = card
    } else {
      cards.append(card)
    }
  }

  private func suggest(_ row: [String: Any]) {
    guard let id = row["id"] as? String, id != dismissed else { return }
    let phrasing = row["phrasing"] as? String ?? ""
    draftLine = ""
    say = Say(
      id: id, line: phrasing.isEmpty ? row["headline"] as? String ?? "" : phrasing,
      why: row["why"] as? String ?? "", asked: row["asked"] as? Bool == true,
      expires: date(row["expiresAt"]) ?? .distantFuture)
  }

  private func read(_ row: [String: Any]) {
    func items(_ key: String) -> [Pulse.Item] {
      (row[key] as? [[String: Any]] ?? []).compactMap {
        guard let text = $0["text"] as? String, !text.isEmpty else { return nil }
        return .init(text: text, why: $0["why"] as? String ?? "")
      }
    }
    let mode = row["mode"] as? String ?? "pulse"
    pulse = Pulse(
      id: row["id"] as? String ?? UUID().uuidString, mode: mode,
      status: row["status"] as? String ?? "", read: row["read"] as? String ?? "",
      items: mode == "missed" ? items("missed") : items("escalations") + items("closeOut"),
      asked: ["manual", "check-in", "missed"].contains(row["trigger"] as? String ?? ""))
  }

  /// The Markdown artifact when there is one. HTML stays in the workspace.
  static func answer(_ result: [String: Any]) -> String {
    let parts = (result["artifacts"] as? [[String: Any]] ?? [])
      .filter { ["markdown", "text"].contains($0["type"] as? String) }
      .compactMap { $0["content"] as? String }.filter { !$0.isEmpty }
    if !parts.isEmpty { return parts.joined(separator: "\n\n") }
    return result["summary"] as? String ?? result["error"] as? String ?? ""
  }

  func dismissSay() {
    dismissed = say?.id
    say = nil
  }
  func dismissPulse() { pulse = nil }
  func dismissNote() { note = nil }

  // MARK: Requests

  func send(_ message: [String: Any]) {
    let text = (try? JSONSerialization.data(withJSONObject: message)).map { String(decoding: $0, as: UTF8.self) }
    Task {
      do {
        guard let socket, let text else { throw URLError(.networkConnectionLost) }
        try await socket.send(.string(text))
      } catch {
        self.asking = nil
        self.note = "The mini didn’t get that. Try again."
      }
    }
  }
  func suggestLine() {
    asking = "suggest"
    send(["type": "coach.ask"])
  }
  func ask(_ kind: String) {
    asking = kind == "closeout" ? "wrapup" : kind
    send(["type": "pulse.request", "kind": kind])
  }
  func setPaused(_ on: Bool) { send(["type": on ? "session.pause" : "session.resume"]) }
  func toggle(_ feature: String, _ on: Bool) {
    send(["type": "feature.toggle", "feature": feature, "enabled": on])
  }
  func run(_ type: String, _ prompt: String = "") {
    var message: [String: Any] = ["type": "action.trigger", "actionType": type]
    if !prompt.isEmpty { message["prompt"] = prompt }
    send(message)
  }
  func decide(_ card: LiveCard, _ choice: String) {
    if choice != "approve", let i = cards.firstIndex(where: { $0.id == card.id }) {
      cards.remove(at: i)
    }
    send(["type": "action." + choice, "actionId": card.id])
  }
}
