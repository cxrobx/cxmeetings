import SwiftUI

/// A past call: the notes first, what was said beside or below them.
struct MeetingView: View {
  let id: String
  let desk: Desk
  let open: (Screen) -> Void
  @State private var meeting: Meeting?
  @State private var failed = false
  @State private var pane = "Notes"
  @State private var chatting = false
  @State private var card: LiveCard?
  @Environment(\.palette) private var palette

  private var row: Meeting? { meeting ?? desk.meetings.first { $0.id == id } }
  private var summary: Card? { meeting?.cards?.last { $0.type == "summary" } }
  private var others: [Card] { (meeting?.cards ?? []).filter { $0.id != summary?.id } }

  var body: some View {
    GeometryReader { proxy in
      if meeting == nil {
        if failed {
          ContentUnavailableView {
            Label("Couldn’t open this meeting", systemImage: "macmini")
          } description: {
            Text("Check the mini and try again.")
          } actions: {
            Button("Try again") { Task { await load() } }.buttonStyle(GlassButton(compact: true))
          }
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      } else if let sides = Sides(proxy, share: 0.62, limit: 560) {
        HStack(alignment: .top, spacing: 0) {
          ScrollView { notes.padding(.horizontal, 28).padding(.vertical, 18) }
            .frame(width: sides.left)
          if sides.folded {
            Color.clear.frame(width: sides.gap)
          } else {
            palette.line.frame(width: 0.7).ignoresSafeArea()
          }
          ScrollView { transcript.padding(.horizontal, 22).padding(.vertical, 18) }
        }
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            Picker("Show", selection: $pane) {
              Text("Notes").tag("Notes")
              Text("Transcript").tag("Transcript")
            }.pickerStyle(.segmented)
            if pane == "Notes" { notes } else { transcript }
          }
          .padding(.horizontal, proxy.size.width < 500 ? 20 : 28).padding(.vertical, 14)
          .column(720)
        }
      }
    }
    .background(palette.background.ignoresSafeArea())
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button("Chat", systemImage: "bubble") { chatting = true }
        Button("Follow up and full workspace", systemImage: "macwindow") { open(.workspace(id, "")) }
        if let summary { ShareLink(item: summary.body) }
      }
    }
    .sheet(isPresented: $chatting) { ChatSheet(session: id) }
    .sheet(item: $card) { CardSheet(card: $0, session: id) }
    .task { await load() }
    .privacySensitive()
  }

  private var notes: some View {
    VStack(alignment: .leading, spacing: 22) {
      VStack(alignment: .leading, spacing: 6) {
        Text(row?.title ?? "").font(.hero).foregroundStyle(palette.text)
          .accessibilityAddTraits(.isHeader)
        Text(facts).font(.small).foregroundStyle(palette.secondary)
      }
      if let summary {
        Markdown(Self.withoutTitle(summary.body))
      } else {
        Text("No notes for this one. The transcript has everything that was said.")
          .font(.reading).foregroundStyle(palette.secondary)
      }
      if !others.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          Caption("From the call")
          ForEach(others) { item in
            Button {
              card = LiveCard(
                id: item.id, type: item.type, title: item.title, state: "completed", body: item.body)
            } label: {
              RowLine(title: item.title, detail: Self.kind(item.type), last: "")
            }.buttonStyle(RowButton())
            Rule()
          }
        }
      }
    }
  }

  private var transcript: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      Caption("Transcript").padding(.bottom, 6)
      ForEach(meeting?.segments ?? []) { line in
        VStack(alignment: .leading, spacing: 3) {
          Text(stamp(line)).font(.tiny).foregroundStyle(palette.faint).monospacedDigit()
          Text(line.text).font(.reading).foregroundStyle(palette.text).lineSpacing(2)
        }
        .padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
      }
      if meeting?.segments?.isEmpty != false {
        Text("Nothing was transcribed.").font(.reading).foregroundStyle(palette.secondary)
      }
    }
  }

  private var facts: String {
    let day = row?.date?.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) ?? ""
    return [day, row?.length ?? "", meeting?.attendees ?? ""].filter { !$0.isEmpty }
      .joined(separator: " · ")
  }

  private func stamp(_ line: Segment) -> String {
    let who = line.label.contains("You") ? "You  " : ""
    return who + LiveView.clock(max(0, (line.timestamp - (row?.startedAt ?? line.timestamp)) / 1000))
  }

  private func load() async {
    failed = false
    do { meeting = try await desk.get("library/" + id) } catch { failed = !Task.isCancelled }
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
    case "review": "Review"
    default: type.prefix(1).uppercased() + type.dropFirst()
    }
  }
}

struct LibraryView: View {
  let desk: Desk
  let open: (Screen) -> Void
  @State private var query = ""
  @Environment(\.palette) private var palette
  private var found: [Meeting] {
    query.isEmpty
      ? desk.meetings : desk.meetings.filter { $0.title.localizedStandardContains(query) }
  }
  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(found) { item in
          Button {
            open(.meeting(item.id))
          } label: {
            RowLine(title: item.title, detail: item.length, last: item.day)
          }.buttonStyle(RowButton())
          Rule()
        }
      }
      .padding(.horizontal, 24).column(720)
    }
    .overlay {
      if found.isEmpty {
        if query.isEmpty {
          ContentUnavailableView(
            "No past meetings", systemImage: "waveform",
            description: Text("Calls you record here or on your Mac show up in this list."))
        } else {
          ContentUnavailableView.search(text: query)
        }
      }
    }
    .background(palette.background.ignoresSafeArea())
    .navigationTitle("Past meetings").navigationBarTitleDisplayMode(.inline)
    .searchable(text: $query, prompt: "Meeting title")
  }
}
