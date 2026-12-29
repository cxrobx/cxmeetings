import SwiftUI

struct Spread: Equatable, Encodable {
  let left: CGFloat
  let gap: CGFloat
  static func resolve(size: CGSize, fold: CGRect?) -> Spread? {
    guard size.width >= 650, size.height >= 400 else { return nil }
    if let fold, fold.height > fold.width, fold.minX >= 280, size.width - fold.maxX >= 280 {
      return Spread(left: fold.minX, gap: max(1, fold.width))
    }
    // The Mac dashboard uses a 260-point transcript until its narrow breakpoint.
    return Spread(left: min(260, floor(size.width * 0.36)), gap: 0)
  }
  static func layout(_ proxy: GeometryProxy) -> Spread? {
    if #available(iOS 27.1, *) {
      return resolve(size: proxy.size, fold: proxy.reservedRegions(kind: .division).first?.frame)
    }
    return resolve(size: proxy.size, fold: nil)
  }
}

enum Screen: Hashable {
  case library, settings
  case meeting(String, pane: MeetingView.Pane = .notes)
  /// A past meeting, or the live one, in the Mac dashboard.
  case workspace(String?)
}

@main struct CXMeetingsApp: App {
  @State private var store: Store = {
    #if DEBUG && targetEnvironment(simulator)
      if CommandLine.arguments.contains("--fixtures") || NSClassFromString("XCTestCase") != nil {
        return Store(api: Fixtures())
      }
    #endif
    return Store(api: Mini())
  }()
  @State private var desk = Desk()
  @State private var simple = false
  @Environment(\.scenePhase) private var scene
  init() { Typeface.register() }

  private var fixture: Bool {
    #if DEBUG && targetEnvironment(simulator)
      return CommandLine.arguments.contains("--fixtures") || NSClassFromString("XCTestCase") != nil
    #else
      return false
    #endif
  }

  var body: some Scene {
    WindowGroup {
      Group {
        if simple || fixture || store.active != nil {
          VStack(spacing: 0) {
            if !fixture && store.active == nil {
              Button("Back to CXMeetings", systemImage: "chevron.left") { simple = false }
                .font(.small).frame(minHeight: 44)
            }
            Root(store: store)
          }
          .preferredColorScheme(store.light ? .light : .dark)
          .task(id: scene) { await followTranscript() }
        } else {
          Main(desk: desk, simple: $simple)
            .preferredColorScheme(desk.palette.light ? .light : .dark)
            .task(id: scene) {
              // A transcript-only call from an earlier launch may still run.
              guard scene == .active else { return }
              await store.refresh()
            }
        }
      }
      .environment(\.palette, desk.palette)
      .tint(desk.palette.text)
    }
  }

  private func followTranscript() async {
    guard scene == .active else { return }
    await store.refresh(library: true)
    await store.loadAppearance()
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(store.active == nil ? 8 : 1))
      guard !Task.isCancelled else { return }
      await store.refresh()
    }
  }
}

/// Home, then the call. A call replaces home, so there is no way back into a
/// start screen while the mini is recording.
private struct Main: View {
  @Bindable var desk: Desk
  @Binding var simple: Bool
  @State private var path = [Screen]()
  @Environment(\.scenePhase) private var scene
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        switch desk.capture.phase {
        case "idle": HomeView(desk: desk) { path.append($0) }
        case "live": LiveView(desk: desk) { path.append($0) }
        default: JoiningView(desk: desk, title: desk.live.title)
        }
      }
      .transition(.opacity)
      .animation(still ? nil : .easeOut(duration: 0.25), value: desk.capture.phase)
      .navigationBarTitleDisplayMode(.inline)
      .navigationDestination(for: Screen.self) { screen in
        switch screen {
        case .library: LibraryView(desk: desk) { path.append($0) }
        case .settings:
          SettingsView(desk: desk, open: { path.append($0) }, simple: { simple = true })
        case .meeting(let id, let pane):
          MeetingView(id: id, pane: pane, desk: desk) { path.append($0) }
        case .workspace(let id): DesktopWorkspace(session: id, simple: $simple)
        }
      }
    }
    .overlay {
      // Names and transcripts stay out of the app switcher.
      if scene != .active {
        desk.palette.background.ignoresSafeArea().overlay {
          Image("MeetingsMark").resizable().scaledToFit().frame(width: 60)
        }
      }
    }
    .alert(
      "CXMeetings",
      isPresented: Binding(get: { desk.error != nil }, set: { if !$0 { desk.error = nil } })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(desk.error ?? "")
    }
    .onChange(of: desk.capture.phase) { before, now in
      if before == "idle" { path = [] }
      // Land on the notes of the call that just ended.
      if now == "idle", let id = desk.ended {
        path = [.meeting(id)]
        desk.ended = nil
      }
    }
    .task(id: scene == .background) {
      guard scene != .background else {
        desk.live.sleep()
        return
      }
      await desk.check()
      if desk.capture.phase == "live" { desk.live.open() }
      await desk.loadLook()
      await desk.loadHome()
      var turns = 0
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(desk.capture.idle ? 6 : 1.5))
        guard !Task.isCancelled else { return }
        await desk.check()
        turns += 1
        if desk.capture.idle && desk.offline == nil && (turns % 10 == 0 || !desk.current) {
          await desk.loadHome()
        }
      }
    }
  }
}

