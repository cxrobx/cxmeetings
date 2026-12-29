import SwiftUI

/// A past call: its notes, how it went, what comes next and what was said.
struct MeetingView: View {
  let id: String
  let desk: Desk
  let open: (Screen) -> Void
  @State private var meeting: Meeting?
  @State private var failed = false
  @State private var pane: Pane
  @State private var asking: Asking?
  @State private var follow: Follow
  @State private var card: LiveCard?
  @State private var problems = [String: String]()
  /// Counts loads and rewrites, so an answer from before the last one is dropped.
  @State private var turn = 0
  @State private var find = ""
  @State private var target: String?
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var type

  enum Pane: String, CaseIterable {
    case notes = "Notes"
    case review = "Review"
    case next = "To do"
    case transcript = "Transcript"
  }

  init(id: String, pane: Pane = .notes, desk: Desk, open: @escaping (Screen) -> Void) {
    self.id = id
    self.desk = desk
    self.open = open
    _pane = State(initialValue: pane)
    _follow = State(initialValue: Follow(desk: desk, session: id))
  }

  private var row: Meeting? { meeting ?? desk.meetings.first { $0.id == id } }
  /// The mini lists the newest card first.
  private var summary: Card? { meeting?.cards?.first { $0.type == "summary" } }
  private var review: Card? { meeting?.cards?.first { $0.type == "review" } }
  private func job(_ kind: String) -> Rewrite { meeting?.rewrites?[kind] ?? Rewrite() }
  private func problem(_ kind: String) -> String? { problems[kind] ?? job(kind).error }
  /// Something is on its way, so the screen keeps looking for it.
  private var waiting: Bool {
    job("summary").running || job("review").running
      || (settling && (summary == nil || review == nil))
  }
  /// The mini writes both before it lets go of a call.
  private var settling: Bool { meeting?.open == true }
  private var locked: Bool { meeting?.editable == false }

