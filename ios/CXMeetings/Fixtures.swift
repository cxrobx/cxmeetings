#if DEBUG && targetEnvironment(simulator)
  import Foundation

  @MainActor final class Fixtures: Transport {
    var current: Meeting?
    var examples: [Meeting]
    init() {
      let now = Date.now.timeIntervalSince1970 * 1000 - 3_600_000
      let rows = [
        "Let’s confirm the launch date before we send out invitations.",
        "We can ship the blue bicycle by Friday if the courier picks it up today.",
        "I can follow up with the courier. Can we confirm the time by noon?",
        "Yes, I’ll check with the warehouse and send the details.",
      ]
      examples = ["Launch planning", "Studio review", "Campaign kickoff"].enumerated().map {
        n, title in
        let start = now - Double(n) * 86_400_000
        let segments = rows.enumerated().map { i, line in
          Segment(
            id: String(i), text: line, timestamp: start + Double(i) * 27000,
            label: i % 2 == 0 ? "You" : "Meeting", source: i % 2 == 0 ? "mic" : "meeting")
        }
        return Meeting(
          id: UUID().uuidString, title: title, source: n == 1 ? "Duo" : "Mac", startedAt: start,
          endedAt: start + 840000, count: 4, agenda: "Confirm delivery and review the launch plan.",
          segments: segments,
          cards: [
            Card(
              id: "a", type: "Coach", title: "Confirm the pickup",
              body: "Who will let the team know once the courier confirms?", at: start + 35000)
          ])
      }
      if CommandLine.arguments.contains("--live") { start() }
    }
    func start() {
      var item = examples[0]
      item.phase = "live"
      item.endedAt = nil
      item.ends = item.startedAt! + 5_400_000
      item.heard = true
      item.paused = false
      item.save = false
      item.message = "The mini is receiving speech."
      current = item
    }
    func send(_ path: String, body: [String: Any]?) async throws -> Data {
      let encoder = JSONEncoder()
      switch path {
      case "library": return try encoder.encode(examples)
      case "start": start()
      case "stop":
        current?.phase = "ended"
        current?.message = "Stopped."
      case "clear": current = nil
      case "pause":
        current?.paused = true
        current?.message = "Transcription paused."
      case "resume":
        current?.paused = false
        current?.message = "The mini is receiving speech."
      case "ask":
        return try encoder.encode(
          Card(
            id: UUID().uuidString, type: "Coach", title: "Next step", body: "Agree on a deadline.",
            at: Date.now.timeIntervalSince1970 * 1000))
      default:
        if let item = examples.first(where: { path == "library/" + $0.id }) {
          return try encoder.encode(item)
        }
      }
      return try encoder.encode(
        Status(account: "test@example.invalid", phase: current?.phase ?? "idle", active: current))
    }
  }
#endif
