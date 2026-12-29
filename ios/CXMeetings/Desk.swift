import Foundation
import Observation

// What the mini sends the native screens. Every field a future server might
// drop is optional, so an older or newer mini never blanks the home screen.
struct Person: Codable, Hashable {
  var name: String?
  var email: String?
  var label: String {
    if let name, !name.isEmpty { return name }
    return email.map { String($0.prefix(while: { $0 != "@" })) } ?? ""
  }
}

struct Invite: Codable {
  var eventUid: String?
  var title: String
  var description: String?
  var meetLink: String?
  var startsAt: String
  var endsAt: String?
  var organizerName: String?
  var organizerEmail: String?
  var attendees: [Person]?
}

struct Source: Codable, Hashable {
  var title: String
  var url: String
}

struct StagedPrep: Codable {
  let id: String
  var createdAt: String?
  let title: String
  var eventUid: String?
  var startsAt: String?
  var endsAt: String?
  var attendees: [Person]?
  var agenda: [String]?
  var goals: String?
  var projects: [String]?
  var contextPaths: [String]?
  var brief: String?
  var sources: [Source]?
}

struct Promised: Codable, Identifiable, Equatable {
  let id: String
  let text: String
  let meeting: String
  let title: String
  let at: Double
}

struct HomePage: Codable {
  var upcoming: [Invite] = []
  var preps: [StagedPrep] = []
  var promises: [Promised] = []
}

/// One call on the home screen, whichever calendar or prep it came from.
struct Call: Identifiable {
  var id: String
  var title: String
  var start: Date?
  var end: Date?
  var people: [Person] = []
  var code: String?
  var invite: Invite?
  var prep: StagedPrep?

  var agenda: [String] { prep?.agenda ?? [] }

  static func merge(_ page: HomePage, phone: [Invite], now: Date = .now) -> [Call] {
    var calls = [Call]()
    for invite in page.upcoming + phone {
      let code = invite.meetLink.flatMap { Setup(link: $0).code }
      let start = Date(iso: invite.startsAt)
      // The same invite is often in CXMail and on the phone.
      if calls.contains(where: {
        ($0.code != nil && $0.code == code && $0.start == start)
          || ($0.title == invite.title && $0.start == start)
      }) { continue }
      calls.append(
        Call(
          id: invite.eventUid ?? invite.title + invite.startsAt, title: invite.title, start: start,
          end: invite.endsAt.flatMap { Date(iso: $0) }, people: invite.attendees ?? [], code: code,
          invite: invite))
    }
    for prep in page.preps {
      let start = prep.startsAt.flatMap { Date(iso: $0) }
      if let i = calls.firstIndex(where: {
        (prep.eventUid != nil && $0.invite?.eventUid == prep.eventUid)
          || (start != nil && $0.start == start && $0.title == prep.title)
      }) {
        calls[i].prep = prep
        if calls[i].people.isEmpty { calls[i].people = prep.attendees ?? [] }
      } else {
        calls.append(
          Call(
            id: prep.id, title: prep.title, start: start,
            end: prep.endsAt.flatMap { Date(iso: $0) }, people: prep.attendees ?? [], prep: prep))
      }
    }
    return calls.filter { ($0.end ?? $0.start?.addingTimeInterval(3600) ?? .distantFuture) > now }
      .sorted { ($0.start ?? .distantFuture) < ($1.start ?? .distantFuture) }
  }
}

/// Everything the desktop's start form holds.
struct Draft: Identifiable {
  let id = UUID()
  var link = ""
  var title = ""
  var attendees = ""
  var agenda = [Line]()
  var goals = ""
  var projects = [String]()
  var paths = Set<String>()
  var minutes = 60
  var share = false
  var files = [File]()
  var brief = ""
  var sources = [Source]()
  var invite: Invite?
  var prepID: String?
  var ends: String?

  struct Line: Identifiable, Equatable {
    let id = UUID()
    var text: String
  }
  struct File: Identifiable {
    let id = UUID()
    let name: String
    let content: String
  }