  var body: some View {
    GeometryReader { proxy in
      if let meeting {
        if let sides = Sides(proxy, share: 0.62, limit: 580, type: type) {
          HStack(alignment: .top, spacing: 0) {
            // The transcript has its own side here, so it needs no tab.
            page(meeting, shown: pane == .transcript ? .notes : pane, edge: 28)
              .safeAreaInset(edge: .top, spacing: 0) { top([.notes, .review, .next], edge: 28) }
              .frame(width: sides.left)
            if sides.folded {
              Color.clear.frame(width: sides.gap)
            } else {
              palette.line.frame(width: 0.7).ignoresSafeArea()
            }
            ScrollViewReader { scroll in
              ScrollView { transcript.padding(.horizontal, 22).padding(.vertical, 18) }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: target) { _, line in reveal(line, in: scroll) }
            }
          }
        } else {
          let edge: CGFloat = proxy.size.width < 500 ? 20 : 28
          ScrollViewReader { scroll in
            page(meeting, shown: pane, edge: edge)
              .safeAreaInset(edge: .top, spacing: 0) { top(Pane.allCases, edge: edge) }
              .onChange(of: target) { _, line in reveal(line, in: scroll) }
          }
        }
      } else if failed {
        EmptyNote("Couldn’t open this meeting", symbol: "macmini", "Check the mini and try again.") {
          Task { await load() }
        }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .background(palette.background.ignoresSafeArea())
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button("Chat", systemImage: "bubble") { chat() }.disabled(locked)
        Menu("More", systemImage: "ellipsis") {
          if let summary {
            ShareLink(item: summary.body) { Label("Share the notes", systemImage: "square.and.arrow.up") }
          }
          if let meeting, meeting.segments?.isEmpty == false {
            ShareLink(item: meeting.transcript) {
              Label("Share the transcript", systemImage: "text.alignleft")
            }
          }
          Button("Open the Mac dashboard", systemImage: "macwindow") { open(.workspace(id)) }
        }
      }
    }
    .sheet(item: $asking) { ChatSheet(desk: desk, session: $0.session, about: $0.quote) }
    .sheet(item: $card) { CardSheet(card: $0, session: id) }
    .sheet(item: $follow.making) { item in
      TaskSheet(desk: desk, session: id, draft: item.draft, ref: item.ref, why: item.why) {
        follow.filed(item.ref, $0)
      }
      .onDisappear { Task { await follow.load() } }
    }
    .sheet(item: $follow.writing, onDismiss: { Task { await follow.load() } }) {
      EmailSheet(desk: desk, session: id, start: $0)
    }
    .task { await load() }
    .task(id: waiting) {
      while waiting, !Task.isCancelled {
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled { await load() }
      }
    }
    // Back after an outage, or after a save that may not have landed.
    .onChange(of: desk.current) { _, now in
      if now, meeting != nil { Task { await load() } }
    }
    // The Mac handed the meeting over while its copy was on screen.
    .onChange(of: desk.meetings.first { $0.id == id }?.editable) { _, now in
      if now == true, locked { Task { await load() } }
    }
    .privacySensitive()
  }

  // MARK: Layout

  /// The tabs stay put while the page fades out under them.
  private func top(_ panes: [Pane], edge: CGFloat) -> some View {
    tabs(panes).padding(.horizontal, edge).column(720)
      .background { palette.background.ignoresSafeArea(edges: .top) }
      .overlay(alignment: .bottom) {
        LinearGradient(
          colors: [palette.background, palette.background.opacity(0)], startPoint: .top, endPoint: .bottom
        )
        .frame(height: 14).offset(y: 14).allowsHitTesting(false)
      }
  }

  @ViewBuilder private func tabs(_ panes: [Pane]) -> some View {
    let shown = Binding(
      get: { panes.contains(pane) ? pane : .notes },
      set: { next in withAnimation(still ? nil : .easeOut(duration: 0.18)) { pane = next } })
    if type.isAccessibilitySize {
      // Four words this large don’t fit side by side.
      Menu {
        Picker("Show", selection: shown) { ForEach(panes, id: \.self) { Text($0.rawValue).tag($0) } }
      } label: {
        HStack(spacing: 12) {
          Text(shown.wrappedValue.rawValue)
          Image(systemName: "chevron.up.chevron.down").font(.small)
        }
      }
      .buttonStyle(GlassButton()).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityLabel("Show").accessibilityValue(shown.wrappedValue.rawValue)
    } else {
      Picker("Show", selection: shown) { ForEach(panes, id: \.self) { Text($0.rawValue).tag($0) } }
        .pickerStyle(.segmented).padding(.vertical, 8)
    }
  }

  private func page(_ meeting: Meeting, shown: Pane, edge: CGFloat) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        header
        switch shown {
        case .notes: notes
        case .review:
          ReviewPane(
            card: review, meeting: meeting, locked: locked,
            running: job("review").running || (settling && review == nil),
            problem: problem("review")
          ) { Task { await rewrite("review") } }
        case .next:
          ToDoPane(follow: follow, meeting: meeting, jump: jump, ask: chat)
        case .transcript: transcript
        }
      }
      .padding(.horizontal, edge).padding(.top, 10).padding(.bottom, 32)
      .column(720)
    }
    // Every tab opens at its top.
    .id(shown)
    .scrollDismissesKeyboard(.interactively)
    .refreshable { await load() }
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(row?.title ?? "").font(.hero).foregroundStyle(palette.text)
        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      Text(facts).font(.small).foregroundStyle(palette.secondary)
      if locked {
        Text("Your Mac’s copy. It can only be read here.").font(.small).foregroundStyle(palette.current)
      }
    }
  }

  // MARK: Notes

  @ViewBuilder private var notes: some View {
    if let summary {
      Markdown(Self.withoutTitle(summary.body))
    } else if job("summary").running || settling {
      Working(title: "Writing the notes", text: "This takes a minute or two. You can leave this screen.")
    } else {
      VStack(alignment: .leading, spacing: 10) {
        Text("No notes yet").font(.heading).foregroundStyle(palette.text)
        Text(
          locked
            ? "Write them on your Mac."
            : meeting?.short == true
              ? "Too little was said on this call to write any."
              : "Claude can still write them from the transcript. They stay with the meeting.")
          .font(.reading).foregroundStyle(palette.secondary)
        if !locked, meeting?.short != true {
          Button("Write the notes") { Task { await rewrite("summary") } }
            .buttonStyle(PrimaryButton(compact: true)).padding(.top, 8)
        }
        if let problem = problem("summary") {
          Text(problem).font(.small).foregroundStyle(palette.current)
        }
      }
    }
    if !extras.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Caption("From the call").padding(.bottom, 4)
        ForEach(extras) { item in
          Button {
            card = item.card
          } label: {
            RowLine(title: item.card.title, detail: item.detail, last: "")
          }.buttonStyle(RowButton())
          if item.id != extras.last?.id { Rule() }
        }
      }
      .padding(.top, 8)
    }
  }

  struct Extra: Identifiable {
    let card: LiveCard
    let detail: String
    var id: String { card.id }
  }

  /// Research and drafts one by one. The coach's lines and check-ins can run to
  /// dozens, so each kind opens as one page.
  private var extras: [Extra] {
    let cards = (meeting?.cards ?? []).filter { !["summary", "review", "Chat"].contains($0.type) }
    func bundle(_ type: String, _ title: String) -> [Extra] {
      let rows = cards.filter { $0.type == type }.sorted { $0.at < $1.at }
      guard !rows.isEmpty else { return [] }
      let text = rows.map { "### \($0.title)\n\n\(clock($0.at)) · \($0.body)" }
      let page = LiveCard(
        id: type, type: type, title: title, state: "completed", body: text.joined(separator: "\n\n"))
      return [Extra(card: page, detail: "\(rows.count)")]
    }
    let singles = cards.filter { !["Coach", "Pulse"].contains($0.type) }.map {
      Extra(
        card: LiveCard(id: $0.id, type: $0.type, title: $0.title, state: "completed", body: $0.body),
        detail: Self.kind($0.type))
    }
    return singles + bundle("Coach", "What the coach suggested") + bundle("Pulse", "Check-ins")
  }

  // MARK: Transcript

  private var found: [Segment] {
    let all = meeting?.segments ?? []
    let words = find.trimmingCharacters(in: .whitespaces)
    return words.isEmpty ? all : all.filter { $0.text.localizedStandardContains(words) }
  }

  private var transcript: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      if (meeting?.segments?.count ?? 0) > 12 {
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass").foregroundStyle(palette.faint)
          TextField("Find in the transcript", text: $find).submitLabel(.search)
            .autocorrectionDisabled()
          if !find.isEmpty {
            Button("Clear", systemImage: "xmark.circle.fill") { find = "" }.labelStyle(.iconOnly)
              .foregroundStyle(palette.faint).buttonStyle(TapButton(edge: .trailing))
              .padding(.vertical, -12)
          }
        }
        .modifier(Field()).padding(.bottom, 8)
      }
      ForEach(found) { line in
        Button {
          // From a search result to the moment around it.
          if !find.isEmpty {
            find = ""
            target = line.id
          }
        } label: {
          VStack(alignment: .leading, spacing: 3) {
            Text(stamp(line)).font(.tiny).foregroundStyle(palette.faint).monospacedDigit()
            Text(line.text).font(.reading).foregroundStyle(palette.text).lineSpacing(2)
              .multilineTextAlignment(.leading)
          }
          .padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
          .background {
            if line.id == target {
              RoundedRectangle(cornerRadius: 12, style: .continuous).fill(palette.raised)
                .padding(.horizontal, -10)
            }
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu {
          if !locked {
            Button("Ask about this", systemImage: "bubble") {
              chat(Quote(label: stamp(line), text: line.text))
            }
          }
          Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = line.text }
        }
        .id(line.id)
      }
      if found.isEmpty {
        Text(find.isEmpty ? "Nothing was transcribed." : "Nobody said “\(find)”.").font(.reading)
          .foregroundStyle(palette.secondary).padding(.vertical, 12)
      }
    }
  }

  private var facts: String {
    let day = row?.date?.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) ?? ""
    return [day, row?.length ?? "", meeting?.attendees ?? ""].filter { !$0.isEmpty }
      .joined(separator: " · ")
  }

  private func clock(_ at: Double) -> String {
    LiveView.clock(max(0, (at - (row?.startedAt ?? at)) / 1000))
  }

  private func stamp(_ line: Segment) -> String {
    (line.label.contains("You") ? "You  " : "") + clock(line.timestamp)
  }

  // MARK: Work

  private func load() async {
    failed = false
    turn += 1
    let mine = turn
    do {
      let next: Meeting = try await desk.get("library/" + id)
      guard mine == turn else { return }
      desk.settle(next.steps ?? [])
      meeting = next
    } catch { failed = !Task.isCancelled }
  }

  private func chat(_ quote: Quote? = nil) { asking = Asking(session: id, quote: quote) }

  private func jump(_ line: String) {
    find = ""
    target = nil
    pane = .transcript
    // The change has to reach a transcript that is already on screen.
    Task { target = line }
  }

  private func reveal(_ line: String?, in scroll: ScrollViewProxy) {
    guard let line else { return }
    Task {
      try? await Task.sleep(for: .milliseconds(80))
      withAnimation(still ? nil : .smooth(duration: 0.35)) { scroll.scrollTo(line, anchor: .center) }
    }
  }

  /// The mini does the work and keeps it going when the phone locks.
  private func rewrite(_ kind: String) async {
    guard !job(kind).running else { return }
    problems[kind] = nil
    do {
      _ = try await desk.mini.send("rewrite", body: ["id": id, "kind": kind])
      turn += 1
      var rewrites = meeting?.rewrites ?? [:]
      rewrites[kind] = Rewrite(running: true)
      meeting?.rewrites = rewrites
    } catch ConnectionError.conflict {
      problems[kind] = "The mini is busy with a call or another meeting. Try again in a few minutes."
    } catch {
      problems[kind] = "Couldn’t reach the mini. Try again."
    }
  }

  /// The screen already shows the meeting's name.
  static func withoutTitle(_ text: String) -> String {
    let body = text.drop { $0.isWhitespace }
    guard body.hasPrefix("# "), let end = body.firstIndex(of: "\n") else { return String(body) }
    return String(body[end...])
  }

  static func kind(_ type: String) -> String {
    switch type {
    case "fast-research", "research": "Research"
    case "codegen": "Code"
    default: type.prefix(1).uppercased() + type.dropFirst()
    }
  }
}

