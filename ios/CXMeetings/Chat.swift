import SwiftUI

/// Something from the meeting that a question is about.
struct Quote: Codable, Hashable {
  var kind = "quote"
  let label: String
  let text: String
}

struct ChatLine: Decodable, Identifiable, Equatable {
  let id: String
  let role: String
  var content: String
  var attachments: [Attached]?
  var state: String?
  var error: String?
  var via: String?
  var drafts: [TaskDraft]?

  struct Attached: Decodable, Hashable {
    let label: String
    var text: String?
  }
  var mine: Bool { role == "user" }
  var streaming: Bool { state == "streaming" }
  var filing: Bool { ["pulse", "follow-up"].contains(via) && drafts?.isEmpty == false }
  /// Nothing left of it once its task was dismissed.
  var gone: Bool { filing && drafts?.allSatisfy { $0.state == "dismissed" } == true }
}

/// One meeting's thread. The mini owns it: an answer finishes there even when
/// this sheet is closed, and the Mac dashboard shows the same messages.
@Observable @MainActor
final class Talk {
  /// A question the mini has not confirmed. Its id goes along, so asking again
  /// after a lost answer can never put it in the thread twice.
  struct Unsent: Identifiable, Equatable {
    let id: String
    let text: String
    let quotes: [Quote]
    var failed = false
  }
  /// What the mini reads of one question.
  static let limit = 4000

  /// What is typed but not asked. It stays when the sheet closes.
  var text = ""
  var quotes = [Quote]()
  var lines = [ChatLine]()
  var unsent = [Unsent]()
  var loaded = false
  var busy = false
  /// Asked to stop before the mini confirmed the question.
  private(set) var stopping = false
  var problem: String?
  private var reached = false
  private var sending = false
  private var closed = true
  /// Counts loads and questions, so a thread read before the last one is dropped.
  private var turn = 0
  private var listener: Task<Void, Never>?
  private let mini: Mini
  private let query: String

  init(mini: Mini, session: String) {
    self.mini = mini
    query = "?session=" + session
  }

  private struct Thread: Decodable {
    let messages: [ChatLine]
    let busy: Bool
  }

  func open() {
    closed = false
    listen()
  }

  /// After a change from outside the thread. An answer may be on its way there.
  func refresh() { if !closed, !sending { listen() } }

  /// The mini keeps answering. Only this phone stops asking about it.
  func close() {
    closed = true
    listener?.cancel()
  }

  /// Catches up with an answer that started before the sheet opened, or whose
  /// stream dropped when the phone locked, and with a mini that was out of reach.
  private func listen() {
    listener?.cancel()
    listener = Task {
      var pause = 1.5
      await load()
      while busy || !reached, !sending, !Task.isCancelled {
        try? await Task.sleep(for: .seconds(pause))
        guard !sending, !Task.isCancelled else { return }
        await load()
        pause = reached ? 1.5 : min(pause * 2, 15)
      }
    }
  }

  private func load() async {
    turn += 1
    let mine = turn
    do {
      let data = try await mini.send("desk/present/chat" + query, body: nil)
      let thread = try JSONDecoder().decode(Thread.self, from: data)
      guard mine == turn, !sending else { return }
      lines = thread.messages
      unsent.removeAll { item in lines.contains { $0.id == item.id } }
      busy = thread.busy
      reached = true
      problem = nil
    } catch {
      if Task.isCancelled || mine != turn { return }
      reached = false
      if !sending { problem = "The mini isn’t answering. Still trying." }
    }
    loaded = true
  }

  func ask(_ text: String, _ quotes: [Quote]) {
    send(Unsent(id: UUID().uuidString.lowercased(), text: text, quotes: quotes))
  }

  func retry(_ item: Unsent) { send(item) }
  func discard(_ item: Unsent) { unsent.removeAll { $0.id == item.id } }

  private func send(_ item: Unsent) {
    guard !sending, !busy else { return }
    sending = true
    turn += 1
    busy = true
    problem = nil
    unsent.removeAll { $0.id == item.id }
    unsent.append(Unsent(id: item.id, text: item.text, quotes: item.quotes))
    // Not tied to the sheet: closing it right after Send must not lose the question.
    Task {
      let pipe = Task { await stream(item) }
      // The mini confirms a question at once and only then starts to think.
      let limit = Task {
        try? await Task.sleep(for: .seconds(15))
        if !Task.isCancelled, unsent.contains(where: { $0.id == item.id }) { pipe.cancel() }
      }
      await pipe.value
      limit.cancel()
      sending = false
      stopping = false
      if let i = unsent.firstIndex(where: { $0.id == item.id }) {
        unsent[i].failed = true
        busy = false
      }
      if !closed { listen() }
    }
  }

