import SwiftUI

/// The mini is on its way in.
struct JoiningView: View {
  let desk: Desk
  let title: String
  @State private var stopping = false
  @Environment(\.palette) private var palette
  private var wrapping: Bool { ["ending", "stopping"].contains(desk.capture.phase) }
  var body: some View {
    GeometryReader { proxy in
      ScrollView {
        VStack(spacing: 18) {
          Image("MeetingsMark").resizable().scaledToFit().frame(width: 92, height: 92)
            .accessibilityHidden(true)
          Text(wrapping ? "Writing your notes" : "The mini is joining").font(.hero)
            .foregroundStyle(palette.text)
          Text(desk.capture.message ?? (wrapping ? "Your summary and review are on the way." : ""))
            .font(.reading).foregroundStyle(palette.secondary)
            .contentTransition(.opacity).animation(.easeOut(duration: 0.2), value: desk.capture.message)
          Waveform(active: true, height: 24).padding(.top, 6)
          if !wrapping {
            Button("Cancel") { stopping = true }.buttonStyle(GlassButton()).padding(.top, 14)
          }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 420).padding(24)
        .frame(maxWidth: .infinity, minHeight: proxy.size.height)
      }
    }
    .background(palette.background.ignoresSafeArea())
    .alert("Stop the mini from joining?", isPresented: $stopping) {
      Button("Keep joining", role: .cancel) {}
      Button("Stop", role: .destructive) { Task { await desk.stop() } }
    }
  }
}

/// In a call. The line to say leads, then what needs an answer, then the rest.
struct LiveView: View {
  let desk: Desk
  let open: (Screen) -> Void
  @State private var stopping = false
  @State private var researching = false
  @State private var asking: Asking?
  @State private var card: LiveCard?
  @Environment(\.palette) private var palette
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var still
  private var feed: LiveFeed { desk.live }

