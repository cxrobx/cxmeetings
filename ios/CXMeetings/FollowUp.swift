import SwiftUI

/// What the mini tracked on the call, and the follow-up email it keeps with it.
struct Board: Decodable {
  struct Proof: Decodable, Hashable {
    let id: String
    let quote: String
    let at: Double
  }
  struct Item: Decodable, Identifiable, Equatable {
    let id: String
    let kind: String
    let text: String
    let owner: String
    let due: String
    let resolved: Bool
    let hidden: Bool
    let evidence: [Proof]
  }
  struct Envelope: Decodable {
    var account = ""
    var subject = ""
    var to = ""
  }
  struct Receipt: Decodable {
    let id: String
    let uid: Int
    let account: String
  }
  let items: [Item]
  var email: String?
  /// Counts the saves of the email, and names the editor that made the last one.
  var emailRev: Int?
  var emailBy: String?
  var envelope: Envelope?
  var mailReceipt: Receipt?
  var mailPending: Bool?
  var mailChanges: Bool?
  /// The task draft made for each step or tracked line.
  var made: [String: String]?
  var open: [Item] { items.filter { !$0.hidden && !$0.resolved } }
}

/// Another conversation that mentions the same people or topics.
struct Earlier: Decodable, Hashable {
  let source: String
  let title: String
  let detail: String
  let quote: String
}

/// What comes next from one meeting. The meeting's screen owns it, so folding
/// the Duo or a refresh never closes a sheet or forgets a tick.
@Observable @MainActor
final class Follow {
  struct Making: Identifiable {
    let id = UUID()
    let ref: String
    let draft: TaskDraft
    let why: String
  }
  let desk: Desk
  let session: String
  var board: Board?
  var making: Making?
  var writing: Writing?
  var heard = false
  var earlier: [Earlier]?
  var searching = false
  var problem: String?
  private(set) var ticks = 0
  private var drafts = [String: TaskDraft]()

  struct Writing: Identifiable {
    let id = UUID()
    let title: String
    let recap: String
  }

  init(desk: Desk, session: String) {
    self.desk = desk
    self.session = session
  }

  private var query: String { "?session=" + session }

  func steps(_ meeting: Meeting) -> [Step] {
    (meeting.steps ?? []).map { step in
      var step = step
      step.done = desk.marks[step.id] ?? step.done
      return step
    }
  }

  /// The task a step already became, or nearly became.
  func draft(_ ref: String) -> TaskDraft? { board?.made?[ref].flatMap { drafts[$0] } }
  func task(_ ref: String) -> TaskDraft? { draft(ref).flatMap { $0.state == "filed" ? $0 : nil } }

  func load() async {
    struct Thread: Decodable { let messages: [ChatLine] }
    if let next: Board = try? await desk.get("desk/present/follow-up/board" + query) { board = next }
    if let thread: Thread = try? await desk.get("desk/present/chat" + query) {
      for draft in thread.messages.flatMap({ $0.drafts ?? [] }) { drafts[draft.id] = draft }
    }
  }

  func tick(_ step: Step) async {
    problem = nil
    if !step.done { ticks += 1 }
    if await !desk.tick(step.id, !step.done) { problem = Desk.unsaved }
  }

  func make(_ ref: String, _ text: String, _ body: String, why: String) {
    // A try that never got its answer goes on where it stopped.
    let open = draft(ref).flatMap { ["draft", "error"].contains($0.state) ? $0 : nil }
    making = Making(ref: ref, draft: open ?? .about(text, body: body), why: why)
  }

  func filed(_ ref: String, _ draft: TaskDraft) {
    drafts[draft.id] = draft
    var made = board?.made ?? [:]
    made[ref] = draft.id
    board?.made = made
  }

  func change(_ item: Board.Item, _ field: String) async {
    problem = nil
    do {
      board = try await desk.post(
        "desk/present/follow-up/edit" + query,
        [
          "id": item.id, "kind": item.kind, "text": item.text, "owner": item.owner, "due": item.due,
          "resolved": field == "resolved", "hidden": field == "hidden", "changed": [field],
        ])
    } catch { problem = error.localizedDescription }
  }