  private func stream(_ item: Unsent) async {
    let body: [String: Any] = [
      "id": item.id, "text": item.text,
      "attachments": item.quotes.map { ["kind": $0.kind, "label": $0.label, "text": $0.text] },
    ]
    var last = 0
    do {
      for try await event in mini.lines("desk/present/chat" + query, body: body) {
        if let seq = event["seq"] as? Int, let id = event["id"] as? String {
          guard seq > last, let i = lines.lastIndex(where: { $0.id == id }) else { continue }
          last = seq
          lines[i].content += event["text"] as? String ?? ""
        } else if let data = try? JSONSerialization.data(withJSONObject: event),
          let line = try? JSONDecoder().decode(ChatLine.self, from: data)
        {
          put(line)
          unsent.removeAll { $0.id == line.id }
          if stopping, !waiting { Task { await stop() } }
        }
        // It is in the thread now, so nothing here still has to listen.
        if closed, !unsent.contains(where: { $0.id == item.id }) { return }
      }
    } catch {}
  }

  private var waiting: Bool { unsent.contains { !$0.failed } }

  /// Before the mini has the question there is nothing to stop there yet, so
  /// this goes out right behind it.
  func stop() async {
    stopping = waiting
    guard !stopping else { return }
    do {
      _ = try await mini.send("desk/present/chat/cancel" + query, body: [:])
    } catch { problem = "Couldn’t stop it on the mini. Try again." }
  }

  func dismiss(_ draft: TaskDraft) async {
    _ = try? await mini.send("desk/present/chat/task/dismiss" + query, body: ["draftId": draft.id])
    refresh()
  }

  private func put(_ line: ChatLine) {
    if let i = lines.firstIndex(where: { $0.id == line.id }) { lines[i] = line } else { lines.append(line) }
  }
}