  init(link: String = "") { self.link = link }
  init(_ call: Call) {
    link = call.code ?? ""
    title = call.title
    attendees = call.people.map(\.label).filter { !$0.isEmpty }.joined(separator: ", ")
    invite = call.invite
    ends = call.invite?.endsAt ?? call.prep?.endsAt
    if let end = call.end {
      let left = max(end.timeIntervalSinceNow / 60, 1) + 10
      minutes = Self.limits.first { Double($0) >= left } ?? 120
    }
    guard let prep = call.prep else { return }
    prepID = prep.id
    agenda = (prep.agenda ?? []).map { Line(text: $0) }
    goals = prep.goals ?? ""
    projects = prep.projects ?? []
    paths = Set(prep.contextPaths ?? [])
    brief = prep.brief ?? ""
    sources = prep.sources ?? []
  }

  static let limits = [2, 15, 30, 60, 90, 120]
  var code: String? { Setup(link: link).code }
  var meet: URL? { Setup(link: link).url }

  /// Built only after the person confirms that participants were informed.
  var confirmed: [String: Any]? {
    guard let code else { return nil }
    var body: [String: Any] = [
      "code": code, "title": title, "attendees": attendees,
      "agenda": agenda.map(\.text).filter { !$0.isEmpty }.joined(separator: "\n"),
      "goals": goals, "projectNames": projects, "contextPaths": Array(paths),
      "minutes": minutes, "shareLocal": share, "informed": true, "desktop": true,
      "documents": files.map { ["name": $0.name, "content": $0.content] },
    ]
    if let ends { body["endsAt"] = ends }
    if prepID != nil || !brief.isEmpty {
      var prep: [String: Any] = [
        "brief": brief, "sources": sources.map { ["title": $0.title, "url": $0.url] },
      ]
      if let prepID { prep["prepId"] = prepID }
      body["prep"] = prep
    }
    return body
  }
}

/// The desktop lane's state on the mini.
struct Capture: Decodable, Equatable {
  var phase = "idle"
  var account: String?
  var id: String?
  var sessionId: String?
  var message: String?
  var ends: Double?
  var paused: Bool?
  var tracks: Int?
  var heard: Bool?
  var desktop: Bool?
  var sync: String?
  var idle: Bool { phase == "idle" }
}

@Observable @MainActor
final class Desk {
  let mini = Mini()
  var capture = Capture()
  var page = HomePage()
  var phone = [Invite]()
  var meetings = [Meeting]()
  /// The mini has said what is coming up. Until then an empty page isn't a free day.
  var loaded = false
  /// The last try got everything. Otherwise the next check asks again.
  private(set) var current = false
  var offline: String?
  var error: String?
  var palette: Palette
  /// The call opened in Meet, waiting for the person to come back and start.
  var armed: Draft?
  var starting = false
  /// The meeting that just ended, for the notes screen.
  var ended: String?
  let live = LiveFeed()
  /// His own ticks, kept over the mini's copy until a newer copy agrees. Home and
  /// every meeting read them here, so they never disagree.
  private(set) var marks = [String: Bool]()
  @ObservationIgnored private var sending = Set<String>()
  /// Counts taps on a line. Done, reopened and done again is a new tap, not the first one.
  @ObservationIgnored private var taps = [String: Int]()
  @ObservationIgnored private var talks = [String: Talk]()
  @ObservationIgnored private var asks = 0
  @ObservationIgnored private(set) lazy var preferences = Preferences(desk: self)

  private static let look = "appearance"
  init() {
    palette = Palette()
    if let data = UserDefaults.standard.data(forKey: Self.look),
      let look = try? JSONDecoder().decode(Appearance.self, from: data)
    {
      palette = Palette(look)
    }
  }

  var calls: [Call] { Call.merge(page, phone: phone) }

  func get<T: Decodable>(_ path: String) async throws -> T {
    try JSONDecoder().decode(T.self, from: await mini.send(path, body: nil))
  }

