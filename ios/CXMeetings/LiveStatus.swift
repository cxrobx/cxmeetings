import ActivityKit
import Foundation
import UserNotifications

// There is deliberately no transcript, name, link or agenda on the lock screen.
// A local Live Activity becomes stale if iOS suspends this client.
@MainActor final class LiveStatus {
  static let shared = LiveStatus()
  private let notifications = UNUserNotificationCenter.current()
  private let reminder = "io.cxventures.cxmeetings.duo.deadline"
  private var scheduled: Date?
  private var last = Date.distantPast
  private var previous: MeetingAttributes.ContentState?
  private var lastID: String?

  func authorize() async -> Bool {
    let enabled =
      (try? await notifications.requestAuthorization(options: [.alert, .sound])) == true
    UserDefaults.standard.set(enabled, forKey: "deadlineAlerts")
    return enabled
  }

  func update(_ values: [String: Any]) async {
    guard let phase = values["phase"] as? String else { return }
    if phase == "idle" || phase == "ending" || phase == "stopping" {
      if scheduled != nil || lastID != nil || !Activity<MeetingAttributes>.activities.isEmpty {
        notifications.removePendingNotificationRequests(withIdentifiers: [reminder])
        scheduled = nil
        previous = nil
        lastID = nil
        for activity in Activity<MeetingAttributes>.activities {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
      return
    }
    guard phase == "live", let id = values["id"] as? String, UUID(uuidString: id) != nil,
      let ms = values["ends"] as? Double
    else { return }
    let deadline = Date(timeIntervalSince1970: ms / 1000)
    guard deadline > Date(), deadline.timeIntervalSinceNow <= 7300 else { return }
    let state = MeetingAttributes.ContentState(
      paused: values["paused"] as? Bool == true, deadline: deadline)
    if lastID == id && previous == state && Date().timeIntervalSince(last) < 30 { return }
    lastID = id
    previous = state
    last = .now
    if UserDefaults.standard.bool(forKey: "deadlineAlerts"), scheduled != deadline,
      deadline.timeIntervalSinceNow > 300
    {
      let content = UNMutableNotificationContent()
      content.title = "CXMeetings"
      content.body = "Five minutes until the mini’s scheduled stop. Open the meeting to wrap up."
      let trigger = UNTimeIntervalNotificationTrigger(
        timeInterval: deadline.timeIntervalSinceNow - 300, repeats: false)
      try? await notifications.add(
        UNNotificationRequest(identifier: reminder, content: content, trigger: trigger))
      scheduled = deadline
    }
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let content = ActivityContent(
      state: state, staleDate: min(deadline, Date().addingTimeInterval(75)))
    for activity in Activity<MeetingAttributes>.activities where activity.attributes.meeting != id {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    if let active = Activity<MeetingAttributes>.activities.first(where: {
      $0.attributes.meeting == id
    }) {
      await active.update(content)
    } else {
      _ = try? Activity.request(
        attributes: MeetingAttributes(meeting: id), content: content, pushType: nil)
    }
  }
}
