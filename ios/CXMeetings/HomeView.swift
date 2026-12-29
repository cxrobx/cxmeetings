import SwiftUI

struct HomeView: View {
  @Bindable var desk: Desk
  let open: (Screen) -> Void
  @State private var draft: Draft?
  @State private var consent: Draft?
  @State private var link = ""
  @State private var finished: Promised?
  @State private var calendar = PhoneCalendar.allowed
  @FocusState private var typing: Bool
  @Environment(\.palette) private var palette
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scene
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var still

  private var calls: [Call] { desk.calls }

  var body: some View {
    GeometryReader { proxy in
      let sides = Sides(proxy, type: type)
      let edge: CGFloat = proxy.size.width < 500 ? 20 : 28
      ScrollView {
        if let sides {
          HStack(alignment: .top, spacing: sides.gap) {
            VStack(alignment: .leading, spacing: 0) {
              title
              next
            }
            .padding(.leading, 28).padding(.trailing, sides.folded ? 20 : 0)
            .frame(width: sides.left)
            VStack(alignment: .leading, spacing: 30) { rest }
              .padding(.top, 20).padding(.trailing, 16)
              .frame(maxWidth: .infinity)
          }
          .padding(.vertical, 12)
        } else {
          VStack(alignment: .leading, spacing: 30) {
            VStack(alignment: .leading, spacing: 0) {
              title
              next
            }
            rest
          }
          .padding(.horizontal, edge).padding(.vertical, 12)
          .column(720)
        }
      }
      .scrollDismissesKeyboard(.interactively)
      .refreshable { await desk.loadHome() }
      .floor {
        linkBar.padding(.leading, edge).padding(.trailing, sides == nil ? edge : 16)
          .column(sides == nil ? 720 : .infinity)
      }
    }
    .background(palette.background.ignoresSafeArea())
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button("Past meetings", systemImage: "magnifyingglass") { open(.library) }
        Button("Settings", systemImage: "gearshape") { open(.settings) }
      }
    }
    .sheet(item: $draft) { item in
      SetupView(desk: desk, draft: item)
    }
    .consent($consent) { draft in Task { await desk.start(draft) } }
    .onChange(of: scene) { _, now in
      // Back from Meet: the only thing left is the consent and Start.
      if now == .active, let armed = desk.armed, consent == nil, draft == nil { consent = armed }
    }
    .sensoryFeedback(.success, trigger: finished) { _, new in new != nil }
  }

  // MARK: Parts

  private var title: some View {
    HStack(spacing: 8) {
      // The mark's artwork has a transparent margin.
      Image("MeetingsMark").resizable().scaledToFit().frame(width: 56, height: 56)
        .padding(.leading, -9).padding(.vertical, -8).accessibilityHidden(true)
      Text(.now, format: .dateTime.weekday(.wide)).font(.display).foregroundStyle(palette.text)
        .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
    }
    .padding(.bottom, 18)
  }

  @ViewBuilder private var next: some View {
    if let offline = desk.offline {
      Panel {
        VStack(alignment: .leading, spacing: 14) {
          Text("The mini isn’t answering").font(.heading).foregroundStyle(palette.text)
          Text(offline).font(.small).foregroundStyle(palette.secondary)
          Button("Try again") {
            Task {
              await desk.check()
              await desk.loadHome()
            }
          }.buttonStyle(GlassButton(compact: true))
        }
      }
    } else if let armed = desk.armed {
      ArmedCard(draft: armed, account: desk.capture.account, busy: desk.starting) {
        consent = armed
      } reopen: {
        if let url = armed.meet { openURL(url) }
      } cancel: {
        desk.armed = nil
      }
    } else if let call = calls.first {
      NextCall(call: call) { join(call) } edit: { draft = Draft(call) }
    } else if desk.loaded {
      emptyDay
    } else {
      // The shape of the card, so nothing jumps when the mini answers.
      NextCall(call: Call(id: "", title: "Weekly check-in", start: .now, end: .now)) {} edit: {}
        .redacted(reason: .placeholder).disabled(true)
    }
  }

  private var emptyDay: some View {
    Panel {
      VStack(alignment: .leading, spacing: 8) {
        Text("No calls coming up").font(.hero).foregroundStyle(palette.text)
        Text("Paste a Meet link below when you’re on one, or prep a call ahead of time.")
          .font(.reading).foregroundStyle(palette.secondary)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) { emptyActions }
          VStack(alignment: .leading, spacing: 10) { emptyActions }
        }
        .padding(.top, 12)
      }
      .padding(6)
    }
  }

  @ViewBuilder private var emptyActions: some View {
    Button("Prep a call") { draft = Draft() }.buttonStyle(GlassButton(compact: true))
    if !calendar {
      Button("Use iPhone calendar") { Task { await useCalendar() } }
        .buttonStyle(GlassButton(compact: true))
    }
  }

  @ViewBuilder private var rest: some View {
    if calls.count > 1 {
      VStack(alignment: .leading, spacing: 4) {
        Caption("Later")
        ForEach(calls.dropFirst().prefix(3)) { call in
          Button {
            draft = Draft(call)
          } label: {
            RowLine(title: call.title, detail: call.when, last: "")
          }
          .buttonStyle(RowButton())
        }
      }
    }
    if !desk.promises.isEmpty || finished != nil {
      VStack(alignment: .leading, spacing: 4) {
        Caption("Still open from your calls")
        ForEach(desk.promises.prefix(5)) { item in
          PromiseRow(item: item) {
            withAnimation(still ? nil : .snappy) { finished = item }
            tick(item, true)
          } open: {
            open(.meeting(item.meeting, pane: .next))
          }
          .transition(.opacity)
          if item.id != desk.promises.prefix(5).last?.id { Rule() }
        }
        if let finished {
          HStack {
            Label("Marked done", systemImage: "checkmark").foregroundStyle(palette.done)
            Spacer()
            Button("Undo") {
              self.finished = nil
              tick(finished, false)
            }.foregroundStyle(palette.text).buttonStyle(TapButton(edge: .trailing))
          }
          .font(.small)
        }
      }
    }
    if !desk.meetings.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        Caption("Recent")
        ForEach(desk.meetings.prefix(6)) { item in
          Button {
            open(.meeting(item.id))
          } label: {
            RowLine(title: item.title, detail: item.length, last: item.day)
          }
          .buttonStyle(RowButton())
          if item.id != desk.meetings.prefix(6).last?.id { Rule() }
        }
        if desk.meetings.count > 6 {
          Button("All past meetings") { open(.library) }
            .font(.small).foregroundStyle(palette.secondary).buttonStyle(TapButton(edge: .leading))
        }
      }
    }
    if let sync = desk.capture.sync, !sync.isEmpty {
      Text(sync).font(.tiny).foregroundStyle(palette.faint)
    }
  }

  private var linkBar: some View {
    HStack(spacing: 8) {
      TextField("Meet link or code", text: $link)
        .font(.reading).foregroundStyle(palette.text)
        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
        .submitLabel(.go).focused($typing)
        .onSubmit(useLink)
        .accessibilityIdentifier("meetLink")
      if link.isEmpty {
        // The system button reads the clipboard without a permission alert.
        PasteButton(payloadType: String.self) { values in
          let text = values.first ?? ""
          Task { @MainActor in
            link = text
            useLink()
          }
        }
        .labelStyle(.iconOnly).buttonBorderShape(.capsule).tint(palette.raised)
      } else {
        Button("Next", action: useLink).buttonStyle(PrimaryButton(compact: true))
          .disabled(Setup(link: link).code == nil)
      }
    }
    .padding(.leading, 20).padding(.trailing, 6).frame(minHeight: 56)
    .glassEffect(.regular, in: .capsule)
    .padding(.bottom, 8)
  }

  // MARK: Actions

  private func tick(_ item: Promised, _ done: Bool) {
    Task {
      if await !desk.tick(item.id, done) {
        if finished == item { finished = nil }
        desk.error = Desk.unsaved
      }
    }
  }

  private func useLink() {
    guard Setup(link: link).code != nil else {
      if !link.isEmpty { desk.error = "That isn’t a Google Meet link or code." }
      return
    }
    draft = Draft(link: link)
    link = ""
    typing = false
  }

  /// Meet first: the mini can only join a call this account is already on.
  private func join(_ call: Call) {
    let next = Draft(call)
    guard let url = next.meet else {
      draft = next
      return
    }
    desk.armed = next
    openURL(url)
  }

  private func useCalendar() async {
    calendar = await PhoneCalendar.allow()
    desk.phone = PhoneCalendar.upcoming()
    if !calendar { desk.error = "Turn on calendar access for CXMeetings in iPhone Settings." }
  }
}

