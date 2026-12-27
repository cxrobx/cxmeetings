import ActivityKit
import SwiftUI
import WidgetKit

@main
struct MeetingActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: MeetingAttributes.self) { context in
      HStack(spacing: 12) {
        Image(
          systemName: context.isStale ? "macmini" : context.state.paused ? "pause.fill" : "waveform"
        )
        .font(.title2).foregroundStyle(.red)
        VStack(alignment: .leading, spacing: 3) {
          Text("CXMeetings").font(.headline)
          Text(status(context)).font(.subheadline).foregroundStyle(.secondary)
        }
        Spacer()
        if context.state.deadline > .now {
          Text(timerInterval: Date.now...context.state.deadline, countsDown: true)
            .monospacedDigit().multilineTextAlignment(.trailing).frame(width: 94)
        }
      }.padding()
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Text("CXMeetings").font(.headline) }
        DynamicIslandExpandedRegion(.trailing) {
          if context.state.deadline > .now {
            Text(timerInterval: Date.now...context.state.deadline, countsDown: true)
              .monospacedDigit()
          }
        }
        DynamicIslandExpandedRegion(.bottom) { Text(status(context)) }
      } compactLeading: {
        Image(systemName: "waveform").foregroundStyle(.red)
      } compactTrailing: {
        Image(
          systemName: context.isStale
            ? "questionmark" : context.state.paused ? "pause.fill" : "macmini")
      } minimal: {
        Image(systemName: "waveform").foregroundStyle(.red)
      }
    }
  }

  private func status(_ context: ActivityViewContext<MeetingAttributes>) -> String {
    if context.isStale { return "Open to check the mini" }
    return context.state.paused ? "Paused · time left" : "Mini recording · time left"
  }
}