/// A chat to open, with or without something to ask about.
struct Asking: Identifiable {
  let id = UUID()
  let session: String
  var quote: Quote?
}

struct LibraryView: View {
  let desk: Desk
  let open: (Screen) -> Void
  @State private var query = ""
  @Environment(\.palette) private var palette

  private struct Month: Identifiable {
    let id: String
    let meetings: [Meeting]
  }
  private var months: [Month] {
    let found =
      query.isEmpty
      ? desk.meetings : desk.meetings.filter { $0.title.localizedStandardContains(query) }
    var order = [String]()
    var rows = [String: [Meeting]]()
    for item in found {
      let name = item.date?.formatted(.dateTime.month(.wide).year()) ?? "Undated"
      if rows[name] == nil { order.append(name) }
      rows[name, default: []].append(item)
    }
    return order.map { Month(id: $0, meetings: rows[$0] ?? []) }
  }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(months) { month in
          Caption(month.id).padding(.top, month.id == months.first?.id ? 8 : 28).padding(.bottom, 4)
          ForEach(month.meetings) { item in
            Button {
              open(.meeting(item.id))
            } label: {
              RowLine(title: item.title, detail: item.length, last: item.day)
            }.buttonStyle(RowButton())
            if item.id != month.meetings.last?.id { Rule() }
          }
        }
      }
      .padding(.horizontal, 20).padding(.bottom, 24)
    }
    .scrollEdgeEffectStyle(.soft, for: .top)
    .refreshable { await desk.loadHome() }
    .overlay {
      if months.isEmpty {
        if query.isEmpty {
          EmptyNote(
            "No past meetings", symbol: "waveform",
            "Calls you record here or on your Mac show up in this list.")
        } else {
          EmptyNote("Nothing for “\(query)”", symbol: "magnifyingglass", "Try another word from the title.")
        }
      }
    }
    .background(palette.background.ignoresSafeArea())
    .navigationTitle("Past meetings").navigationBarTitleDisplayMode(.inline)
    .searchable(text: $query, prompt: "Meeting title")
  }
}
