import ActivityKit
import Foundation

struct MeetingAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var paused: Bool
    var deadline: Date
  }
  let meeting: String
}