struct Root: View {
  @Bindable var store: Store
  @Environment(\.scenePhase) var scene
  @State private var confirmation: Decision?
  @State private var reloadID = UUID()

  private var background: Color {
    if store.theme == nil, let value = store.appearance?.tokens["bg-primary"] {
      let rgb = value.split(separator: " ").compactMap { Double($0) }
      if rgb.count == 3 { return Color(red: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255) }
    }
    return store.light ? Color(red: 0.97, green: 0.97, blue: 0.96) : Color(white: 0.10)
  }

  var body: some View {
    GeometryReader { geometry in
      Dashboard(store: store, spread: Spread.layout(geometry), confirmation: $confirmation)
        .id(reloadID)
        .overlay {
          if scene != .active {
            background.ignoresSafeArea().overlay {
              Image("MeetingsMark").resizable().scaledToFit().frame(width: 60)
            }
          }
        }
    }
    .background(background.ignoresSafeArea())
    .alert(item: $confirmation) { decision in
      Alert(
        title: Text(decision.title), message: Text(decision.message),
        primaryButton: decision.approve { Task { await decision.perform(store) } },
        secondaryButton: .cancel())
    }
    .alert(
      "CXMeetings",
      isPresented: Binding(
        get: { store.error != nil }, set: { if !$0 { store.error = nil } })
    ) {
      if store.displayFailed {
        Button("Reload") {
          store.displayFailed = false
          reloadID = UUID()
        }
      }
      Button("OK", role: .cancel) {}
    } message: {
      Text(store.error ?? "")
    }
  }
}

// The dashboard can request an action. The native side checks the meeting
// again when the user accepts, even after the app was backgrounded.
enum Decision: Identifiable {
  case start(Setup)
  case stop(String)
  case clear(String)
  case coach(String, CoachAction, String)
  var id: String { title }
  var title: String {
    switch self {
    case .start: "Join on the mini?"
    case .stop: "Stop transcription and leave on the mini?"
    case .clear: "Clear the unsaved transcript?"
    case .coach: "Use the desktop coach?"
    }
  }
  var message: String {
    switch self {
    case .start(let draft):
      "The mini will join \(draft.code ?? "") muted for up to \(draft.minutes) minutes. Confirm everyone knows the call will be transcribed."
        + (draft.save ? " The transcript will be saved." : "")
    case .stop: "Your Duo will stay in Google Meet."
    case .clear: "This removes the temporary result on the Mac mini."
    case .coach: "This sends meeting text to Claude through your subscription. No audio is sent."
    }
  }
  func approve(_ action: @escaping () -> Void) -> Alert.Button {
    switch self {
    case .start: .default(Text("Participants informed — Start"), action: action)
    case .stop: .destructive(Text("Stop and leave"), action: action)
    case .clear: .destructive(Text("Clear transcript"), action: action)
    case .coach(_, let kind, _): .default(Text(kind.name), action: action)
    }
  }
  @MainActor func perform(_ store: Store) async {
    switch self {
    case .start(var draft):
      guard store.online, store.active == nil, store.selected == nil, draft.code != nil else {
        return
      }
      draft.informed = true
      store.draft = draft
      await store.control("start")
    case .stop(let id):
      if store.active?.id == id { await store.control("stop") }
    case .clear(let id):
      if store.active?.id == id && store.active?.ended == true { await store.control("clear") }
    case .coach(let id, let kind, let text):
      if let item = store.active ?? store.selected, item.id == id, store.online, item.words > 0 {
        await store.ask(kind, about: item, text: text)
      }
    }
  }
}