/// Two columns when the Duo is open and wide. They part at the fold.
struct Sides {
  let left: CGFloat
  let gap: CGFloat
  let folded: Bool
  @MainActor init?(
    _ proxy: GeometryProxy, share: CGFloat = 0.5, limit: CGFloat = 460, type: DynamicTypeSize
  ) {
    guard let spread = Spread.layout(proxy), proxy.size.width > proxy.size.height else { return nil }
    folded = spread.gap > 0
    // Very large text needs the whole width, but never runs across the fold.
    if type.isAccessibilitySize, !folded { return nil }
    left = folded ? spread.left : min(limit, floor(proxy.size.width * share))
    gap = folded ? spread.gap : 32
  }
}

private struct NextCall: View {
  let call: Call
  let join: () -> Void
  let edit: () -> Void
  @Environment(\.palette) private var palette
  @Environment(\.dynamicTypeSize) private var type
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      let line = type.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
        : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
      line {
        if let start = call.start {
          TimelineView(.everyMinute) { context in
            Text(Call.until(start, call.end, now: context.date)).foregroundStyle(palette.accent)
          }.font(.strong)
        } else {
          Text("Prepped").font(.strong).foregroundStyle(palette.accent)
        }
        if !type.isAccessibilitySize { Spacer() }
        Text(call.hours).foregroundStyle(palette.secondary)
      }
      .font(.reading).monospacedDigit()
      Text(call.title).font(.hero).foregroundStyle(palette.text)
        .fixedSize(horizontal: false, vertical: true).padding(.top, 10)
        .accessibilityAddTraits(.isHeader)
      if !call.with.isEmpty {
        Text(call.with).font(.reading).foregroundStyle(palette.secondary).padding(.top, 5)
      }
      if !call.agenda.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(call.agenda.prefix(4).enumerated()), id: \.offset) { i, item in
            Rule()
            HStack(alignment: .firstTextBaseline, spacing: 14) {
              Text("\(i + 1)").foregroundStyle(palette.faint)
              Text(item).foregroundStyle(palette.text)
            }
            .font(.reading).padding(.vertical, 11)
          }
          if call.agenda.count > 4 {
            Text("and \(call.agenda.count - 4) more").font(.small).foregroundStyle(palette.faint)
          }
        }
        .padding(.top, 18)
      }
      let row = type.isAccessibilitySize
        ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
      row {
        Button(call.code == nil ? "Add the Meet link" : "Join and start", action: join)
          .buttonStyle(PrimaryButton())
        Button(call.prep == nil ? "Prep" : "Edit prep", action: edit).buttonStyle(GlassButton())
      }
      .padding(.top, 20)
    }
    .padding(22)
    .background(palette.card, in: .rect(cornerRadius: 28, style: .continuous))
  }
}