struct ChatSheet: View {
  let desk: Desk
  let session: String
  /// The call is still going.
  let live: Bool
  let about: Quote?
  @Bindable private var talk: Talk
  @State private var added = false
  @State private var task: TaskDraft?
  @FocusState private var typing: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.palette) private var palette

  init(desk: Desk, session: String, live: Bool = false, about: Quote? = nil) {
    self.desk = desk
    self.session = session
    self.live = live
    self.about = about
    talk = desk.talk(session)
  }

  private var examples: [String] {
    live
      ? ["What did they just ask for?", "What haven’t we covered?", "Explain the last point simply"]
      : ["What did I promise?", "What was left open?", "Write a short recap I can send"]
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 26) {
          ForEach(shown) { line in
            if line.mine {
              asked(line.content, (line.attachments ?? []).map { $0.text ?? $0.label })
            } else {
              answer(line)
            }
          }
          if fresh, !shown.isEmpty { suggestions }
          ForEach(talk.unsent) { waiting($0) }
          if let problem = talk.problem {
            Text(problem).font(.small).foregroundStyle(palette.current)
          }
        }
        .padding(.horizontal, 22).padding(.vertical, 18).column(700)
      }
      .defaultScrollAnchor(.bottom, for: .initialOffset)
      .defaultScrollAnchor(.bottom, for: .sizeChanges)
      .scrollDismissesKeyboard(.interactively)
      .overlay {
        if fresh, shown.isEmpty {
          ViewThatFits(in: .vertical) {
            empty
            ScrollView { empty.padding(.vertical, 20) }
          }
        }
        if !talk.loaded { ProgressView() }
      }
      .floor { composer.column(700) }
      .scrollEdgeEffectStyle(.soft, for: .top)
      .background(palette.background)
      .navigationTitle("Chat").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") { dismiss() }
        }
      }
    }
    .presentationDetents([.large])
    .privacySensitive()
    .sheet(item: $task) { draft in
      TaskSheet(desk: desk, session: session, draft: draft) { _ in talk.refresh() }
    }
    .onAppear {
      if let about, !added, !talk.quotes.contains(about) { talk.quotes.append(about) }
      added = true
      if !talk.quotes.isEmpty { typing = true }
      talk.open()
    }
    .onDisappear { talk.close() }
  }

  private var empty: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Ask about this meeting").font(.heading).foregroundStyle(palette.text)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, 8)
      suggestions
    }
    .padding(.horizontal, 28).frame(maxWidth: 480)
  }

  private var shown: [ChatLine] { talk.lines.filter { !$0.gone } }

  /// Nothing asked yet, whether or not a task was filed from here.
  private var fresh: Bool {
    talk.loaded && talk.unsent.isEmpty && talk.quotes.isEmpty && !talk.lines.contains { $0.mine }
  }

  private var suggestions: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(examples, id: \.self) { example in
        Button {
          // Something half typed stays in the box.
          talk.ask(example, [])
        } label: {
          HStack(spacing: 12) {
            Text(example).font(.reading).foregroundStyle(palette.text)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Image(systemName: "arrow.up").font(.small).foregroundStyle(palette.faint)
          }.padding(.vertical, 14)
        }
        .buttonStyle(RowButton())
        if example != examples.last { Rule() }
      }
    }
  }

  /// Asked, but the mini hasn’t said it has it.
  private func waiting(_ item: Talk.Unsent) -> some View {
    VStack(alignment: .trailing, spacing: 4) {
      asked(item.text, item.quotes.map(\.text)).opacity(item.failed ? 0.6 : 1)
      if item.failed {
        HStack(spacing: 4) {
          Text("Not sent").font(.small).foregroundStyle(palette.current).padding(.trailing, 6)
          Button("Remove") { talk.discard(item) }
            .padding(.horizontal, 8).foregroundStyle(palette.secondary)
          Button("Try again") { talk.retry(item) }
            .padding(.leading, 8).foregroundStyle(palette.text).disabled(talk.busy)
        }
        .font(.smallStrong).buttonStyle(TapButton())
      } else {
        Text("Sending…").font(.small).foregroundStyle(palette.faint)
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func asked(_ text: String, _ about: [String]) -> some View {
    VStack(alignment: .trailing, spacing: 8) {
      ForEach(about, id: \.self) { item in
        Label(item, systemImage: "quote.opening").lineLimit(2)
          .font(.small).foregroundStyle(palette.secondary)
      }
      if !text.isEmpty {
        Text(text).font(.reading).foregroundStyle(palette.text).lineSpacing(3)
          .textSelection(.enabled)
          .padding(.horizontal, 16).padding(.vertical, 12)
          .background(palette.raised, in: .rect(cornerRadius: 20, style: .continuous))
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 44)
  }

  private func answer(_ line: ChatLine) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      // A task made on the To do page needs no words from the chat around it.
      if !line.content.isEmpty, !line.filing { Markdown(line.content) }
      if line.streaming, line.content.isEmpty {
        HStack(spacing: 10) {
          ProgressView().controlSize(.small)
          Text("Reading the meeting…").font(.reading).foregroundStyle(palette.secondary)
        }
      }
      if line.state == "error" {
        Text(line.error ?? "That answer didn’t finish.").font(.small).foregroundStyle(palette.current)
      }
      if line.state == "cancelled" {
        Text("Stopped").font(.small).foregroundStyle(palette.faint)
      }
      ForEach((line.drafts ?? []).filter { $0.state != "dismissed" }) { draft in
        TaskCard(draft: draft) { task = draft } dismiss: { Task { await talk.dismiss(draft) } }
      }
    }
    .contextMenu {
      if !line.content.isEmpty {
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = line.content }
        ShareLink(item: line.content)
      }
    }
  }

  private var composer: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(talk.quotes, id: \.self) { quote in
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Image(systemName: "quote.opening").foregroundStyle(palette.faint)
          Text(quote.text).foregroundStyle(palette.secondary).lineLimit(2)
          Spacer(minLength: 0)
          Button("Remove", systemImage: "xmark") { talk.quotes.removeAll { $0 == quote } }
            .labelStyle(.iconOnly).foregroundStyle(palette.faint).buttonStyle(TapButton())
        }
        .font(.small).padding(.leading, 20).padding(.trailing, 6).padding(.top, 6)
      }
      HStack(alignment: .bottom, spacing: 4) {
        TextField("Ask about this meeting", text: $talk.text, axis: .vertical)
          .font(.reading).foregroundStyle(palette.text).lineLimit(1...6).focused($typing)
          .padding(.vertical, 17).accessibilityIdentifier("question")
        if talk.busy {
          Button("Stop", systemImage: "stop.fill") { Task { await talk.stop() } }
            .buttonStyle(RoundButton(fill: palette.raised, ink: talk.stopping ? palette.faint : palette.text))
            .disabled(talk.stopping)
        } else {
          Button("Send", systemImage: "arrow.up") { ask(talk.text) }
            .buttonStyle(RoundButton(fill: ready ? palette.accent : palette.raised, ink: ready ? palette.onAccent : palette.faint))
            .disabled(!ready)
        }
      }
      .padding(.leading, 20).padding(.trailing, 6)
      if over > 0 {
        Text("\(over) characters too long for one question").font(.small)
          .foregroundStyle(palette.current).padding(.horizontal, 20).padding(.bottom, 12)
      }
    }
    .glassEffect(.regular, in: .rect(cornerRadius: 28, style: .continuous))
    .padding(.horizontal, 16).padding(.bottom, 8)
  }

  private var over: Int { talk.text.utf16.count - Talk.limit }
  private var ready: Bool {
    guard over <= 0 else { return false }
    return !talk.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !talk.quotes.isEmpty
  }

  private func ask(_ question: String) {
    guard !talk.busy else { return }
    talk.ask(question.trimmingCharacters(in: .whitespacesAndNewlines), talk.quotes)
    talk.text = ""
    talk.quotes = []
  }
}

private struct RoundButton: ButtonStyle {
  let fill: Color
  let ink: Color
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.labelStyle(.iconOnly).font(.strong).foregroundStyle(ink)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(width: 40, height: 40).background(fill, in: .circle)
      .frame(width: 46, height: 52).contentShape(.rect)
      .scaleEffect(configuration.isPressed ? 0.94 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}
