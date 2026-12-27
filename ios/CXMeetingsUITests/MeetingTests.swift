import XCTest

final class MeetingTests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
    try closeDuo()
  }
  private func take(_ name: String) {
    let a = XCTAttachment(screenshot: duoScreen.screenshot())
    a.name = name
    a.lifetime = .keepAlways
    add(a)
  }
  @MainActor private func launch(_ live: Bool = false) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = live ? ["--fixtures", "--live"] : ["--fixtures"]
    app.launch()
    return app
  }
  @MainActor private func visible(_ app: XCUIApplication, _ value: String) -> XCUIElement {
    app.webViews.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS[c] %@", value)
    ).firstMatch
  }
  @MainActor private func openReplay(_ app: XCUIApplication) {
    let past = app.buttons["View Past Sessions"].firstMatch
    XCTAssertTrue(past.waitForExistence(timeout: 10))
    past.tap()
    let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Launch planning'"))
      .firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 5))
    take("Past sessions")
    row.tap()
    XCTAssertTrue(app.buttons["Back to meetings"].waitForExistence(timeout: 5))
  }
  @MainActor func testClosed() {
    let app = launch()
    openReplay(app)
    XCTAssertTrue(visible(app, "blue bicycle").waitForExistence(timeout: 4))
    take("Closed replay")
    // WebKit exposes aria-pressed controls as toggles on the Duo.
    visible(app, "You only").tap()
    XCTAssertFalse(visible(app, "blue bicycle").exists)
    visible(app, "All speakers").tap()
    XCTAssertTrue(visible(app, "blue bicycle").exists)
    visible(app, "Coach & cards").tap()
    XCTAssertTrue(visible(app, "Key Discussion Points").waitForExistence(timeout: 4))
    XCTAssertFalse(visible(app, "## Key Discussion Points").exists)
    take("Closed cards")
    app.buttons["Back to meetings"].tap()
    app.buttons["New Meeting"].firstMatch.tap()
    let join = app.buttons["Join on the mini"].firstMatch
    XCTAssertTrue(join.waitForExistence(timeout: 4))
    XCTAssertFalse(join.isEnabled)
    take("Setup")
    let link = visible(app, "Meet link or code")
    link.tap()
    link.typeText("abc-defg-hij\n")
    XCTAssertTrue(join.isEnabled)
    if !join.isHittable { app.webViews.firstMatch.swipeUp() }
    join.tap()
    let confirm = app.buttons["Participants informed — Start"].firstMatch
    XCTAssertTrue(confirm.waitForExistence(timeout: 5))
    confirm.tap()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 6))
    XCTAssertTrue(app.buttons["Stop"].isHittable)
    take("Closed live")
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 4))
    app.buttons["Resume"].tap()
  }
  @MainActor func testReplayOpen() throws {
    try openDuo(.flat)
    let app = launch()
    openReplay(app)
    let transcript = visible(app, "blue bicycle")
    let heading = visible(app, "Key Discussion Points")
    XCTAssertTrue(heading.waitForExistence(timeout: 5))
    XCTAssertTrue(transcript.exists)
    XCTAssertLessThan(transcript.frame.maxX, heading.frame.minX)
    take("Open replay")
    visible(app, "Chat about this meeting").tap()
    XCTAssertTrue(visible(app, "What is the deadline?").waitForExistence(timeout: 3))
    take("Chat")
    app.buttons["Close the chat"].firstMatch.tap()
    visible(app, "Stage view").tap()
    XCTAssertTrue(visible(app, "Exit").waitForExistence(timeout: 3))
    visible(app, "Exit").tap()
  }
  @MainActor func testOpen() throws {
    try openDuo(.flat)
    let app = launch(true)
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 8))
    XCTAssertGreaterThan(app.window.frame.width, 730)
    let suggest = app.buttons["Suggest"].firstMatch
    XCTAssertTrue(suggest.isHittable)
    take("Live")
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 4))
    app.buttons["Resume"].tap()
    suggest.tap()
    app.buttons["Suggest what to say"].firstMatch.tap()
    XCTAssertTrue(visible(app, "Next step").waitForExistence(timeout: 5))
    app.buttons["Stop"].tap()
    app.buttons["Stop and leave"].tap()
    XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 4))
    app.buttons["Done"].tap()
    app.buttons["Clear transcript"].tap()
    XCTAssertTrue(app.buttons["View Past Sessions"].firstMatch.waitForExistence(timeout: 4))
    take("Open setup")
  }

  @MainActor func testDesktopWorkspace() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    let past = visible(app, "View Past Sessions")
    XCTAssertTrue(past.waitForExistence(timeout: 14))
    XCTAssertTrue(app.buttons["Open Meet"].firstMatch.exists)
    take("Desktop setup on outside display")
    past.tap()
    let row = visible(app, "Launch planning")
    XCTAssertTrue(row.waitForExistence(timeout: 6))
    row.tap()
    let transcript = visible(app, "blue bicycle")
    XCTAssertTrue(transcript.waitForExistence(timeout: 8))
    try openDuo(.flat)
    defer { try? closeDuo() }
    XCTAssertTrue(visible(app, "Chat").waitForExistence(timeout: 6))
    XCTAssertTrue(transcript.exists)
    take("Desktop replay on inside display")
    visible(app, "Chat").tap()
    XCTAssertTrue(
      visible(app, "About this past meeting").waitForExistence(timeout: 4)
        || app.textViews.firstMatch.exists)
  }

  @MainActor func testWorkspaceLive() throws {
    try openDuo(.flat)
    defer { try? closeDuo() }
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    let link = visible(app, "Meet link or code")
    XCTAssertTrue(link.waitForExistence(timeout: 12))
    link.tap()
    link.typeText("abc-defg-hij\n")
    let consent = visible(app, "informed participants")
    for _ in 0..<5 where !consent.isHittable { app.webViews.firstMatch.swipeUp() }
    consent.tap()
    let start = app.buttons["Start Session"].firstMatch
    if !start.isHittable { app.webViews.firstMatch.swipeUp() }
    start.tap()
    let approve = app.buttons["Participants informed — Start"].firstMatch
    XCTAssertTrue(approve.waitForExistence(timeout: 5))
    approve.tap()
    XCTAssertTrue(app.buttons["Pause"].firstMatch.waitForExistence(timeout: 8))
    XCTAssertTrue(app.buttons["Research"].firstMatch.exists)
    XCTAssertTrue(visible(app, "Blue bicycle").waitForExistence(timeout: 4))
    take("Desktop live on inside display")
    app.buttons["Pause"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Resume"].firstMatch.waitForExistence(timeout: 5))
    app.buttons["Resume"].firstMatch.tap()
    app.buttons["Stop"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Stop and leave"].firstMatch.waitForExistence(timeout: 5))
    app.buttons["Stop and leave"].firstMatch.tap()
    XCTAssertTrue(visible(app, "Session Replay").waitForExistence(timeout: 8))
  }
}