  var body: some View {
    GeometryReader { proxy in
      if let sides = Sides(proxy, share: 0.4, limit: 352, type: type) {
        HStack(spacing: 0) {
          VStack(alignment: .leading, spacing: 0) {
            status(short: false).padding(.leading, 28).padding(.trailing, 20)
            transcript(limit: nil, inset: 28)
          }
          .padding(.top, 20)
          .frame(width: sides.left)
          if sides.folded {
            Color.clear.frame(width: sides.gap)
          } else {
            palette.line.frame(width: 0.7).ignoresSafeArea()
          }
          // Half folded, this side is as narrow as the closed Duo.
          ScrollView { coach(wide: true, roomy: !sides.folded).padding(.horizontal, 26).padding(.vertical, 20) }
            .frame(maxWidth: .infinity)
        }
      } else if let fold = tabletop(proxy) {
        // Half folded on a table: the coach stands up, the transcript lies flat.
        VStack(spacing: 0) {
          ScrollView { coach(wide: true).padding(24) }.frame(height: fold.minY)
          Color.clear.frame(height: fold.height)
          VStack(alignment: .leading, spacing: 0) {
            status(short: false).padding(.horizontal, 28)
            transcript(limit: nil, inset: 28)
          }
        }
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            status(short: proxy.size.width <= 560)
            coach(wide: proxy.size.width > 560).padding(.top, 18)
            if !feed.segments.isEmpty {
              Rule().padding(.top, feed.agenda.isEmpty ? 20 : 0)
              lines(limit: 40).padding(.top, 6)
            }
          }
          .padding(.horizontal, proxy.size.width < 500 ? 20 : 28).padding(.vertical, 14)
          .column(720)
        }
        .scrollEdgeEffectStyle(.soft, for: .bottom)
      }
    }
    .background(palette.background.ignoresSafeArea())
    .toolbar { controls }
    .alert("Stop and leave on the mini?", isPresented: $stopping) {
      Button("Keep going", role: .cancel) {}
      Button("Stop and leave", role: .destructive) { Task { await desk.stop() } }
    } message: {
      Text("Your Duo stays in Google Meet. CXMeetings will finish the notes and review.")
    }
    .sheet(isPresented: $researching) { AskSheet(feed: feed) }
    .sheet(item: $asking) { ChatSheet(desk: desk, session: $0.session, live: true, about: $0.quote) }
    .sheet(item: $card) { item in
      CardSheet(card: feed.cards.first { $0.id == item.id } ?? item, session: nil)
    }
  }

  private func tabletop(_ proxy: GeometryProxy) -> CGRect? {
    guard #available(iOS 27.1, *),
      let fold = proxy.reservedRegions(kind: .division).first?.frame,
      fold.width > fold.height, fold.minY > 240, proxy.size.height - fold.maxY > 200
    else { return nil }
    return fold
  }

  // MARK: Controls

  @ToolbarContentBuilder private var controls: some ToolbarContent {
    ToolbarItemGroup(placement: .topBarTrailing) {
      Button("Research", systemImage: "magnifyingglass") { researching = true }
      Button("Chat", systemImage: "bubble") { chat() }.disabled(desk.capture.sessionId == nil)
      Menu("More", systemImage: "ellipsis") {
        Button("How am I doing?", systemImage: "gauge.with.needle") { feed.ask("checkin") }
        Button("Summarize so far", systemImage: "text.alignleft") { feed.run("summary") }
        Button("Review me", systemImage: "checklist") { feed.run("review") }
        Section {
          Toggle(
            "Coach", systemImage: "quote.bubble",
            isOn: Binding(get: { feed.coach }, set: { feed.toggle("coach", $0) }))
          Toggle(
            "Fact-check", systemImage: "checkmark.seal",
            isOn: Binding(get: { feed.factcheck }, set: { feed.toggle("factcheck", $0) }))
        }
        Section {
          Button("Open the Mac dashboard", systemImage: "macwindow") { open(.workspace(nil)) }
          Button("Settings", systemImage: "gearshape") { open(.settings) }
        }
      }
    }
    ToolbarItemGroup(placement: .bottomBar) {
      Button(
        feed.paused ? "Resume" : "Pause", systemImage: feed.paused ? "play.fill" : "pause.fill"
      ) { feed.setPaused(!feed.paused) }
      .disabled(!feed.connected)
      Button("Stop", systemImage: "stop.fill") { stopping = true }.tint(palette.accent)
    }
  }

  // MARK: Parts

  private func status(short: Bool) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 11) {
        Waveform(active: !feed.paused && desk.offline == nil && desk.capture.heard == true)
        TimelineView(.periodic(from: .now, by: 1)) { context in
          Text(Self.clock(feed.elapsed(context.date))).font(.strong).monospacedDigit()
            .foregroundStyle(palette.text)
        }
        Spacer(minLength: 8)
        TimelineView(.everyMinute) { context in
          Text(summary(short, now: context.date)).font(.small).foregroundStyle(palette.faint)
            .lineLimit(1).minimumScaleFactor(0.8)
        }
      }
      .accessibilityElement(children: .combine)
      if let trouble {
        Text(trouble).font(.small).foregroundStyle(palette.current)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.bottom, 8)
  }

  private func summary(_ short: Bool, now: Date) -> String {
    if short && !feed.agenda.isEmpty { return "\(feed.covered) of \(feed.agenda.count) covered" }
    guard let ends = desk.capture.ends else { return "" }
    return "\(max(0, Int((ends / 1000 - now.timeIntervalSince1970) / 60))) min left"
  }

  /// Never silent about a problem: unreachable, paused, or hearing nothing.
  private var trouble: String? {
    if desk.offline != nil { return "Can’t reach the mini. It may still be recording. Check Meet." }
    if feed.paused { return "Paused. Nothing is recorded or sent." }
    if desk.capture.tracks == 0 || desk.capture.heard == false { return desk.capture.message }
    return nil
  }

  private func coach(wide: Bool, roomy: Bool? = nil) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text("Say next").font(.smallStrong).foregroundStyle(palette.accent)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        if wide, !standing.isEmpty {
          Text(standing).font(.small).foregroundStyle(palette.faint)
        }
      }
      sayNext.padding(.top, 10)
      prompts.padding(.top, 16)
      VStack(spacing: 10) {
        if let pulse = feed.pulse, pulse.asked || pulse.mode != "pulse" { PulseCard(pulse: pulse) { feed.dismissPulse() } }
        ForEach(feed.waiting) { item in
          ApprovalCard(card: item, wide: roomy ?? wide) { feed.decide(item, $0) }
        }
        ForEach(feed.working.reversed()) { item in
          Button { card = item } label: { CardRow(card: item, started: feed.started) }
            .buttonStyle(.plain)
        }
      }
      .padding(.top, 20)
      if !feed.agenda.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(feed.agenda) { item in
            AgendaRow(item: item, current: item.id == current)
            if item.id != feed.agenda.last?.id { Rule() }
          }
        }
        .padding(.top, 14)
      }
    }
    .animation(still ? nil : .snappy(duration: 0.3), value: feed.cards.map(\.id))
    .animation(still ? nil : .easeOut(duration: 0.2), value: feed.say)
  }

  private var standing: String {
    let covered = feed.agenda.isEmpty ? "" : "\(feed.covered) of \(feed.agenda.count) covered"
    return [feed.pulse?.standing ?? "", covered].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  private var current: String? {
    feed.agenda.first { $0.state == "partial" }?.id ?? feed.agenda.first { $0.state != "covered" }?.id
  }

  @ViewBuilder private var sayNext: some View {
    if !feed.draftLine.isEmpty || (feed.asking == "suggest" && feed.say == nil) {
      Text(feed.draftLine.isEmpty ? "Reading the meeting…" : feed.draftLine)
        .font(.say).foregroundStyle(palette.secondary)
    } else if let say = feed.say {
      TimelineView(.periodic(from: .now, by: 5)) { context in
        // A line the coach offered goes quiet when its moment has passed.
        let fresh = say.asked || say.expires > context.date
        VStack(alignment: .leading, spacing: 10) {
          Text("“\(say.line.trimmingCharacters(in: ["\"", "“", "”"]))”").font(.say)
            .foregroundStyle(fresh ? palette.text : palette.secondary)
            .textSelection(.enabled)
          if !say.why.isEmpty {
            Text(say.why).font(.reading).foregroundStyle(palette.secondary)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        .contextMenu {
          Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = say.line }
          Button("Dismiss", systemImage: "xmark") { feed.dismissSay() }
        }
      }
    } else {
      Text(feed.note ?? (feed.coach ? "Listening for the right moment." : "The coach is off. Ask for a line anytime."))
        .font(.say).foregroundStyle(palette.faint)
    }
  }

  private var prompts: some View {
    let more = prompt(feed.say == nil ? "Suggest" : "Another", "suggest") { feed.suggestLine() }
    let missed = prompt("Missed anything?", "missed") { feed.ask("missed") }
    let close = prompt("Wrap up", "wrapup") { feed.ask("closeout") }
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { more; missed; close }
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) { more; close }
        missed
      }
      VStack(alignment: .leading, spacing: 8) { more; missed; close }
    }
  }

  private func prompt(_ label: String, _ kind: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      if feed.asking == kind { ProgressView().controlSize(.small) } else { Text(label) }
    }
    .buttonStyle(GlassButton(compact: true))
    .disabled(!feed.connected || feed.asking != nil)
    .accessibilityLabel(label)
  }

  private func transcript(limit: Int?, inset: CGFloat) -> some View {
    ScrollView {
      if feed.segments.isEmpty {
        Text(desk.capture.message ?? "Waiting for the first words.").font(.reading)
          .foregroundStyle(palette.faint).padding(.top, 10)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      lines(limit: limit)
    }
    .contentMargins(.leading, inset, for: .scrollContent)
    .contentMargins(.trailing, 20, for: .scrollContent)
    .contentMargins(.bottom, 24, for: .scrollContent)
  }

  /// Newest first. Older lines step back but stay readable.
  private func lines(limit: Int?) -> some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      let rows = Array(feed.segments.suffix(limit ?? 2000).reversed().enumerated())
      ForEach(rows, id: \.element.id) { i, line in
        VStack(alignment: .leading, spacing: 3) {
          if line.source == "system" {
            Text(line.text).font(.small).foregroundStyle(palette.faint)
          } else {
            Text(stamp(line)).font(.tiny).foregroundStyle(palette.faint).monospacedDigit()
            Text(line.text).font(.reading).lineSpacing(2)
              .foregroundStyle(palette.text.opacity([1, 0.86, 0.76][safe: i] ?? 0.68))
          }
        }
        .padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .contextMenu {
          if line.source != "system" {
            Button("Ask about this", systemImage: "bubble") {
              chat(Quote(label: stamp(line), text: line.text))
            }
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = line.text }
          }
        }
        .transition(.opacity)
      }
    }
    .animation(still ? nil : .easeOut(duration: 0.25), value: feed.segments.last?.id)
  }

  /// The chat belongs to this call, even if the next one starts while it is open.
  private func chat(_ quote: Quote? = nil) {
    if let session = desk.capture.sessionId { asking = Asking(session: session, quote: quote) }
  }

  private func stamp(_ line: Segment) -> String {
    guard let started = feed.started else { return "" }
    return Self.clock(max(0, line.timestamp / 1000 - started.timeIntervalSince1970))
  }

  static func clock(_ seconds: TimeInterval) -> String {
    let s = Int(seconds)
    return s >= 3600
      ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
      : String(format: "%d:%02d", s / 60, s % 60)
  }
}