  func post<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
    try JSONDecoder().decode(T.self, from: await mini.send(path, body: body))
  }

  func loadLook() async {
    guard let data = try? await mini.send("appearance", body: nil),
      let look = try? JSONDecoder().decode(Appearance.self, from: data)
    else { return }
    UserDefaults.standard.set(data, forKey: Self.look)
    let next = Palette(look)
    if next != palette { palette = next }
  }

  /// What is still open, without the lines he just ticked.
  var promises: [Promised] { page.promises.filter { marks[$0.id] != true } }

  /// One thread per meeting. It outlives its sheet, so a question that didn't
  /// get through is still there when the sheet opens again.
  func talk(_ session: String) -> Talk {
    if let talk = talks[session] { return talk }
    let talk = Talk(mini: mini, session: session)
    talks[session] = talk
    return talk
  }

  func loadHome() async {
    async let past: [Meeting] = get("library")
    async let home = readHome()
    let rows = try? await past
    let next = await home
    if let rows { meetings = rows }
    phone = PhoneCalendar.upcoming()
    loaded = loaded || next
    current = rows != nil && next
  }

  /// Only the newest answer counts. An older one may have left before a tick.
  private func readHome() async -> Bool {
    asks += 1
    let mine = asks
    guard let next: HomePage = try? await get("home"), mine == asks else { return false }
    page = next
    return true
  }

  /// Returns after one check. The app calls it on a timer while on screen.
  func check() async {
    let before = capture
    do {
      // Right after a call, the desktop lane still holds the reason it ended.
      var next = Capture(phase: "idle", desktop: true)
      if before.idle { next = try await get("status") }
      if next.desktop == true { next = try await get("desk/duo/status") }
      offline = nil
      capture = next
    } catch {
      if Task.isCancelled { return }
      // Whatever is on screen may be old by the time the mini answers again.
      current = false
      offline =
        (error as? ConnectionError)?.localizedDescription ?? "Can’t reach the mini. Check Tailscale."
      return
    }
    if capture.sessionId != nil { ended = capture.sessionId }
    if capture.phase == "live" {
      armed = nil
      live.open()
    }
    await LiveStatus.shared.update([
      "phase": capture.phase, "id": capture.id ?? "", "ends": capture.ends ?? 0,
      "paused": capture.paused == true,
    ])
    if !before.idle && capture.idle {
      live.close()
      // The mini says why it never got in, or why it left early.
      if let why = capture.message, why != "Stopped." { error = why }
      await loadHome()
    }
  }

  func start(_ draft: Draft) async {
    guard !starting, capture.idle, let body = draft.confirmed else { return }
    starting = true
    defer { starting = false }
    ended = nil
    do {
      _ = try await mini.send("desktop/start", body: body)
      await check()
    } catch {
      self.error = "Couldn’t confirm the start. Check the mini before you retry."
    }
  }

  func stop() async {
    guard let id = capture.id else { return }
    do {
      _ = try await mini.send("desktop/stop", body: ["id": id])
      await check()
    } catch {
      self.error = "Stop wasn’t confirmed. Check the participant list in Meet, then try again."
    }
  }

  static let unsaved = "Couldn’t save that on the mini. Try again."

  /// A tick turns at once. Quick taps on one line reach the mini in order, so the
  /// last one wins wherever it was made. False when it didn't get through.
  func tick(_ id: String, _ done: Bool) async -> Bool {
    marks[id] = done
    taps[id, default: 0] += 1
    guard sending.insert(id).inserted else { return true }
    var kept: Bool?
    while let next = marks[id], next != kept {
      let tap = taps[id]
      do {
        _ = try await mini.send("promise", body: ["id": id, "done": next])
        kept = next
      } catch {
        // Tapped again while it was on its way. The newer tap still has to go.
        if taps[id] != tap {
          kept = nil
          continue
        }
        // Only the answer may have been lost, so the mini gets asked, not guessed.
        sending.remove(id)
        marks[id] = nil
        current = false
        return false
      }
    }
    // Before the next wait, so a tap from now on sends itself.
    sending.remove(id)
    _ = await readHome()
    return true
  }

  /// The mini's copy of these lines arrived. Ticks it agrees with are done.
  func settle(_ steps: [Step]) {
    for step in steps where marks[step.id] == step.done && !sending.contains(step.id) {
      marks[step.id] = nil
    }
  }
}

extension Date {
  init?(iso: String) {
    let parser = ISO8601DateFormatter()
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = parser.date(from: iso) {
      self = date
      return
    }
    parser.formatOptions = [.withInternetDateTime]
    guard let date = parser.date(from: iso) else { return nil }
    self = date
  }
}
