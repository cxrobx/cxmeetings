import SwiftUI

/// The mini's own settings. They outlive the screen, so leaving it early never
/// drops a change or puts two in the wrong order.
@Observable @MainActor
final class Preferences {
  struct Values: Decodable, Equatable {
    struct Monitors: Decodable, Equatable {
      var coach: Bool
      var factcheck: Bool
    }
    var evalCadenceMs: Double
    var suggestionTtlMs: Double
    var monitorDefaults: Monitors
    var summaryAutoWrite: Bool
    var matchVaultAppearance: Bool
  }

  private(set) var values: Values?
  private(set) var vault = true
  private(set) var failed = false
  var problem: String?
  /// What the mini last said.
  @ObservationIgnored private var confirmed: Values?
  @ObservationIgnored private var queue: Task<Void, Never>?
  @ObservationIgnored private var pending = 0
  @ObservationIgnored private var unsure = false
  /// Counts changes and reads, so an answer from before the last one is dropped.
  @ObservationIgnored private var turn = 0
  @ObservationIgnored private unowned let desk: Desk

  init(desk: Desk) { self.desk = desk }

  private struct Reply: Decodable {
    let settings: Values
    var vaultReady: Bool?
  }
  private struct Kept: Decodable { let applied: Values }

  func load() async {
    failed = false
    // Changes on their way go first. What the mini says before them is already old.
    while pending > 0 { await queue?.value }
    _ = await read()
  }

  private func read() async -> Bool {
    turn += 1
    let mine = turn
    do {
      let reply: Reply = try await desk.get("desk/settings")
      // A newer change ends with its own answer.
      guard mine == turn else { return true }
      values = reply.settings
      confirmed = reply.settings
      unsure = false
      vault = reply.vaultReady ?? true
      return true
    } catch {
      if mine == turn { failed = !Task.isCancelled }
      return false
    }
  }

  /// The switch moves at once. Changes reach the mini one by one, in order, and
  /// the screen ends on what the mini says it kept.
  func save<T: Equatable>(_ field: WritableKeyPath<Values, T>, _ value: T, _ body: [String: Any]) {
    guard let before = values?[keyPath: field], before != value else { return }
    values?[keyPath: field] = value
    problem = nil
    turn += 1
    pending += 1
    let earlier = queue
    queue = Task {
      await earlier?.value
      do {
        let kept: Kept = try await desk.post("desk/settings", body)
        confirmed = kept.applied
        if body["matchVaultAppearance"] != nil { await desk.loadLook() }
      } catch {
        unsure = true
      }
      pending -= 1
      guard pending == 0 else { return }
      // Only an answer may have been lost, so the mini gets asked. Until it has
      // said, a change made meanwhile must not cover up the one that failed.
      let wanted = values
      if unsure {
        if await !read(), pending == 0 { values = confirmed }
        if pending == 0, values != wanted { problem = Desk.unsaved }
      } else if let confirmed {
        values = confirmed
      }
    }
  }
}

/// How the mini behaves on every call, and what this iPhone adds to it.
struct SettingsView: View {
  let desk: Desk
  let open: (Screen) -> Void
  let simple: () -> Void
  @State private var alerts = UserDefaults.standard.bool(forKey: "deadlineAlerts")
  @State private var calendar = PhoneCalendar.allowed
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scene
  private typealias Values = Preferences.Values
  private var mine: Preferences { desk.preferences }

  var body: some View {
    Form {
      if let problem = mine.problem {
        Text(problem).foregroundStyle(palette.current).listRowBackground(palette.card)
      }
      if mine.values != nil { mini } else if mine.failed {
        Section {
          Text("The mini isn’t answering, so its settings can’t load.").foregroundStyle(palette.secondary)
          Button("Try again") { Task { await mine.load() } }
        }.listRowBackground(palette.card)
      } else {
        Section { ProgressView().frame(maxWidth: .infinity) }.listRowBackground(palette.card)
      }
      Section {
        Toggle("Remind me 5 minutes before the end", isOn: $alerts)
        Toggle("Calls from this iPhone’s calendar", isOn: Binding(
          get: { calendar },
          set: { on in
            // iOS keeps the switch itself in its own Settings app.
            if on, !PhoneCalendar.asked { Task { await useCalendar() } } else { openSettings() }
          }))
      } header: {
        header("This iPhone")
      } footer: {
        footer("Calendar access is changed in iPhone Settings.")
      }
      .listRowBackground(palette.card)
      Section {
        fact("Mini", desk.offline == nil ? (desk.capture.idle ? "Ready" : "On a call") : "Not answering")
        if let account = desk.capture.account { fact("Joins calls as", account) }
        if let sync = desk.capture.sync, !sync.isEmpty { fact("History", sync) }
        fact("App", Self.version)
      } header: {
        header("Connection")
      }
      .listRowBackground(palette.card)
      Section {
        row("Open the Mac dashboard", "macwindow") { open(.workspace(nil)) }
        row("Transcript only, no AI", "text.alignleft", action: simple).disabled(!desk.capture.idle)
      } footer: {
        footer("The dashboard has Stage view, publishing and evidence. Transcript only records the words and sends nothing to Claude.")
      }
      .listRowBackground(palette.card)
    }
    .font(.reading).foregroundStyle(palette.text).tint(palette.accent)
    .scrollContentBackground(.hidden).scrollEdgeEffectStyle(.soft, for: .top)
    .contentMargins(.top, 8, for: .scrollContent)
    .frame(maxWidth: 820).frame(maxWidth: .infinity)
    .background(palette.background.ignoresSafeArea())
    .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
    .task { await mine.load() }
    .onChange(of: desk.current) { _, now in
      if now { Task { await mine.load() } }
    }
    .onDisappear { mine.problem = nil }
    .onChange(of: scene) { _, now in
      if now == .active { calendar = PhoneCalendar.allowed }
    }
    .onChange(of: alerts) { _, on in
      if on {
        Task {
          alerts = await LiveStatus.shared.authorize()
          if !alerts { mine.problem = "Turn on notifications for CXMeetings in iPhone Settings." }
        }
      } else {
        UserDefaults.standard.set(false, forKey: "deadlineAlerts")
      }
    }
  }