extension Array {
  subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

private struct AgendaRow: View {
  let item: AgendaItem
  let current: Bool
  @Environment(\.palette) private var palette
  var body: some View {
    let covered = item.state == "covered"
    HStack(spacing: 14) {
      Image(systemName: covered ? "checkmark.circle.fill" : "circle")
        .foregroundStyle(covered ? palette.done : current ? palette.current : palette.faint)
        .contentTransition(.symbolEffect(.replace))
      Text(item.text).foregroundStyle(covered ? palette.secondary : palette.text)
        .fixedSize(horizontal: false, vertical: true)
    }
    .font(.reading).padding(.vertical, 12)
    .accessibilityElement(children: .combine)
    .accessibilityValue(covered ? "Covered" : current ? "Current" : "Not covered yet")
  }
}

private struct ApprovalCard: View {
  let card: LiveCard
  let wide: Bool
  let choose: (String) -> Void
  @Environment(\.palette) private var palette
  var body: some View {
    Panel {
      let layout =
        wide
        ? AnyLayout(HStackLayout(spacing: 14)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
      layout {
        VStack(alignment: .leading, spacing: 4) {
          Text(card.title).font(.strong).foregroundStyle(palette.text)
          Text(card.detail.isEmpty ? "Suggested from what was just said" : card.detail)
            .font(.small).foregroundStyle(palette.secondary).lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 8) {
          Button { choose("dismiss") } label: {
            Text("Skip").frame(maxWidth: wide ? nil : .infinity)
          }.buttonStyle(GlassButton(compact: true))
          Button { choose("approve") } label: {
            Text("Run").frame(maxWidth: wide ? nil : .infinity)
          }.buttonStyle(PrimaryButton(compact: true))
        }
      }
    }
    .contextMenu { Button("Later", systemImage: "clock") { choose("later") } }
  }
}

private struct CardRow: View {
  let card: LiveCard
  let started: Date?
  @Environment(\.palette) private var palette
  var body: some View {
    Panel {
      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
          Text(card.title).font(.strong).foregroundStyle(palette.text).lineLimit(2)
          Spacer(minLength: 0)
          if card.running {
            ProgressView().controlSize(.small)
          } else if let started {
            Text(LiveView.clock(max(0, card.at.timeIntervalSince(started)))).font(.tiny)
              .foregroundStyle(palette.faint).monospacedDigit()
          }
        }
        Text(card.failed ? "Didn’t finish. " + card.preview : card.preview).font(.small)
          .foregroundStyle(card.failed ? palette.current : palette.secondary).lineLimit(3)
          .lineSpacing(2)
      }
      .multilineTextAlignment(.leading)
    }
    .contentShape(.rect(cornerRadius: 20, style: .continuous))
  }
}

