import SwiftUI
import UniformTypeIdentifiers

/// Everything the desktop's start form takes, in a sheet.
struct SetupView: View {
  let desk: Desk
  @State var draft: Draft
  @State private var consent: Draft?
  @State private var projects = [String]()
  @State private var contexts = [Context]()
  @State private var standing = [String]()
  @State private var picking = false
  @State private var choosing = false
  @State private var showBrief = false
  @State private var working: Task<Void, Never>?
  @State private var progress = ""
  @State private var problem: String?
  @State private var changed = false
  @State private var leaving = false
  @FocusState private var focus: Draft.Line.ID?
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.palette) private var palette

  struct Context: Decodable, Identifiable {
    let path: String
    let label: String
    var fileCount: Int?
    var id: String { path }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 26) {
          meet
          VStack(alignment: .leading, spacing: 12) {
            field("Title", text: $draft.title)
            field("Who’s on it", text: $draft.attendees)
          }
          agenda
          goals
          context
          limits
          if let problem {
            Text(problem).font(.small).foregroundStyle(palette.accent)
          }
        }
        .padding(20).column(680)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(palette.background)
      .floor { actions }
      .scrollEdgeEffectStyle(.soft, for: .top)
      .navigationTitle(draft.title.isEmpty ? "New call" : draft.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") {
            if changed { leaving = true } else { dismiss() }
          }
        }
      }
      .navigationDestination(isPresented: $showBrief) {
        ScrollView { Markdown(draft.brief).padding(20).column(680) }
          .background(palette.background)
          .navigationTitle("Brief").navigationBarTitleDisplayMode(.inline)
      }
    }
    .interactiveDismissDisabled(changed)
    .confirmationDialog("Discard this prep?", isPresented: $leaving, titleVisibility: .visible) {
      Button("Discard", role: .destructive) { dismiss() }
    }
    .consent($consent) { value in
      Task {
        await desk.start(value)
        if desk.capture.idle == false { dismiss() }
      }
    }
    .fileImporter(
      isPresented: $choosing,
      allowedContentTypes: [.plainText, .json, .yaml, UTType(filenameExtension: "md") ?? .plainText],
      allowsMultipleSelection: true, onCompletion: addFiles)
    .task { await load() }
    .onDisappear { working?.cancel() }
    .onChange(of: draft.title + draft.attendees + draft.goals) { changed = true }
    .onChange(of: draft.agenda) { changed = true }
  }

  // MARK: Sections

  private var meet: some View {
    VStack(alignment: .leading, spacing: 8) {
      Caption("Google Meet")
      TextField("Link or code", text: $draft.link)
        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
        .modifier(Field()).accessibilityIdentifier("setupLink")
      Text("You join first, as \(desk.capture.account ?? "your Google account"). The mini follows.")
        .font(.small).foregroundStyle(palette.secondary)
    }
  }

  private var agenda: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Caption("Agenda")
        Spacer()
        if !draft.brief.isEmpty {
          Button("Read the brief") { showBrief = true }
            .font(.small).foregroundStyle(palette.text).buttonStyle(TapButton(edge: .trailing))
        }
      }
      ForEach($draft.agenda) { $line in
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          TextField("Item", text: $line.text, axis: .vertical).modifier(Field())
            .focused($focus, equals: line.id)
          Button("Remove", systemImage: "minus.circle") {
            draft.agenda.removeAll { $0.id == line.id }
          }
          .labelStyle(.iconOnly).foregroundStyle(palette.faint).buttonStyle(TapButton(edge: .trailing))
        }
      }
      if working != nil {
        HStack(spacing: 12) {
          ProgressView()
          Text(progress).font(.small).foregroundStyle(palette.secondary)
            .contentTransition(.opacity)
          Spacer()
          Button("Stop") {
            working?.cancel()
            working = nil
          }.font(.small).foregroundStyle(palette.text).buttonStyle(TapButton(edge: .trailing))
        }
      } else {
        HStack(spacing: 10) {
          Button("Add item", systemImage: "plus") {
            let line = Draft.Line(text: "")
            draft.agenda.append(line)
            focus = line.id
          }.buttonStyle(GlassButton(compact: true))
          Button(draft.brief.isEmpty ? "Prep this for me" : "Prep again", action: prep)
            .buttonStyle(GlassButton(compact: true))
            .disabled(draft.title.isEmpty && draft.attendees.isEmpty)
        }
      }
    }
  }

  private var goals: some View {
    VStack(alignment: .leading, spacing: 8) {
      Caption("What you want from it")
      TextField("Private to you and the coach", text: $draft.goals, axis: .vertical)
        .lineLimit(2...6).modifier(Field())
      ForEach(standing.filter { !draft.goals.contains($0) }.prefix(2), id: \.self) { goal in
        Button {
          draft.goals += (draft.goals.isEmpty ? "" : "\n") + goal
        } label: {
          Label(goal, systemImage: "plus").font(.small).foregroundStyle(palette.secondary)
            .multilineTextAlignment(.leading).padding(.vertical, 8)
        }.buttonStyle(RowButton())
      }
    }
  }

  private var context: some View {
    VStack(alignment: .leading, spacing: 4) {
      Caption("What the coach can read")
      Menu {
        ForEach(projects, id: \.self) { name in
          Toggle(
            name,
            isOn: Binding(
              get: { draft.projects.contains(name) },
              set: { on in
                if on { draft.projects.append(name) } else { draft.projects.removeAll { $0 == name } }
              }))
        }
      } label: {
        RowLine(
          title: "Projects",
          detail: draft.projects.isEmpty ? "None" : draft.projects.formatted(.list(type: .and)),
          last: "")
      }
      .disabled(projects.isEmpty)
      Rule()
      ForEach(contexts) { item in
        Toggle(
          isOn: Binding(
            get: { draft.paths.contains(item.path) },
            set: { on in
              if on { draft.paths.insert(item.path) } else { draft.paths.remove(item.path) }
            })
        ) {
          Text(item.label).font(.reading).foregroundStyle(palette.text)
        }
        .tint(palette.accent).padding(.vertical, 8)
        Rule()
      }
      ForEach(draft.files) { file in
        HStack {
          Text(file.name).font(.reading).foregroundStyle(palette.text)
          Spacer()
          Button("Remove", systemImage: "minus.circle") {
            draft.files.removeAll { $0.id == file.id }
          }.labelStyle(.iconOnly).foregroundStyle(palette.faint).buttonStyle(TapButton(edge: .trailing))
        }
      }
      Button("Add files from this iPhone", systemImage: "paperclip") { choosing = true }
        .buttonStyle(GlassButton(compact: true)).padding(.top, 8)
        .disabled(draft.files.count >= 10)
    }
  }

  private var limits: some View {
    VStack(alignment: .leading, spacing: 4) {
      Caption("On the mini")
      HStack {
        Text("Leave after").font(.reading).foregroundStyle(palette.text)
        Spacer()
        Picker("Leave after", selection: $draft.minutes) {
          ForEach(Draft.limits, id: \.self) { Text("\($0) min").tag($0) }
        }
        .tint(palette.text)
      }
      .frame(minHeight: 48)
      Rule()
      Toggle(isOn: $draft.share) {
        Text("Share live text with other apps there").font(.reading).foregroundStyle(palette.text)
      }
      .tint(palette.accent).padding(.vertical, 8)
    }
  }

  private var actions: some View {
    HStack(spacing: 10) {
      Button(desk.starting ? "Starting…" : "Join and start") {
        guard let url = draft.meet else { return }
        desk.armed = draft
        openURL(url)
        dismiss()
      }
      .buttonStyle(PrimaryButton())
      Button("I’m on it") { consent = draft }.buttonStyle(GlassButton())
        .accessibilityHint("Starts now, when you have already joined in Meet")
    }
    .disabled(draft.code == nil || desk.starting || !desk.capture.idle)
    .column(680).padding(.horizontal, 20).padding(.vertical, 8)
  }

  private func field(_ label: String, text: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Caption(label)
      TextField(label, text: text).modifier(Field())
    }
  }

  // MARK: Work

  private func load() async {
    struct Projects: Decodable {
      struct Item: Decodable { let name: String }
      let projects: [Item]
    }
    struct Contexts: Decodable { let items: [Context] }
    struct Goals: Decodable { let goals: [String] }
    async let a: Projects = desk.get("desk/projects")
    async let b: Contexts = desk.get("desk/context-sources")
    async let c: Goals = desk.get("desk/coach/standing-goals")
    projects = (try? await a)?.projects.map(\.name) ?? []
    contexts = (try? await b)?.items ?? []
    standing = (try? await c)?.goals ?? []
  }

  private func prep() {
    problem = nil
    progress = "Starting…"
    let request = draft
    working = Task {
      defer { working = nil }
      var body: [String: Any] = [
        "title": request.title, "attendees": request.attendees,
        "notes": request.agenda.map(\.text).joined(separator: "\n"),
      ]
      if let invite = request.invite, let data = try? JSONEncoder().encode(invite) {
        body["meeting"] = try? JSONSerialization.jsonObject(with: data)
      }
      do {
        for try await event in desk.mini.lines("desk/meeting/prep", body: body) {
          switch event["type"] as? String {
          case "progress": progress = event["message"] as? String ?? progress
          case "error": problem = "Prep failed. " + (event["message"] as? String ?? "")
          case "result":
            draft.brief = event["brief"] as? String ?? ""
            draft.sources = (event["sources"] as? [[String: Any]] ?? []).compactMap {
              guard let title = $0["title"] as? String, let url = $0["url"] as? String else {
                return nil
              }
              return Source(title: title, url: url)
            }
            let items = event["agenda"] as? [String] ?? []
            if !items.isEmpty { draft.agenda = items.map { Draft.Line(text: $0) } }
          default: break
          }
        }
      } catch {
        if !Task.isCancelled { problem = "Prep stopped. Check the connection and try again." }
      }
    }
  }

  private func addFiles(_ result: Result<[URL], Error>) {
    guard let urls = try? result.get() else { return }
    for url in urls.prefix(10 - draft.files.count) {
      let open = url.startAccessingSecurityScopedResource()
      defer { if open { url.stopAccessingSecurityScopedResource() } }
      guard
        let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 1_000_000,
        ["md", "txt", "json", "yaml", "yml"].contains(url.pathExtension.lowercased()),
        let text = try? String(contentsOf: url, encoding: .utf8)
      else {
        problem = "Files need to be text, Markdown, JSON or YAML, under 1 MB each."
        continue
      }
      draft.files.append(.init(name: url.lastPathComponent, content: String(text.prefix(8000))))
    }
  }
}

struct Field: ViewModifier {
  @Environment(\.palette) private var palette
  func body(content: Content) -> some View {
    content.font(.reading).foregroundStyle(palette.text)
      .padding(.horizontal, 14).padding(.vertical, 13)
      .background(palette.card, in: .rect(cornerRadius: 12, style: .continuous))
  }
}
