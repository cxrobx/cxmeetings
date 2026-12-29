import EventKit

/// The iPhone's own calendar, as a second place to find the next Meet call.
/// Read on the phone only. An invite leaves it when the person starts or preps.
@MainActor enum PhoneCalendar {
  private static let store = EKEventStore()
  static var asked: Bool { EKEventStore.authorizationStatus(for: .event) != .notDetermined }
  static var allowed: Bool { EKEventStore.authorizationStatus(for: .event) == .fullAccess }

  static func allow() async -> Bool {
    (try? await store.requestFullAccessToEvents()) == true
  }

  static func upcoming(now: Date = .now) -> [Invite] {
    guard allowed else { return [] }
    let range = store.predicateForEvents(
      withStart: now.addingTimeInterval(-3600), end: now.addingTimeInterval(36 * 3600),
      calendars: nil)
    let iso = ISO8601DateFormatter()
    return store.events(matching: range).compactMap { event in
      guard !event.isAllDay, event.status != .canceled, let link = meet(event) else { return nil }
      return Invite(
        eventUid: event.calendarItemExternalIdentifier, title: event.title ?? "Google Meet",
        description: event.notes.map { String($0.prefix(4000)) }, meetLink: link,
        startsAt: iso.string(from: event.startDate), endsAt: iso.string(from: event.endDate),
        organizerName: event.organizer?.name,
        attendees: (event.attendees ?? []).filter { !$0.isCurrentUser }.prefix(20).map {
          Person(name: $0.name, email: email($0.url))
        })
    }
  }

  private static func email(_ url: URL) -> String? {
    url.scheme == "mailto" ? String(url.absoluteString.dropFirst(7)) : nil
  }

  private static func meet(_ event: EKEvent) -> String? {
    for text in [event.url?.absoluteString, event.location, event.notes].compactMap({ $0 }) {
      if let range = text.range(
        of: "https://meet\\.google\\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}", options: .regularExpression)
      {
        return String(text[range])
      }
    }
    return nil
  }
}
