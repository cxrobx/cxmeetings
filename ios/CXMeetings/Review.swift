import SwiftUI

/// How the person came across. The scores lead, then what to try next time,
/// then the full read.
struct ReviewPane: View {
  let card: Card?
  let meeting: Meeting
  let locked: Bool
  let running: Bool
  let problem: String?
  let run: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 30) {
      if let card {
        let read = Read(card)
        if !read.marks.isEmpty {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(read.marks) { mark in
              MarkRow(mark: mark)
              if mark.id != read.marks.last?.id || read.share != nil { Rule() }
            }
            if let share = read.share { ShareRow(share: share) }
          }
        }
        if !read.goals.isEmpty {
          Panel {
            VStack(alignment: .leading, spacing: 14) {
              Text("Next time").font(.heading).foregroundStyle(palette.text)
                .accessibilityAddTraits(.isHeader)
              ForEach(Array(read.goals.enumerated()), id: \.offset) { i, goal in
                HStack(alignment: .firstTextBaseline, spacing: 14) {
                  Text("\(i + 1)").foregroundStyle(palette.faint).monospacedDigit()
                  Text(Markdown.inline(goal)).foregroundStyle(palette.text).lineSpacing(3)
                }.font(.reading)
              }
            }
          }
        }
        Markdown(read.body)
        if running {
          Working(title: "Reading the call again", text: Self.wait)
        } else if !locked {
          VStack(alignment: .leading, spacing: 10) {
            Button("Review it again", action: run).buttonStyle(GlassButton(compact: true))
            note
          }
        }
      } else if running {
        Working(title: "Reading the call", text: Self.wait)
      } else {
        VStack(alignment: .leading, spacing: 10) {
          Text("No review yet").font(.heading).foregroundStyle(palette.text)
          Text(offer).font(.reading).foregroundStyle(palette.secondary)
          if !meeting.short, !locked {
            Button("Review this call", action: run).buttonStyle(PrimaryButton(compact: true))
              .padding(.top, 8)
          }
          note
        }
      }
    }
  }

  private static let wait = "This takes a minute or two. You can leave this screen."
  private var offer: String {
    if locked { return "Review it on your Mac." }
    if meeting.short { return "Too little was said on this call to review." }
    return meeting.mixed
      ? "See what the call settled and what it left open. Your own voice isn’t marked in this transcript, so it can’t score you."
      : "See how clear, decisive and concise you were, with the moments that show it."
  }

  @ViewBuilder private var note: some View {
    if let problem { Text(problem).font(.small).foregroundStyle(palette.current) }
  }

  struct Mark: Identifiable {
    let id: String
    let score: Int
    let before: Int?
    let reason: String
  }

  /// The scorecard and the text say the same thing twice, so the lists that the
  /// screen draws itself come out of the text.
  struct Read {
    var marks = [Mark]()
    var goals = [String]()
    var share: Double?
    var body = ""

    init(_ card: Card) {
      let text = MeetingView.withoutTitle(card.body)
      guard let data = card.review, !data.scores.isEmpty else {
        body = text
        return
      }
      var kept = [String]()
      var reasons = [String: String]()
      var inScores = false
      var inGoals = false
      for line in text.components(separatedBy: "\n") {
        if line.hasPrefix("#") {
          let name = line.lowercased()
          inScores = name.hasSuffix("# scores") || name.hasSuffix(" scores")
          inGoals = name.contains("goals") && !data.goals.isEmpty
          // The meeting's name is already on the screen.
          if line.hasPrefix("## "), name.contains("self-review") { continue }
        }
        if inScores {
          if let m = line.firstMatch(of: #/^[-*] +\*\*(\w+):?\*\*:? *\d(?:\.\d)?/5[ .:\u{2013}\u{2014}-]*(.*)$/#) {
            reasons[m.1.lowercased()] = m.2.prefix(1).uppercased() + m.2.dropFirst()
          }
          continue
        }
        if inGoals || line.contains("**Trend vs last meeting:**") { continue }
        kept.append(line)
      }
      body = kept.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
      goals = data.goals
      // A share near nothing or everything means one side was never picked up.
      share = data.talkRatio.flatMap { (0.03...0.97).contains($0) ? $0 : nil }
      marks = ["clarity", "decisiveness", "concision"].compactMap { name in
        guard let score = data.scores[name] else { return nil }
        let change = (data.trend ?? "").lowercased().firstMatch(
          of: try! Regex(name + #" (\d)→\d"#, as: (Substring, Substring).self))
        return Mark(
          id: name.prefix(1).uppercased() + name.dropFirst(), score: Int(score.rounded()),
          before: change.flatMap { Int($0.1) }, reason: reasons[name] ?? "")
      }
    }
  }
}

/// Claude is busy with this meeting on the mini.
struct Working: View {
  let title: String
  let text: String
  @Environment(\.palette) private var palette
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Waveform(active: true, height: 24).padding(.bottom, 4)
      Text(title).font(.heading).foregroundStyle(palette.text)
      Text(text).font(.reading).foregroundStyle(palette.secondary)
    }
    .accessibilityElement(children: .combine)
  }
}

private struct MarkRow: View {
  let mark: ReviewPane.Mark
  @Environment(\.palette) private var palette
  @Environment(\.dynamicTypeSize) private var type
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if type.isAccessibilitySize {
        Text(mark.id).font(.strong).foregroundStyle(palette.text)
        points
        moved
      } else {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Text(mark.id).font(.strong).foregroundStyle(palette.text)
          Spacer(minLength: 0)
          moved
          points
        }
      }
      HStack(spacing: 5) {
        ForEach(1...5, id: \.self) { i in
          Capsule().fill(i <= mark.score ? palette.text : palette.raised).frame(height: 5)
        }
      }
      .accessibilityHidden(true)
      if !mark.reason.isEmpty {
        Text(Markdown.inline(mark.reason)).font(.small).foregroundStyle(palette.secondary)
          .lineSpacing(3).padding(.top, 2).textSelection(.enabled)
      }
    }
    .padding(.vertical, 18)
    .accessibilityElement(children: .combine)
  }
  private var points: some View {
    Text("\(mark.score)/5").font(.heading).foregroundStyle(palette.text).monospacedDigit()
  }
  @ViewBuilder private var moved: some View {
    if let change { Text(change.0).font(.small).foregroundStyle(change.1) }
  }
  private var change: (String, Color)? {
    guard let before = mark.before else { return nil }
    if before == mark.score { return ("same as last time", palette.faint) }
    return before < mark.score
      ? ("up from \(before)", palette.done) : ("down from \(before)", palette.current)
  }
}

private struct ShareRow: View {
  let share: Double
  @Environment(\.palette) private var palette
  @Environment(\.dynamicTypeSize) private var type
  var body: some View {
    let row = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
    VStack(alignment: .leading, spacing: 10) {
      row {
        Text("Your share of the talking").font(.strong).foregroundStyle(palette.text)
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(share, format: .percent.precision(.fractionLength(0))).font(.heading)
          .foregroundStyle(palette.text).monospacedDigit()
      }
      GeometryReader { proxy in
        HStack(spacing: 4) {
          Capsule().fill(palette.text).frame(width: max(5, (proxy.size.width - 4) * share))
          Capsule().fill(palette.raised)
        }
      }
      .frame(height: 5).accessibilityHidden(true)
    }
    .padding(.vertical, 18)
    .accessibilityElement(children: .combine)
  }
}