private struct PulseCard: View {
  let pulse: Pulse
  let dismiss: () -> Void
  @Environment(\.palette) private var palette
  var body: some View {
    Panel {
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text(pulse.heading).font(.strong).foregroundStyle(palette.text)
          Spacer()
          Button("Dismiss", systemImage: "xmark", action: dismiss).labelStyle(.iconOnly)
            .foregroundStyle(palette.faint).buttonStyle(TapButton(edge: .trailing))
            .padding(.vertical, -8)
        }
        if !pulse.read.isEmpty {
          Text(pulse.read).font(.small).foregroundStyle(palette.secondary).lineSpacing(2)
        }
        ForEach(pulse.items, id: \.self) { item in
          VStack(alignment: .leading, spacing: 3) {
            Text(item.text).font(.reading).foregroundStyle(palette.text)
            if !item.why.isEmpty {
              Text(item.why).font(.small).foregroundStyle(palette.secondary)
            }
          }
        }
      }
    }
  }
}

/// Research, analysis, a mockup or code, from one question.
struct AskSheet: View {
  let feed: LiveFeed
  @State private var prompt = ""
  @State private var kind = "fast-research"
  @FocusState private var typing: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.palette) private var palette
  private let kinds = [
    ("fast-research", "Research"), ("analysis", "Analyze"), ("mockup", "Mockup"), ("codegen", "Code"),
  ]
  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 18) {
        Picker("Kind", selection: $kind) {
          ForEach(kinds, id: \.0) { Text($0.1).tag($0.0) }
        }.pickerStyle(.segmented)
        TextField("What do you want to know?", text: $prompt, axis: .vertical)
          .lineLimit(2...5).modifier(Field()).focused($typing)
        Text("Leave it empty to work from what was just said.").font(.small)
          .foregroundStyle(palette.secondary)
        Button("Run") {
          feed.run(kind, prompt.trimmingCharacters(in: .whitespacesAndNewlines))
          dismiss()
        }.buttonStyle(PrimaryButton()).disabled(!feed.connected)
        Spacer(minLength: 0)
      }
      .padding(20)
      .navigationTitle("Ask for something").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") { dismiss() }
        }
      }
    }
    .presentationDetents([.medium, .large])
    .onAppear { typing = true }
  }
}

struct CardSheet: View {
  let card: LiveCard
  let session: String?
  @Environment(\.dismiss) private var dismiss
  @Environment(\.palette) private var palette
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Text(card.title).font(.hero).foregroundStyle(palette.text)
          if card.body.isEmpty {
            Text(card.running ? "Working on it…" : card.detail).font(.reading)
              .foregroundStyle(palette.secondary)
          } else {
            Markdown(card.body)
          }
        }
        .padding(22).column(680)
      }
      .background(palette.background)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close", systemImage: "xmark") { dismiss() }
        }
        if !card.body.isEmpty {
          ToolbarItem(placement: .topBarTrailing) { ShareLink(item: card.body) }
        }
      }
    }
    .presentationDetents([.large])
    .privacySensitive()
  }
}