/// Meet is open. The mini joins as soon as the person is back and confirms.
private struct ArmedCard: View {
  let draft: Draft
  let account: String?
  let busy: Bool
  let start: () -> Void
  let reopen: () -> Void
  let cancel: () -> Void
  @Environment(\.palette) private var palette
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("Join in Meet first").font(.strong).foregroundStyle(palette.accent)
        Spacer()
        Button("Cancel", action: cancel).font(.small).foregroundStyle(palette.secondary)
          .buttonStyle(TapButton(edge: .trailing))
      }
      Text(draft.title.isEmpty ? "Google Meet" : draft.title).font(.hero)
        .foregroundStyle(palette.text)
      Text(
        "Join as \(account ?? "your Google account"), then come back and start. The mini joins beside you, muted."
      ).font(.reading).foregroundStyle(palette.secondary)
      HStack(spacing: 10) {
        Button(busy ? "Starting…" : "I’m in, start", action: start).buttonStyle(PrimaryButton())
          .disabled(busy)
        Button("Meet", action: reopen).buttonStyle(GlassButton())
      }
      .padding(.top, 8)
    }
    .padding(22)
    .background(palette.card, in: .rect(cornerRadius: 28, style: .continuous))
  }
}

private struct PromiseRow: View {
  let item: Promised
  let finish: () -> Void
  let open: () -> Void
  @Environment(\.palette) private var palette
  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 0) {
      Button(action: finish) {
        Image(systemName: "circle").font(.heading).foregroundStyle(palette.faint)
          .padding(.trailing, 10).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(.rect)
      }
      .buttonStyle(.plain).accessibilityLabel("Mark done: \(item.text)")
      Button(action: open) {
        VStack(alignment: .leading, spacing: 4) {
          Text(item.text).font(.reading).foregroundStyle(palette.text)
          Text(item.title).font(.small).foregroundStyle(palette.secondary).lineLimit(1)
        }
        .multilineTextAlignment(.leading).padding(.vertical, 12)
      }
      .buttonStyle(RowButton()).accessibilityHint("Opens the meeting")
    }
  }
}

