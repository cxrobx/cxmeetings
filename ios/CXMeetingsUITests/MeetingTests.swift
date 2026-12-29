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

  /// The native screens against the real gateway: home in each pose, a prepped
  /// start with consent, the live call, and the notes it leaves behind.
  @MainActor func testCall() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    let edit = app.buttons["Edit prep"].firstMatch
    XCTAssertTrue(edit.waitForExistence(timeout: 14))
    take("Home closed")
    try openDuo(.flat)
    XCTAssertTrue(edit.waitForExistence(timeout: 6))
    sleep(1)
    take("Home wide")
    try turnDuo(.landscapeLeft)
    sleep(2)
    take("Home tall")

    // A finished promise leaves the list and can come back.
    let promise = app.buttons["Mark done: Send Alex the test plan before Thursday"].firstMatch
    promise.tap()
    XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 4))
    XCTAssertFalse(promise.exists)
    app.buttons["Undo"].tap()
    XCTAssertTrue(promise.waitForExistence(timeout: 5))

    try turnDuo(.portrait)
    sleep(2)
    edit.tap()
    let start = app.buttons["I’m on it"].firstMatch
    XCTAssertTrue(start.waitForExistence(timeout: 5))
    take("Setup")
    start.tap()
    // Cancelling the consent starts nothing.
    XCTAssertTrue(app.buttons["Participants informed — Start"].waitForExistence(timeout: 5))
    app.buttons["Cancel"].firstMatch.tap()
    XCTAssertTrue(start.waitForExistence(timeout: 4))
    start.tap()
    app.buttons["Participants informed — Start"].firstMatch.tap()

    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 12))
    XCTAssertTrue(app.staticTexts["Say next"].exists)
    let run = app.buttons["Run"].firstMatch
    XCTAssertTrue(run.waitForExistence(timeout: 12))
    take("Live wide")
    try turnDuo(.landscapeLeft)
    sleep(2)
    take("Live tall")
    try turnDuo(.portrait)
    try closeDuo()
    sleep(2)
    take("Live closed")
    try openDuo(.flat)
    sleep(1)
    run.tap()
    XCTAssertTrue(run.waitForNonExistence(timeout: 5))
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 5))
    app.buttons["Resume"].tap()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
    app.buttons["Chat"].firstMatch.tap()
    XCTAssertTrue(app.webViews.textViews.firstMatch.waitForExistence(timeout: 10))
    take("Chat")
    app.buttons["Close"].firstMatch.tap()

    app.buttons["Stop"].tap()
    app.buttons["Stop and leave"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Follow up and full workspace"].waitForExistence(timeout: 14))
    take("Notes after the call")
    app.buttons["BackButton"].firstMatch.tap()
    let past = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Launch planning'"))
    XCTAssertTrue(past.firstMatch.waitForExistence(timeout: 6))
    past.allElementsBoundByIndex.last?.tap()
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 6))
    take("Notes wide")
    app.buttons["Follow up and full workspace"].tap()
    XCTAssertTrue(visible(app, "blue bicycle").waitForExistence(timeout: 12))
    take("Workspace")
  }
}