  func search() async {
    struct Found: Decodable { let refs: [Earlier] }
    guard !searching else { return }
    searching = true
    problem = nil
    defer { searching = false }
    do {
      let found: Found = try await desk.post("desk/present/follow-up/history" + query, [:])
      earlier = found.refs
    } catch { problem = error.localizedDescription }
  }
}

/// What comes next: the notes' own steps first, then the email, then the raw
/// lines the tracker caught.
struct ToDoPane: View {
  @Bindable var follow: Follow
  let meeting: Meeting
  let jump: (String) -> Void
  let ask: (Quote) -> Void
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL
  @Environment(\.accessibilityReduceMotion) private var still

  private var locked: Bool { meeting.editable == false }
  private var steps: [Step] { follow.steps(meeting) }
  private var mine: [Step] { steps.filter(\.mine) }
  private var others: [Step] { steps.filter { !$0.mine && !$0.owner.isEmpty } }
  private var loose: [Step] { steps.filter { !$0.mine && $0.owner.isEmpty } }

  var body: some View {
    VStack(alignment: .leading, spacing: 30) {
      if let problem = follow.problem { Text(problem).font(.small).foregroundStyle(palette.current) }
      if steps.isEmpty {
        Text("The notes list no next steps for this one.").font(.reading)
          .foregroundStyle(palette.secondary)
      }
      list("Yours", mine)
      list("Everyone else", others)
      // A call where nobody named owners is just a list.
      list(mine.isEmpty && others.isEmpty ? "Next steps" : "Nobody named", loose)
      if let board = follow.board {
        email(board)
        if !board.open.isEmpty { tracker(board.open) }
      }
      if !locked { history }
    }
    .sensoryFeedback(.success, trigger: follow.ticks)
    // Again once the mini may write to this meeting.
    .task(id: meeting.editable) { await follow.load() }
  }

  // MARK: Parts

