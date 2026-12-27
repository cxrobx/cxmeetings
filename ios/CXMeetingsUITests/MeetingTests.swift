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
  @MainActor func testClosed() {
    let app = XCUIApplication()
    app.launchArguments = ["--fixtures"]
    app.launch()
    let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Launch planning'"))
      .firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 7))
    take("Library")
    row.tap()
    let search = app.textFields["Search transcript"]
    XCTAssertTrue(search.waitForExistence(timeout: 4))
    search.tap()
    search.typeText("bicycle")
    XCTAssertTrue(
      app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'blue bicycle'")).firstMatch
        .exists)
    app.buttons["Coach & cards"].tap()
    XCTAssertTrue(app.staticTexts["Confirm the pickup"].waitForExistence(timeout: 3))
    app.buttons["Back to meetings"].tap()
    app.buttons["Join a Google Meet"].tap()
    let join = app.buttons["Join on the mini"]
    XCTAssertTrue(join.waitForExistence(timeout: 4))
    XCTAssertFalse(join.isEnabled)
    take("Setup")
    let link = app.textFields["Meet link or abc-defg-hij"]
    link.tap()
    link.typeText("abc-defg-hij\n")
    XCTAssertFalse(join.isEnabled)
    let consent = app.switches["consent"].firstMatch
    if !consent.isHittable { app.window.swipeUp() }
    consent.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
    if !join.isHittable { app.window.swipeUp() }
    XCTAssertTrue(join.isEnabled)
    join.tap()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Stop"].isHittable)
    XCTAssertLessThanOrEqual(
      app.buttons["Pause"].frame.height, app.buttons["Stop"].frame.height + 1)
    take("Closed live")
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 4))
    XCTAssertLessThanOrEqual(
      app.buttons["Resume"].frame.height, app.buttons["Stop"].frame.height + 1)
    app.buttons["Resume"].tap()
  }
  @MainActor func testOpen() throws {
    try openDuo(.flat)
    let app = XCUIApplication()
    app.launchArguments = ["--fixtures", "--live"]
    app.launch()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 8))
    XCTAssertGreaterThan(app.window.frame.width, 730)
    XCTAssertTrue(app.textFields["Search transcript"].isHittable)
    let suggest = app.buttons["Suggest what to say"]
    XCTAssertTrue(suggest.isHittable)
    take("Live")
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 4))
    app.buttons["Resume"].tap()
    suggest.tap()
    app.buttons.matching(identifier: "Suggest what to say").allElementsBoundByIndex.last?.tap()
    XCTAssertTrue(app.staticTexts["Next step"].waitForExistence(timeout: 5))
    app.buttons["Stop"].tap()
    app.buttons["Stop and leave"].tap()
    XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 4))
    app.buttons["Done"].tap()
    app.buttons["Clear transcript"].tap()
    XCTAssertTrue(app.staticTexts["New meeting"].waitForExistence(timeout: 4))
    take("Open setup")
  }
}