struct RowLine: View {
  let title: String
  let detail: String
  let last: String
  @Environment(\.palette) private var palette
  @Environment(\.dynamicTypeSize) private var type
  var body: some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 14))
    layout {
      Text(title).font(.reading).foregroundStyle(palette.text)
        .lineLimit(2).multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(detail).font(.small).foregroundStyle(palette.secondary).lineLimit(1)
      if !last.isEmpty {
        Text(last).font(.small).foregroundStyle(palette.faint).lineLimit(1)
          .frame(minWidth: 50, alignment: .trailing)
      }
    }
    .monospacedDigit().padding(.vertical, 14)
  }
}

extension Call {
  /// "in 12 min", "now", "tomorrow", for the card's first line.
  static func until(_ start: Date, _ end: Date?, now: Date) -> String {
    let minutes = Int((start.timeIntervalSince(now) / 60).rounded(.up))
    if minutes <= 0 { return "now" }
    if minutes < 60 { return "in \(minutes) min" }
    if Calendar.current.isDate(start, inSameDayAs: now) {
      return minutes < 120 ? "in 1 hr" : "in \(minutes / 60) hr"
    }
    return Calendar.current.isDateInTomorrow(start)
      ? "tomorrow" : start.formatted(.dateTime.weekday(.wide))
  }
  var hours: String {
    guard let start else { return "" }
    guard let end, end > start else { return start.formatted(date: .omitted, time: .shortened) }
    return (start..<end).formatted(.interval.hour().minute())
  }
  var when: String {
    guard let start else { return "Prepped" }
    let time = start.formatted(date: .omitted, time: .shortened)
    return Calendar.current.isDateInToday(start)
      ? time : start.formatted(.dateTime.weekday(.abbreviated)) + " " + time
  }
  var with: String {
    let names = people.map { $0.label.split(separator: " ").first.map(String.init) ?? $0.label }
      .filter { !$0.isEmpty }
    let place = code == nil ? "" : " on Google Meet"
    switch names.count {
    case 0: return code == nil ? "" : "Google Meet"
    case 1...3: return "with " + names.formatted(.list(type: .and)) + place
    default: return "with \(names[0]), \(names[1]) and \(names.count - 2) more" + place
    }
  }
}

extension Meeting {
  var length: String {
    guard let startedAt, let endedAt, endedAt > startedAt else { return "" }
    return "\(max(1, Int((endedAt - startedAt) / 60000))) min"
  }
  var date: Date? { startedAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  var day: String {
    guard let date else { return "" }
    let days = Calendar.current.dateComponents(
      [.day], from: Calendar.current.startOfDay(for: date), to: Calendar.current.startOfDay(for: .now)).day ?? 0
    if days == 0 { return "Today" }
    // Within a week the weekday says more than the date.
    return (1..<7).contains(days)
      ? date.formatted(.dateTime.weekday(.abbreviated)) : date.formatted(.dateTime.month(.abbreviated).day())
  }
}

extension View {
  /// The one place a call is started from. Nothing joins without this answer.
  func consent(_ draft: Binding<Draft?>, start: @escaping (Draft) -> Void) -> some View {
    alert(
      "Join \(draft.wrappedValue?.code ?? "") on the mini?",
      isPresented: Binding(get: { draft.wrappedValue != nil }, set: { if !$0 { draft.wrappedValue = nil } }),
      presenting: draft.wrappedValue
    ) { value in
      Button("Cancel", role: .cancel) {}
      Button("Participants informed — Start") { start(value) }
    } message: { value in
      Text(
        "Up to \(value.minutes) minutes, muted. Confirm everyone knows about transcription and AI. Meeting text and selected context go to Claude. History syncs to your Mac."
      )
    }
  }
}