  @ViewBuilder private func list(_ title: String, _ rows: [Step]) -> some View {
    if !rows.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Caption(title).padding(.bottom, 4)
        ForEach(rows) { step in
          row(step)
          if step.id != rows.last?.id { Rule() }
        }
      }
    }
  }

  private func row(_ step: Step) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 0) {
      Button {
        Task { await follow.tick(step) }
      } label: {
        Image(systemName: step.done ? "checkmark.circle.fill" : "circle").font(.heading)
          .foregroundStyle(step.done ? palette.done : palette.faint)
          .contentTransition(.symbolEffect(.replace))
          .padding(.trailing, 10).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel((step.done ? "Reopen: " : "Mark done: ") + step.text)
      VStack(alignment: .leading, spacing: 4) {
        Text(step.text).font(.reading).lineSpacing(2)
          .foregroundStyle(step.done ? palette.secondary : palette.text)
          .fixedSize(horizontal: false, vertical: true)
        ForEach(step.parts ?? [], id: \.self) { part in
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("•").foregroundStyle(palette.faint)
            Text(part).foregroundStyle(palette.secondary)
          }.font(.small)
        }
        if !step.mine, !step.owner.isEmpty {
          Text(step.owner).font(.small).foregroundStyle(palette.secondary)
        }
        if let task = follow.task(step.id) { filedLine(task) }
      }
      .padding(.vertical, 12).padding(.trailing, type.isAccessibilitySize ? 10 : 0)
      .frame(maxWidth: .infinity, alignment: .leading)
      Menu {
        if !locked {
          if follow.task(step.id) == nil {
            Button("Make a task", systemImage: "plus") { make(step) }
          }
          Button("Ask about this", systemImage: "bubble") { ask(Quote(label: "Next step", text: step.text)) }
        }
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = step.text }
      } label: {
        Image(systemName: "ellipsis").foregroundStyle(palette.faint).frame(minWidth: 44, minHeight: 44)
      }
      .accessibilityLabel("More for \(step.text)")
    }
  }

  private func filedLine(_ task: TaskDraft) -> some View {
    Button {
      if let link = task.link { openURL(link) }
    } label: {
      Label("Task \(task.taskRef ?? "filed")", systemImage: "checkmark").font(.small)
        .foregroundStyle(palette.done).frame(minWidth: 44, minHeight: 44, alignment: .leading)
        .contentShape(.rect)
    }.buttonStyle(.plain)
  }

  private func email(_ board: Board) -> some View {
    Panel {
      VStack(alignment: .leading, spacing: 6) {
        Text("Follow-up email").font(.strong).foregroundStyle(palette.text)
        Text(mailState(board)).font(.small).foregroundStyle(palette.secondary)
          .fixedSize(horizontal: false, vertical: true)
        Button(board.email == nil ? "Write it" : "Open the draft") {
          follow.writing = .init(title: meeting.title, recap: recap)
        }
          .buttonStyle(GlassButton(compact: true)).padding(.top, 10)
      }
    }
  }

  private func mailState(_ board: Board) -> String {
    if board.mailPending == true { return "The last save wasn’t confirmed. Check Drafts in CXMail." }
    if board.mailReceipt != nil {
      return board.mailChanges == true
        ? "In your CXMail drafts, with newer edits here." : "In your CXMail drafts."
    }
    return board.email == nil
      ? "Starts from the next steps above. Nothing is sent from here." : "A draft is saved with this meeting."
  }

  private func tracker(_ items: [Board.Item]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(still ? nil : .easeOut(duration: 0.2)) { follow.heard.toggle() }
      } label: {
        HStack(spacing: 10) {
          Text("Heard on the call").font(.smallStrong).foregroundStyle(palette.secondary)
          Text("\(items.count)").font(.small).foregroundStyle(palette.faint).monospacedDigit()
          Spacer()
          Image(systemName: "chevron.down").font(.small).foregroundStyle(palette.faint)
            .rotationEffect(.degrees(follow.heard ? 180 : 0))
        }.frame(minHeight: 44)
      }
      .buttonStyle(RowButton()).accessibilityValue(follow.heard ? "Expanded" : "Collapsed")
      if follow.heard {
        ForEach(items) { item in
          HStack(alignment: .firstTextBaseline, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
              Text(item.text).font(.reading).foregroundStyle(palette.text).lineSpacing(2)
              Text(facts(item)).font(.small).foregroundStyle(palette.secondary)
              if let task = follow.task(item.id) { filedLine(task) }
            }
            .padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
            Menu {
              if let proof = item.evidence.last {
                Button("Show in the transcript", systemImage: "text.magnifyingglass") { jump(proof.id) }
              }
              if item.kind == "commitment", follow.task(item.id) == nil {
                Button("Make a task", systemImage: "plus") {
                  follow.make(
                    item.id, item.text, item.evidence.last.map { "“\($0.quote)”" } ?? "",
                    why: "Heard on the call.")
                }
              }
              Button("Handled", systemImage: "checkmark") { Task { await follow.change(item, "resolved") } }
              Button("Hide", systemImage: "eye.slash") { Task { await follow.change(item, "hidden") } }
            } label: {
              Image(systemName: "ellipsis").foregroundStyle(palette.faint).frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("More for \(item.text)")
          }
          if item.id != items.last?.id { Rule() }
        }
      }
    }
  }

  private func facts(_ item: Board.Item) -> String {
    let kind = ["commitment": "Promise", "decision": "Decision", "question": "Question"][item.kind] ?? ""
    let at = item.evidence.last.flatMap { proof in
      meeting.startedAt.map { LiveView.clock(max(0, (proof.at - $0) / 1000)) }
    }
    return [kind, item.owner, item.due, at ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  @ViewBuilder private var history: some View {
    if let earlier = follow.earlier {
      VStack(alignment: .leading, spacing: 0) {
        Caption("Earlier conversations").padding(.bottom, 4)
        if earlier.isEmpty {
          Text("Nothing earlier matches the people or topics on this call.").font(.reading)
            .foregroundStyle(palette.secondary).padding(.vertical, 8)
        }
        ForEach(earlier, id: \.self) { item in
          Button {
            ask(Quote(label: item.source + " · " + item.title, text: item.detail + "\n" + item.quote))
          } label: {
            VStack(alignment: .leading, spacing: 5) {
              Text(item.title).font(.strong).foregroundStyle(palette.text).lineLimit(2)
              Text(item.quote).font(.small).foregroundStyle(palette.secondary).lineLimit(3)
                .lineSpacing(2)
              Text(item.source + " · " + item.detail).font(.tiny).foregroundStyle(palette.faint)
                .lineLimit(1)
            }
            .multilineTextAlignment(.leading).padding(.vertical, 13)
          }
          .buttonStyle(RowButton()).accessibilityHint("Asks about it in chat")
          if item != earlier.last { Rule() }
        }
      }
    } else {
      Button {
        Task { await follow.search() }
      } label: {
        if follow.searching { ProgressView().controlSize(.small) } else { Text("Find earlier conversations") }
      }
      .buttonStyle(GlassButton(compact: true)).disabled(follow.searching)
    }
  }

  // MARK: Work

  private func make(_ step: Step) {
    let owner = step.mine || step.owner.isEmpty ? nil : "Owner: " + step.owner
    let parts = (step.parts ?? []).map { "- " + $0 }
    follow.make(
      step.id, step.text, ([owner].compactMap { $0 } + parts).joined(separator: "\n"),
      why: "From the notes’ next steps.")
  }

  /// A plain recap in the person's voice, from the steps they can see above.
  private var recap: String {
    var lines = ["Hi,", "", "Thanks for your time. Here is what I have for next steps."]
    func add(_ title: String, _ rows: [String]) {
      if !rows.isEmpty { lines += ["", title] + rows.map { "• " + $0 } }
    }
    func words(_ step: Step) -> String {
      let parts = step.parts ?? []
      return parts.isEmpty ? step.text : step.text + " " + parts.joined(separator: ", ")
    }
    add("From me", mine.filter { !$0.done }.map(words))
    add("From you", others.filter { !$0.done }.map { $0.owner + ": " + words($0) })
    add(mine.isEmpty && others.isEmpty ? "Next steps" : "Still open", loose.filter { !$0.done }.map(words))
    if steps.allSatisfy(\.done) { lines[2] = "Thanks for your time." }
    return (lines + ["", "Please let me know if I missed anything."]).joined(separator: "\n")
  }
}

/// Writes a draft into CXMail. It never sends: the person reviews it there.
struct EmailSheet: View {
  let desk: Desk
  let session: String
  let start: Follow.Writing
  @State private var letter = Letter()
  /// What the mini has. Nil after a save that may or may not have landed.
  @State private var saved: Letter?
  /// The mini's save this copy started from, and how many this sheet sent. With
  /// both the mini can tell a late save, or one from the Mac, from the newest.
  @State private var rev = 0
  @State private var sent = 0
  @State private var editor = UUID().uuidString
  @State private var clash = false
  /// The other device's version is on its way in place of this one.
  @State private var swapping = false
  /// Saves that didn't get through, so the next try waits a little longer.
  @State private var misses = 0
  @State private var opened = false
  @State private var failed = false
  @State private var saving: Task<Bool, Never>?
  @State private var receipt: Board.Receipt?
  @State private var pending = false
  @State private var behind = false
  @State private var accounts: [Account]?
  @State private var busy = false
  @State private var notice: String?
  @State private var retrying = false
  /// Why the last save to the mini failed, once closing needs it.
  @State private var trouble = ""
  @State private var stuck = false
  @State private var finished = 0
  @Environment(\.dismiss) private var dismiss
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL
  @Environment(\.dynamicTypeSize) private var type

  struct Letter: Equatable {
    var account = ""
    var to = ""
    var subject = ""
    var text = ""
    init() {}
    /// What the mini holds of one.
    init(_ board: Board) {
      account = board.envelope?.account ?? ""
      to = board.envelope?.to ?? ""
      subject = board.envelope?.subject ?? ""
      text = board.email ?? ""
    }
    /// The mini would turn these away every time, so they never go out.
    var problem: String? {
      func over(_ field: String, _ limit: Int) -> Int { field.utf16.count - limit }
      if over(text, 16000) > 0 { return "The message is \(over(text, 16000)) characters too long to save." }
      if over(subject, 240) > 0 { return "The subject is \(over(subject, 240)) characters too long to save." }
      if over(to, 2000) > 0 { return "Too many addresses to save. Add the rest in CXMail." }
      return nil
    }
    var fields: [String: Any] {
      ["account": account, "to": to, "subject": subject, "text": text]
    }
  }
  struct Account: Decodable, Identifiable {
    let id: String
    let email: String
  }

  /// Waits for typing to pause, for a save to CXMail to end, or for the next try.
  private struct Edit: Equatable {
    let letter: Letter
    let busy: Bool
    let misses: Int
  }

  private var query: String { "?session=" + session }
  /// CXMail holds exactly what is on the screen.
  private var settled: Bool { receipt != nil && !behind && !pending && letter == saved }
  private var ready: Bool {
    letter.problem == nil && accounts?.contains { $0.id == letter.account } == true
      && !letter.subject.trimmingCharacters(in: .whitespaces).isEmpty
      && !letter.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      Group {
        if opened {
          form
        } else if failed {
          EmptyNote(
            "Couldn’t open the draft", symbol: "macmini",
            "The mini keeps it with the meeting. Check the mini and try again."
          ) { Task { await open() } }
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .background(palette.background)
      .navigationTitle("Follow-up email").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") { close() }.disabled(busy)
        }
        if opened { ToolbarItem(placement: .topBarTrailing) { ShareLink(item: letter.text) } }
      }
    }
    .presentationDetents([.large])
    .interactiveDismissDisabled(busy || saving != nil || letter != saved)
    .privacySensitive()
    .sensoryFeedback(.success, trigger: finished)
    .alert("Save it again?", isPresented: $retrying) {
      Button("Cancel", role: .cancel) {}
      Button("Save again") { Task { await hand(checked: true) } }
    } message: {
      Text("Look in Drafts in CXMail first. If the last save worked, this makes a second copy.")
    }
    .alert("Your edits aren’t saved", isPresented: $stuck) {
      Button("Discard them", role: .destructive) { dismiss() }
      Button("Keep editing", role: .cancel) {}
    } message: {
      Text(trouble)
    }
    .alert("Changed on another device", isPresented: $clash) {
      Button("Keep mine") { Task { await keepMine() } }
      Button("Use the other one", role: .destructive) { takeOther() }
    } message: {
      Text("Someone edited this email after you opened it. Only one version can stay.")
    }
    .task { await open() }
    // A pause in typing keeps the words with the meeting on the mini.
    .task(id: Edit(letter: letter, busy: busy, misses: misses)) {
      guard opened, letter != saved, letter.problem == nil, !busy, !clash else { return }
      try? await Task.sleep(for: .seconds(misses == 0 ? 1.2 : 8))
      if !Task.isCancelled { _ = await flush() }
    }
  }

  private var form: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        line("From") {
          if let accounts, !accounts.isEmpty {
            let chosen = accounts.first { $0.id == letter.account }?.email
            Menu {
              Picker("From", selection: $letter.account) {
                ForEach(accounts) { Text($0.email).tag($0.id) }
              }
            } label: {
              HStack(spacing: 10) {
                Text(chosen ?? "Choose an account").multilineTextAlignment(.leading)
                if receipt == nil {
                  Image(systemName: "chevron.up.chevron.down").font(.tiny).foregroundStyle(palette.faint)
                }
              }
              .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
            }
            .disabled(busy || receipt != nil)
            .accessibilityLabel("From").accessibilityValue(chosen ?? "Choose an account")
          } else {
            Text(accounts == nil ? "Loading…" : "No CXMail account on the mini")
              .foregroundStyle(palette.secondary)
          }
        }
        line("To") {
          TextField("Leave blank to add later", text: $letter.to)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .keyboardType(.emailAddress).accessibilityIdentifier("emailTo")
        }
        line("Subject") { TextField("Subject", text: $letter.subject) }
        TextField("Message", text: $letter.text, axis: .vertical)
          .lineLimit(8...).lineSpacing(4).padding(.vertical, 18)
          .accessibilityIdentifier("emailText")
        // Buttons this large would cover the whole letter.
        if type.isAccessibilitySize { actions.padding(.horizontal, -20) }
      }
      .font(.reading).foregroundStyle(palette.text).disabled(swapping)
      .padding(.horizontal, 22).column(700)
    }
    .scrollDismissesKeyboard(.interactively)
    .floor { if !type.isAccessibilitySize { actions.column(700) } }
    .scrollEdgeEffectStyle(.soft, for: .top)
  }

  private func line(_ label: String, @ViewBuilder content: () -> some View) -> some View {
    let row = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 12))
    return VStack(spacing: 0) {
      row {
        Text(label).font(.small).foregroundStyle(palette.faint).frame(minWidth: 62, alignment: .leading)
        content().frame(maxWidth: .infinity, alignment: .leading)
      }.padding(.vertical, type.isAccessibilitySize ? 10 : 0).frame(minHeight: 52)
      Rule()
    }
  }

  private var actions: some View {
    VStack(spacing: 10) {
      Text(status).font(.small).foregroundStyle(calm ? palette.secondary : palette.current)
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
      if settled {
        Button("Open in CXMail", action: openDraft).buttonStyle(PrimaryButton())
      } else {
        let row = type.isAccessibilitySize
          ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        row {
          Button(busy ? "Saving…" : receipt == nil ? "Save to CXMail drafts" : "Update the CXMail draft") {
            if pending { retrying = true } else { Task { await hand(checked: false) } }
          }
          .buttonStyle(PrimaryButton()).disabled(busy || !ready)
          if receipt != nil {
            Button("Open", action: openDraft).buttonStyle(GlassButton()).disabled(busy)
          }
        }
      }
    }
    .padding(.horizontal, 20).padding(.vertical, 10)
  }

  private var calm: Bool { notice == nil && letter.problem == nil }
  private var status: String {
    if let problem = letter.problem { return problem }
    if let notice { return notice }
    if pending { return "The last save wasn’t confirmed. Check Drafts in CXMail." }
    if settled { return "Saved in your CXMail drafts. Nothing was sent." }
    return "Nothing is sent from here. You review and send in CXMail."
  }

  // MARK: Work

  /// Always from the mini's own copy. The Mac may have changed it since.
  private func open() async {
    failed = false
    do {
      let board: Board = try await desk.get("desk/present/follow-up/board" + query)
      var next = Letter(board)
      if let account = board.mailReceipt?.account { next.account = account }
      if board.envelope == nil {
        next.subject = (start.title.isEmpty ? "Follow-up" : "Follow-up: " + start.title).fitting(240)
      }
      if board.email == nil { next.text = start.recap }
      letter = next
      saved = next
      adopt(board)
      notice = nil
      opened = true
      swapping = false
    } catch {
      failed = !Task.isCancelled
      return
    }
    await loadAccounts()
  }

  private func loadAccounts() async {
    struct Found: Decodable { let accounts: [Account] }
    let found: Found? = try? await desk.post("desk/present/follow-up/mail-accounts" + query, [:])
    accounts = found?.accounts ?? []
    if letter.account.isEmpty, accounts?.count == 1, let only = accounts?.first {
      letter.account = only.id
      saved?.account = only.id
    }
  }

  private func adopt(_ board: Board) {
    rev = board.emailRev ?? 0
    receipt = board.mailReceipt
    pending = board.mailPending == true
    behind = board.mailChanges == true
  }

  /// Nothing can be typed into this version while the other one is on its way.
  private func takeOther() {
    busy = true
    swapping = true
    Task {
      await open()
      busy = false
      swapping = false
      if failed { notice = "The mini isn’t answering. Your version is still here." }
    }
  }

  /// He has seen that there is another version and wants this one.
  private func keepMine() async {
    guard let board: Board = try? await desk.get("desk/present/follow-up/board" + query) else {
      notice = "The mini isn’t answering. Your version is still here."
      return
    }
    adopt(board)
    saved = nil
    // A draft stays in the account it was made in.
    if let account = receipt?.account, account != letter.account {
      letter.account = account
      notice = "The CXMail draft is in another account, so From changed to match it."
    }
    _ = await flush()
  }

  /// Until the mini has what is on the screen. One save at a time, so an older
  /// one can’t land on top of a newer one.
  private func flush() async -> Bool {
    while true {
      if let saving {
        _ = await saving.value
        continue
      }
      if letter == saved { return true }
      if let problem = letter.problem {
        trouble = problem
        return false
      }
      let copy = letter
      let save = Task {
        let kept = await keep(copy)
        saving = nil
        return kept
      }
      saving = save
      if await !save.value { return false }
    }
  }

  private func keep(_ copy: Letter) async -> Bool {
    struct Kept: Decodable { let rev: Int; let mailChanges: Bool }
    do {
      let kept: Kept = try await desk.post("desk/present/follow-up/email" + query, stamped(copy))
      rev = kept.rev
      saved = copy
      behind = kept.mailChanges
      misses = 0
      return true
    } catch ConnectionError.newer {
      clash = true
      return false
    } catch ConnectionError.refused(let words) {
      saved = nil
      notice = words
      trouble = words
      return false
    } catch {
      saved = nil
      misses += 1
      trouble = (error as? ConnectionError)?.localizedDescription ?? "The mini isn’t answering."
      return false
    }
  }

  private func stamped(_ copy: Letter) -> [String: Any] {
    sent += 1
    return copy.fields.merging(["rev": rev, "by": editor, "seq": sent]) { $1 }
  }

  private func hand(checked: Bool) async {
    struct Handed: Decodable { let rev: Int; let receipt: Board.Receipt }
    busy = true
    notice = nil
    defer { busy = false }
    _ = await saving?.value
    let copy = letter
    var body = stamped(copy)
    body["checked"] = checked
    if let receipt {
      body["id"] = receipt.id
      body["uid"] = receipt.uid
    }
    do {
      let handed: Handed = try await desk.post("desk/present/follow-up/mail-save" + query, body)
      rev = handed.rev
      receipt = handed.receipt
      saved = copy
      pending = false
      behind = false
      finished += 1
    } catch ConnectionError.newer {
      clash = true
    } catch {
      notice = (error as? ConnectionError)?.localizedDescription
        ?? "The mini didn’t answer. Check Drafts in CXMail before you try again."
      saved = nil
      // Only the mini knows whether the draft got through.
      guard let board: Board = try? await desk.get("desk/present/follow-up/board" + query) else {
        pending = true
        return
      }
      // Someone else's save is theirs. This sheet never takes it for its own.
      guard board.emailBy == editor || board.emailRev ?? 0 == rev else {
        clash = true
        return
      }
      let same = Letter(board) == copy
      let through = same && board.mailReceipt?.uid != receipt?.uid
      adopt(board)
      if same { saved = copy }
      if through, !pending {
        notice = nil
        finished += 1
      }
    }
  }

  private func openDraft() {
    guard let id = receipt?.id, let uuid = UUID(uuidString: id),
      let url = URL(string: "cxmail://draft/" + uuid.uuidString.lowercased())
    else { return }
    openURL(url) { opened in
      if !opened { notice = "CXMail didn’t open. Your draft is in its Drafts folder." }
    }
  }

  private func close() {
    // Before it opened there is nothing of his in here, only an empty form.
    guard opened, letter != saved || saving != nil else { return dismiss() }
    busy = true
    notice = nil
    Task {
      let kept = await flush()
      busy = false
      if kept { dismiss() } else if !clash { stuck = true }
    }
  }
}
