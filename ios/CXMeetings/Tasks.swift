import SwiftUI

/// A task for CXTasks that nobody has filed yet. An empty id means the mini has
/// not seen it, so closing the sheet leaves nothing behind.
struct TaskDraft: Decodable, Identifiable, Equatable {
  var id = ""
  var title: String
  var body = ""
  var priority = 2
  var due = ""
  var state = "draft"
  var taskRef: String?
  var taskId: String?
  /// Another Mac filed it, maybe with other words.
  var elsewhere: Bool?
  var error: String?

  /// What CXTasks takes. The mini would cut the rest off without a word.
  static let titleLimit = 200
  static let bodyLimit = 4000

  /// A long step keeps all its words: the title is its start, the notes have the rest.
  static func about(_ text: String, body: String) -> TaskDraft {
    guard text.utf16.count > titleLimit else { return TaskDraft(title: text, body: body) }
    var title = text.fitting(160)
    if let space = title.lastIndex(of: " ") { title = String(title[..<space]) }
    return TaskDraft(title: title + "…", body: [text, body].filter { !$0.isEmpty }.joined(separator: "\n\n"))
  }

  /// Whether the task says what was typed, spaces aside.
  func says(_ other: TaskDraft) -> Bool {
    func plain(_ text: String) -> [Substring] { text.split(whereSeparator: \.isWhitespace) }
    return plain(title) == plain(other.title) && plain(body) == plain(other.body)
      && due == other.due && priority == other.priority
  }

  /// Where CXTasks opens, when its app is on this phone.
  var link: URL? {
    taskId.flatMap {
      $0.wholeMatch(of: /[a-zA-Z0-9-]{1,80}/) == nil ? nil : URL(string: "cxtasks://task/" + $0)
    }
  }
}

struct TaskCard: View {
  let draft: TaskDraft
  let edit: () -> Void
  let dismiss: () -> Void
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL
  var body: some View {
    Panel {
      VStack(alignment: .leading, spacing: 12) {
        VStack(alignment: .leading, spacing: 4) {
          Text(draft.title).font(.strong).foregroundStyle(palette.text)
          if draft.state != "filed", !draft.due.isEmpty {
            Text("Due " + draft.due).font(.small).foregroundStyle(palette.secondary)
          }
        }
        if draft.state == "filed" {
          HStack {
            Label("Filed as \(draft.taskRef ?? "a task")", systemImage: "checkmark")
              .font(.small).foregroundStyle(palette.done)
            Spacer()
            if let link = draft.link {
              Button("Open") { openURL(link) }.font(.small).foregroundStyle(palette.text)
                .buttonStyle(TapButton(edge: .trailing))
            }
          }
        } else {
          if let error = draft.error {
            Text(error).font(.small).foregroundStyle(palette.current)
          }
          HStack(spacing: 8) {
            Button("Skip", action: dismiss).buttonStyle(GlassButton(compact: true))
            Button("Check and file", action: edit).buttonStyle(PrimaryButton(compact: true))
              .disabled(draft.state == "filing")
          }
        }
      }
    }
  }
}

/// The only way a task leaves the meeting: the person reads it and presses File.
struct TaskSheet: View {
  let desk: Desk
  let session: String
  /// The step it came from. The mini makes one draft for each, however often it is asked.
  var ref = ""
  var why = ""
  let filed: (TaskDraft) -> Void
  @State private var draft: TaskDraft
  @State private var dated: Bool
  @State private var date: Date
  @State private var busy = false
  @State private var problem: String?
  @State private var done = false
  /// Filed by an earlier try, before the newest edits.
  @State private var earlier: TaskDraft?
  @Environment(\.dismiss) private var dismiss
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL

  private static let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
  private let levels = [(0, "Urgent"), (1, "High"), (2, "Normal"), (3, "Low")]