  // MARK: Parts

  @ViewBuilder private var mini: some View {
    Section {
      Toggle("Coach", isOn: flag(\.monitorDefaults.coach) { ["monitorDefaults": ["coach": $0]] })
      Toggle("Fact-check", isOn: flag(\.monitorDefaults.factcheck) { ["monitorDefaults": ["factcheck": $0]] })
    } header: {
      header("On when a call starts")
    } footer: {
      footer("Fact-check looks things up on the web while people talk, so it uses more of your Claude plan.")
    }
    .listRowBackground(palette.card)
    Section {
      choice("Look for ideas every", [10_000, 15_000, 30_000, 60_000], \.evalCadenceMs, "evalCadenceMs")
      choice("Keep a suggestion for", [30_000, 60_000, 120_000, 300_000], \.suggestionTtlMs, "suggestionTtlMs")
    } header: {
      header("Pace")
    }
    .listRowBackground(palette.card)
    Section {
      Toggle("File notes in Obsidian", isOn: flag(\.summaryAutoWrite) { ["summaryAutoWrite": $0] })
      Toggle("Match Obsidian’s colors", isOn: flag(\.matchVaultAppearance) { ["matchVaultAppearance": $0] })
    } header: {
      header("Obsidian")
    } footer: {
      if !mine.vault { footer("The mini can’t reach the vault right now. Notes stay with the meeting.") }
    }
    .listRowBackground(palette.card)
  }

  private func header(_ text: String) -> some View { Caption(text).textCase(nil) }
  private func footer(_ text: String) -> some View {
    Text(text).font(.small).foregroundStyle(palette.faint)
  }
  private func fact(_ name: String, _ value: String) -> some View {
    LabeledContent(name) {
      Text(value).font(.small).foregroundStyle(palette.secondary).textSelection(.enabled)
    }
  }
  private func row(_ name: String, _ icon: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack {
        Label(name, systemImage: icon).foregroundStyle(palette.text)
        Spacer()
        Image(systemName: "chevron.right").font(.small).foregroundStyle(palette.faint)
      }
    }
  }

  private func choice(
    _ name: String, _ options: [Double], _ field: WritableKeyPath<Values, Double>, _ key: String
  ) -> some View {
    let now = mine.values?[keyPath: field] ?? 0
    // A value set on the Mac may not be one of these.
    let all = options.contains(now) ? options : (options + [now]).sorted()
    return LabeledContent(name) {
      Menu {
        Picker(name, selection: Binding(get: { now }, set: { mine.save(field, $0, [key: $0]) })) {
          ForEach(all, id: \.self) { Text(Self.time($0)).tag($0) }
        }
      } label: {
        HStack(spacing: 6) {
          Text(Self.time(now)).font(.reading)
          Image(systemName: "chevron.up.chevron.down").font(.tiny)
        }
        .foregroundStyle(palette.secondary).frame(minWidth: 44, minHeight: 44, alignment: .trailing)
        .contentShape(.rect).padding(.vertical, -6)
      }
      .accessibilityLabel(name).accessibilityValue(Self.time(now))
    }
  }

  private func flag(_ field: WritableKeyPath<Values, Bool>, _ body: @escaping (Bool) -> [String: Any])
    -> Binding<Bool>
  {
    Binding(
      get: { mine.values?[keyPath: field] ?? false },
      set: { mine.save(field, $0, body($0)) })
  }

  private static func time(_ ms: Double) -> String {
    let seconds = Int((ms / 1000).rounded())
    return seconds % 60 == 0 ? "\(seconds / 60) min" : "\(seconds) sec"
  }
  private static var version: String {
    let info = Bundle.main.infoDictionary
    return "\(info?["CFBundleShortVersionString"] ?? "") (\(info?["CFBundleVersion"] ?? ""))"
  }

  // MARK: Work

  private func useCalendar() async {
    calendar = await PhoneCalendar.allow()
    desk.phone = PhoneCalendar.upcoming()
  }
  private func openSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
  }
}