  init(
    desk: Desk, session: String, draft: TaskDraft, ref: String = "", why: String = "",
    filed: @escaping (TaskDraft) -> Void
  ) {
    self.desk = desk
    self.session = session
    self.ref = ref
    self.why = why
    self.filed = filed
    let due = try? Date(draft.due, strategy: Self.day)
    _draft = State(initialValue: draft)
    _dated = State(initialValue: due != nil)
    _date = State(initialValue: due ?? .now.addingTimeInterval(86400))
    _problem = State(initialValue: draft.error)
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 22) {
          VStack(alignment: .leading, spacing: 8) {
            Caption("Task")
            TextField("What needs doing", text: $draft.title, axis: .vertical).lineLimit(1...4)
              .modifier(Field()).accessibilityIdentifier("taskTitle")
          }
          VStack(alignment: .leading, spacing: 8) {
            Caption("Notes")
            TextField("Anything else", text: $draft.body, axis: .vertical)
              .lineLimit(2...8).modifier(Field())
          }
          VStack(alignment: .leading, spacing: 0) {
            Toggle("Due date", isOn: $dated.animation(.easeOut(duration: 0.2)))
              .tint(palette.accent).frame(minHeight: 48)
            if dated {
              DatePicker("Day", selection: $date, displayedComponents: .date).frame(minHeight: 48)
            }
          }
          .font(.reading).foregroundStyle(palette.text)
          VStack(alignment: .leading, spacing: 8) {
            Caption("Priority")
            Picker("Priority", selection: $draft.priority) {
              ForEach(levels, id: \.0) { Text($0.1).tag($0.0) }
            }.pickerStyle(.segmented)
          }
          if let note = long ?? problem {
            Text(note).font(.small).foregroundStyle(palette.current)
          }
          Button(busy ? "Filing…" : "File in CXTasks") { Task { await file() } }
            .buttonStyle(PrimaryButton())
            .disabled(
              busy || long != nil || draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(22).column(620)
        // What is being filed can't change under it.
        .disabled(busy)
      }
      .scrollDismissesKeyboard(.interactively)
      .scrollEdgeEffectStyle(.soft, for: .top)
      .background(palette.background)
      .navigationTitle("New task").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") { dismiss() }.disabled(busy)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .sensoryFeedback(.success, trigger: done)
    .alert(
      "Already filed as \(earlier?.taskRef ?? "a task")",
      isPresented: Binding(get: { earlier != nil }, set: { if !$0 { earlier = nil } }), presenting: earlier
    ) { task in
      if let link = task.link { Button("Open the task") { openURL(link); dismiss() } }
      Button("OK", role: .cancel) { dismiss() }
    } message: { _ in
      Text("CXTasks already had it, so what you see here may not be in it. Check it there.")
    }
  }

  private var long: String? {
    let title = draft.title.utf16.count - TaskDraft.titleLimit
    if title > 0 { return "The task is \(title) characters too long. Move some of it to the notes." }
    let body = draft.body.utf16.count - TaskDraft.bodyLimit
    return body > 0 ? "The notes are \(body) characters too long." : nil
  }

  private func file() async {
    struct Drafted: Decodable { let message: ChatLine }
    struct Filed: Decodable { let draft: TaskDraft }
    busy = true
    problem = nil
    defer { busy = false }
    let query = "?session=" + session
    draft.due = dated ? date.formatted(Self.day) : ""
    do {
      if draft.id.isEmpty {
        let made: Drafted = try await desk.post(
          "desk/present/chat/task/pulse" + query, ["text": draft.title, "why": why, "ref": ref])
        guard let now = made.message.drafts?.first else { throw ConnectionError.unavailable }
        if now.state == "filed" { return finish(now) }
        draft.id = now.id
      }
      let result: Filed = try await desk.post(
        "desk/present/chat/task/file" + query,
        [
          "draftId": draft.id, "title": draft.title, "body": draft.body,
          "priority": draft.priority, "due": draft.due,
        ])
      finish(result.draft)
    } catch {
      // Only the answer may have been lost.
      if let now = await current(query), now.state == "filed" { return finish(now) }
      if let error = error as? ConnectionError { problem = error.localizedDescription } else {
        problem = "The mini didn’t answer. Try again, it won’t be filed twice."
      }
    }
  }

  private func finish(_ task: TaskDraft) {
    done = true
    filed(task)
    if task.elsewhere != true, task.says(draft) { dismiss() } else { earlier = task }
  }

  /// The mini’s own word on this draft.
  private func current(_ query: String) async -> TaskDraft? {
    struct Thread: Decodable { let messages: [ChatLine] }
    guard !draft.id.isEmpty,
      let thread: Thread = try? await desk.get("desk/present/chat" + query)
    else { return nil }
    return thread.messages.lazy.flatMap { $0.drafts ?? [] }.first { $0.id == draft.id }
  }
}
