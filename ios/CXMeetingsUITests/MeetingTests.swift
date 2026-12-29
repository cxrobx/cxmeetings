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
    try openDuo(.partlyFolded)
    sleep(2)
    take("Live half")
    try turnDuo(.landscapeLeft)
    sleep(2)
    take("Live tabletop")
    try turnDuo(.portrait)
    try openDuo(.flat)
    sleep(1)
    run.tap()
    XCTAssertTrue(run.waitForNonExistence(timeout: 5))
    app.buttons["Pause"].tap()
    XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 5))
    app.buttons["Resume"].tap()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
    app.buttons["Chat"].firstMatch.tap()
    let ask = app.descendants(matching: .any)["question"].firstMatch
    XCTAssertTrue(ask.waitForExistence(timeout: 6))
    app.buttons["What haven’t we covered?"].tap()
    XCTAssertTrue(says(app, "The meeting reached the chat").waitForExistence(timeout: 10))
    take("Chat in a call")
    app.buttons["Close"].firstMatch.tap()

    app.buttons["Stop"].tap()
    app.buttons["Stop and leave"].firstMatch.tap()
    XCTAssertTrue(app.buttons["To do"].waitForExistence(timeout: 14))
    take("Notes after the call")
    app.buttons["BackButton"].firstMatch.tap()
    let past = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Launch planning'"))
    XCTAssertTrue(past.firstMatch.waitForExistence(timeout: 6))
    past.allElementsBoundByIndex.last?.tap()
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 6))
    take("Notes wide")
    app.buttons["More"].firstMatch.tap()
    app.buttons["Open the Mac dashboard"].firstMatch.tap()
    XCTAssertTrue(visible(app, "blue bicycle").waitForExistence(timeout: 12))
    take("Workspace")
  }

  @MainActor private func says(_ app: XCUIApplication, _ words: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch
  }
  @MainActor private func openPast(_ app: XCUIApplication, _ title: String) {
    // An open promise names its meeting too, after its own words.
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 14))
    for _ in 0..<4 where !row.isHittable { app.window.swipeUp() }
    row.tap()
  }

  /// A past meeting without the web page: review, next steps, a task, the
  /// follow-up email, chat, and notes that have to be written again.
  @MainActor func testMeeting() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    openPast(app, "Launch planning")
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 8))
    take("Notes closed")
    app.buttons["Review"].tap()
    XCTAssertTrue(says(app, "Next time").waitForExistence(timeout: 4))
    XCTAssertTrue(app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'Clarity' AND label CONTAINS 'up from 3'")).firstMatch.exists)
    XCTAssertFalse(says(app, "Trend vs last").exists)
    take("Review closed")

    app.buttons["To do"].tap()
    let room = app.buttons["Mark done: Book the small room for the prototype test"]
    XCTAssertTrue(room.waitForExistence(timeout: 4))
    room.tap()
    let undo = app.buttons["Reopen: Book the small room for the prototype test"]
    XCTAssertTrue(undo.waitForExistence(timeout: 4))
    take("To do closed")

    // Closing the sheet files nothing. Filing keeps its number on the step.
    let more = app.buttons["More for Send Alex the test plan before Thursday"]
    more.tap()
    app.buttons["Make a task"].firstMatch.tap()
    XCTAssertTrue(app.buttons["File in CXTasks"].waitForExistence(timeout: 5))
    take("Task closed")
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(more.waitForExistence(timeout: 5))
    XCTAssertFalse(says(app, "Task T9").exists)
    more.tap()
    app.buttons["Make a task"].firstMatch.tap()
    XCTAssertTrue(app.buttons["File in CXTasks"].waitForExistence(timeout: 5))
    app.buttons["File in CXTasks"].tap()
    let filed = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Task T9001'")).firstMatch
    XCTAssertTrue(filed.waitForExistence(timeout: 8))

    // The email starts from the open steps and only ever becomes a draft.
    let write = app.buttons["Write it"]
    for _ in 0..<4 where !write.isHittable { app.window.swipeUp() }
    write.tap()
    let text = app.descendants(matching: .any)["emailText"].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 6))
    XCTAssertTrue((text.value as? String ?? "").contains("Send Alex the test plan"))
    XCTAssertFalse((text.value as? String ?? "").contains("small room"))
    let save = app.buttons["Save to CXMail drafts"]
    XCTAssertFalse(save.isEnabled)
    app.descendants(matching: .any).matching(NSPredicate(format: "value == 'Choose an account'")).firstMatch.tap()
    app.buttons["alex@example.com"].firstMatch.tap()
    take("Email closed")
    XCTAssertTrue(save.isEnabled)
    save.tap()
    XCTAssertTrue(app.buttons["Open in CXMail"].waitForExistence(timeout: 8))
    app.descendants(matching: .any)["emailTo"].firstMatch.tap()
    app.typeText("sam@example.com")
    XCTAssertTrue(app.buttons["Update the CXMail draft"].waitForExistence(timeout: 4))
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(says(app, "with newer edits here").waitForExistence(timeout: 8))

    // Everything above is on the mini, so a second visit shows it.
    app.buttons["BackButton"].firstMatch.tap()
    try openDuo(.flat)
    openPast(app, "Launch planning")
    app.buttons["To do"].tap()
    XCTAssertTrue(undo.waitForExistence(timeout: 6))
    XCTAssertTrue(filed.waitForExistence(timeout: 6))
    XCTAssertFalse(app.buttons["Transcript"].exists)
    take("To do wide")
    let heard = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Heard on the call'")).firstMatch
    for _ in 0..<4 where !heard.isHittable { app.window.swipeUp() }
    heard.tap()
    sleep(1)
    take("Heard wide")
    app.buttons["Review"].tap()
    sleep(1)
    take("Review wide")
    try openDuo(.partlyFolded)
    sleep(2)
    take("Review half")
    try openDuo(.flat)
    sleep(1)

    app.buttons["Chat"].firstMatch.tap()
    let question = app.descendants(matching: .any)["question"].firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: 6))
    XCTAssertTrue(app.buttons["What did I promise?"].waitForExistence(timeout: 6))
    XCTAssertFalse(says(app, "from the pulse").exists)
    take("Chat empty")
    // Asking a suggestion leaves what is half typed alone.
    question.tap()
    app.typeText("Later")
    app.buttons["What did I promise?"].tap()
    XCTAssertTrue(says(app, "The meeting reached the chat").waitForExistence(timeout: 10))
    XCTAssertEqual(question.value as? String, "Later")
    question.tap()
    app.typeText("Make a task [task]")
    app.buttons["Send"].tap()
    XCTAssertTrue(app.buttons["Check and file"].waitForExistence(timeout: 10))
    take("Chat with a task")
    question.tap()
    app.typeText("Go on [slow]")
    app.buttons["Send"].tap()
    XCTAssertTrue(says(app, "streams slowly").waitForExistence(timeout: 8))
    app.buttons["Stop"].firstMatch.tap()
    XCTAssertTrue(says(app, "Stopped").waitForExistence(timeout: 6))
    app.buttons["Close"].firstMatch.tap()
    app.buttons["BackButton"].firstMatch.tap()

    // Claude was at its limit, so the page offers the notes instead of an error.
    openPast(app, "Vendor call")
    XCTAssertTrue(app.buttons["Write the notes"].waitForExistence(timeout: 6))
    XCTAssertFalse(says(app, "session limit").exists)
    take("No notes wide")
    app.buttons["Write the notes"].tap()
    XCTAssertTrue(says(app, "Writing the notes").waitForExistence(timeout: 4))
    XCTAssertTrue(says(app, "Two hundred units at the current price").waitForExistence(timeout: 14))
    app.buttons["To do"].tap()
    XCTAssertTrue(says(app, "Loading dock hours").waitForExistence(timeout: 5))
    app.buttons["Review"].tap()
    XCTAssertTrue(app.buttons["Review this call"].waitForExistence(timeout: 5))
    app.buttons["BackButton"].firstMatch.tap()
  }

  /// Search in a transcript, settings that stick, and very large text.
  @MainActor func testSettings() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    openPast(app, "Launch planning")
    app.buttons["Transcript"].tap()
    let find = app.textFields["Find in the transcript"]
    XCTAssertTrue(find.waitForExistence(timeout: 6))
    find.tap()
    app.typeText("lift")
    XCTAssertTrue(says(app, "fit the lift").waitForExistence(timeout: 4))
    XCTAssertFalse(says(app, "blue bicycle").exists)
    take("Find closed")
    says(app, "fit the lift").tap()
    XCTAssertTrue(says(app, "Nobody measured it").waitForExistence(timeout: 4))
    take("Found closed")
    app.buttons["BackButton"].firstMatch.tap()

    app.buttons["Settings"].firstMatch.tap()
    let notes = app.switches["File notes in Obsidian"].firstMatch
    XCTAssertTrue(notes.waitForExistence(timeout: 6))
    take("Settings closed")
    let before = notes.value as? String
    notes.switches.firstMatch.exists ? notes.switches.firstMatch.tap() : notes.tap()
    sleep(1)
    XCTAssertNotEqual(notes.value as? String, before)
    app.buttons["BackButton"].firstMatch.tap()
    app.buttons["Settings"].firstMatch.tap()
    XCTAssertTrue(notes.waitForExistence(timeout: 6))
    XCTAssertNotEqual(notes.value as? String, before)
    try openDuo(.flat)
    sleep(1)
    take("Settings wide")
    app.buttons["BackButton"].firstMatch.tap()
    app.buttons["Past meetings"].firstMatch.tap()
    sleep(1)
    take("Library wide")
    app.buttons["Search"].firstMatch.tap()
    XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 4))
    app.typeText("zebra")
    XCTAssertTrue(says(app, "Nothing for “zebra”").waitForExistence(timeout: 4))
    take("Library nothing found")
  }

  /// The largest text iOS has, on the small screen and then the big one.
  @MainActor func testLarge() throws {
    let app = XCUIApplication()
    app.launchArguments = [
      "--desktop-test", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    XCTAssertTrue(app.buttons["Edit prep"].firstMatch.waitForExistence(timeout: 14))
    take("Large home")
    openPast(app, "Launch planning")
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 8))
    take("Large notes")
    show(app, "Review")
    XCTAssertTrue(says(app, "Next time").waitForExistence(timeout: 4))
    take("Large review")
    show(app, "To do")
    let more = app.buttons["More for Send Alex the test plan before Thursday"]
    XCTAssertTrue(more.waitForExistence(timeout: 5))
    take("Large to do")
    more.tap()
    app.buttons["Make a task"].firstMatch.tap()
    XCTAssertTrue(app.descendants(matching: .any)["taskTitle"].firstMatch.waitForExistence(timeout: 5))
    take("Large task")
    app.buttons["Close"].firstMatch.tap()
    let write = app.buttons["Write it"]
    XCTAssertTrue(write.waitForExistence(timeout: 5))
    for _ in 0..<8 where !write.isHittable { app.window.swipeUp() }
    write.tap()
    XCTAssertTrue(app.descendants(matching: .any)["emailText"].firstMatch.waitForExistence(timeout: 6))
    sleep(1)
    take("Large email")
    app.window.swipeUp()
    app.window.swipeUp()
    app.window.swipeUp()
    take("Large email end")
    app.buttons["Close"].firstMatch.tap()
    app.buttons["Chat"].firstMatch.tap()
    XCTAssertTrue(app.descendants(matching: .any)["question"].firstMatch.waitForExistence(timeout: 6))
    take("Large chat")
    app.buttons["Close"].firstMatch.tap()
    app.buttons["BackButton"].firstMatch.tap()
    app.buttons["Settings"].firstMatch.tap()
    XCTAssertTrue(app.switches["Coach"].firstMatch.waitForExistence(timeout: 6))
    take("Large settings")
    app.buttons["BackButton"].firstMatch.tap()
    try openDuo(.flat)
    sleep(1)
    app.window.swipeDown()
    sleep(1)
    take("Large home wide")
    openPast(app, "Launch planning")
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 8))
    take("Large notes wide")
  }
  /// Tabs, or the menu that replaces them when the text is very large.
  @MainActor private func show(_ app: XCUIApplication, _ tab: String) {
    if !app.buttons[tab].firstMatch.exists { app.buttons["Show"].firstMatch.tap() }
    app.buttons[tab].firstMatch.tap()
  }

  private func net(_ state: String) async throws {
    _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:17897/_net/" + state)!)
  }

  @MainActor private func flip(_ toggle: XCUIElement) {
    toggle.switches.firstMatch.exists ? toggle.switches.firstMatch.tap() : toggle.tap()
  }

  /// Saves the email of "Print run" the way the dashboard on the Mac does.
  private func otherMac(_ text: String) async throws {
    struct Row: Decodable { let id: String; let title: String }
    struct Board: Decodable { let emailRev: Int }
    func call(_ path: String, _ body: [String: Any]? = nil) async throws -> Data {
      var request = URLRequest(url: URL(string: "http://127.0.0.1:17897/v1/" + path)!)
      request.setValue("ios-v1", forHTTPHeaderField: "X-CXMeetings")
      if let body {
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
      }
      let (data, response) = try await URLSession.shared.data(for: request)
      XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
      return data
    }
    let rows = try JSONDecoder().decode([Row].self, from: await call("library"))
    let query = "?session=" + (rows.first { $0.title == "Print run" }?.id ?? "")
    let board = try JSONDecoder().decode(Board.self, from: await call("desk/present/follow-up/board" + query))
    _ = try await call(
      "desk/present/follow-up/email" + query,
      ["text": text, "account": "", "to": "", "subject": "Print run", "rev": board.emailRev, "by": "mac", "seq": 1])
  }

  /// The connection drops in the middle of everything that saves. Nothing may be
  /// lost, and nothing may happen twice.
  @MainActor func testNetwork() async throws {
    addTeardownBlock { try await self.net("up") }
    let app = XCUIApplication()
    app.launchArguments = ["--desktop-test"]
    app.launch()
    openPast(app, "Print run")
    XCTAssertTrue(app.staticTexts["Decisions"].waitForExistence(timeout: 8))

    // A question that never left waits here, and is asked once.
    app.buttons["Chat"].firstMatch.tap()
    let question = app.descendants(matching: .any)["question"].firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: 6))
    sleep(1)
    try await net("down")
    question.tap()
    app.typeText("Who owns the color")
    app.buttons["Send"].tap()
    XCTAssertTrue(says(app, "Not sent").waitForExistence(timeout: 20))
    take("Chat not sent")
    app.buttons["Try again"].tap()
    XCTAssertTrue(says(app, "Not sent").waitForExistence(timeout: 20))
    try await net("up")
    sleep(1)
    app.buttons["Try again"].tap()
    XCTAssertTrue(says(app, "The meeting reached the chat").waitForExistence(timeout: 12))
    XCTAssertEqual(count(app, "Who owns the color"), 1)
    XCTAssertFalse(says(app, "Not sent").exists)

    // Closing the sheet right behind a question keeps it, and what was typed next.
    try await net("down")
    question.tap()
    app.typeText("When does the paper arrive")
    app.buttons["Send"].tap()
    question.tap()
    app.typeText("And the ink")
    app.buttons["Close"].firstMatch.tap()
    sleep(2)
    app.buttons["Chat"].firstMatch.tap()
    XCTAssertTrue(says(app, "Not sent").waitForExistence(timeout: 20))
    XCTAssertEqual(question.value as? String, "And the ink")
    take("Chat kept")
    try await net("up")
    sleep(1)
    app.buttons["Try again"].tap()
    XCTAssertTrue(says(app, "Not sent").waitForNonExistence(timeout: 12))
    XCTAssertEqual(count(app, "When does the paper arrive"), 1)
    let send = app.buttons["Send"]
    XCTAssertTrue(send.waitForExistence(timeout: 12))
    send.tap()
    XCTAssertTrue(app.staticTexts["And the ink"].waitForExistence(timeout: 6))
    XCTAssertTrue(send.waitForExistence(timeout: 12))

    // This one arrives, but the phone never hears so.
    try await net("deaf")
    question.tap()
    app.typeText("Is the lift measured")
    app.buttons["Send"].tap()
    XCTAssertTrue(says(app, "Not sent").waitForExistence(timeout: 20))
    try await net("up")
    XCTAssertTrue(says(app, "Not sent").waitForNonExistence(timeout: 20))
    XCTAssertEqual(count(app, "Is the lift measured"), 1)
    app.buttons["Close"].firstMatch.tap()

    // Filing a task: first the draft's answer is lost, then the receipt.
    app.buttons["To do"].tap()
    let filed = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Task T9'"))
    for (n, step) in [
      "Approve the first sheet with Dana", "Book the slot at the printer",
    ].enumerated() {
      let more = app.buttons["More for " + step]
      XCTAssertTrue(more.waitForExistence(timeout: 5))
      more.tap()
      app.buttons["Make a task"].firstMatch.tap()
      let file = app.buttons["File in CXTasks"]
      XCTAssertTrue(file.waitForExistence(timeout: 5))
      try await net(n == 0 ? "deaf?task/pulse" : "deaf?task/file")
      file.tap()
      if n == 0 {
        XCTAssertTrue(says(app, "it won’t be filed twice").waitForExistence(timeout: 12))
        take("Task not filed")
        try await net("up")
        file.tap()
      }
      XCTAssertTrue(file.waitForNonExistence(timeout: 12))
      try await net("up")
      XCTAssertTrue(filed.element(boundBy: n).waitForExistence(timeout: 6))
    }
    XCTAssertEqual(filed.count, 2)

    // A first try that got through keeps its own words, and the sheet says so.
    let heard = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Heard on the call'")).firstMatch
    for _ in 0..<4 where !heard.isHittable { app.window.swipeUp() }
    heard.tap()
    let promise = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More for Book the slot this'")).firstMatch
    XCTAssertTrue(promise.waitForExistence(timeout: 5))
    for _ in 0..<4 where !promise.isHittable { app.window.swipeUp() }
    promise.tap()
    app.buttons["Make a task"].firstMatch.tap()
    let file = app.buttons["File in CXTasks"]
    XCTAssertTrue(file.waitForExistence(timeout: 5))
    file.tap()
    XCTAssertTrue(file.waitForNonExistence(timeout: 12))
    XCTAssertTrue(filed.element(boundBy: 2).waitForExistence(timeout: 6))
    for _ in 0..<4 { app.window.swipeDown() }

    // A tick the mini never got goes back, and says so.
    try await net("down")
    app.buttons["Mark done: Book the slot at the printer"].tap()
    XCTAssertTrue(says(app, "Couldn’t save that on the mini").waitForExistence(timeout: 12))
    XCTAssertTrue(app.buttons["Mark done: Book the slot at the printer"].exists)
    try await net("up")

    // Closing the email can't lose words, and folding keeps it open.
    let write = app.buttons["Write it"]
    for _ in 0..<6 where !write.isHittable { app.window.swipeUp() }
    write.tap()
    let to = app.descendants(matching: .any)["emailTo"].firstMatch
    XCTAssertTrue(to.waitForExistence(timeout: 6))
    try await net("down")
    to.tap()
    app.typeText("sam@example.com")
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Keep editing"].waitForExistence(timeout: 20))
    take("Email not saved")
    app.buttons["Keep editing"].tap()
    try openDuo(.flat)
    sleep(2)
    XCTAssertEqual(to.value as? String, "sam@example.com")
    take("Email wide")
    try closeDuo()
    sleep(2)
    XCTAssertEqual(to.value as? String, "sam@example.com")
    try await net("up")
    app.buttons["Close"].firstMatch.tap()
    let reopen = app.buttons["Open the draft"]
    XCTAssertTrue(reopen.waitForExistence(timeout: 12))
    reopen.tap()
    XCTAssertTrue(to.waitForExistence(timeout: 6))
    XCTAssertEqual(to.value as? String, "sam@example.com")

    // Closing one that never opened leaves the saved one alone.
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(reopen.waitForExistence(timeout: 12))
    try await net("down")
    reopen.tap()
    XCTAssertTrue(app.staticTexts["Couldn’t open the draft"].waitForExistence(timeout: 20))
    take("Email out of reach")
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(reopen.waitForExistence(timeout: 5))
    try await net("up")
    reopen.tap()
    XCTAssertTrue(to.waitForExistence(timeout: 6))
    XCTAssertEqual(to.value as? String, "sam@example.com")

    // The Mac saves the same email while it is open here. Neither one is lost
    // without being asked about.
    try await otherMac("From the Mac")
    let text = app.descendants(matching: .any)["emailText"].firstMatch
    to.tap()
    app.typeText(",dana@example.com")
    XCTAssertTrue(app.buttons["Keep mine"].waitForExistence(timeout: 12))
    take("Email clash")
    app.buttons["Keep mine"].tap()
    sleep(2)
    XCTAssertFalse(app.buttons["Keep mine"].exists)
    try await otherMac("From the Mac again")
    to.tap()
    app.typeText("x")
    let other = app.buttons["Use the other one"]
    XCTAssertTrue(other.waitForExistence(timeout: 12))
    // It can't arrive yet, so this one stays, and the question comes back.
    let mine = to.value as? String
    XCTAssertEqual(mine?.filter { $0 == "x" }.count, 3)
    try await net("down")
    other.tap()
    XCTAssertTrue(says(app, "Your version is still here").waitForExistence(timeout: 20))
    XCTAssertEqual(to.value as? String, mine)
    try await net("up")
    XCTAssertTrue(other.waitForExistence(timeout: 20))
    other.tap()
    let theirs = expectation(for: NSPredicate(format: "value == 'From the Mac again'"), evaluatedWith: text)
    await fulfillment(of: [theirs], timeout: 8)
    app.buttons["Close"].firstMatch.tap()
    app.buttons["BackButton"].firstMatch.tap()

    // A setting that never arrived goes back and says so. One that did stays.
    app.buttons["Settings"].firstMatch.tap()
    let coach = app.switches["Coach"].firstMatch
    XCTAssertTrue(coach.waitForExistence(timeout: 6))
    let before = coach.value as? String
    try await net("down")
    flip(coach)
    XCTAssertTrue(says(app, "Couldn’t save that on the mini").waitForExistence(timeout: 20))
    XCTAssertEqual(coach.value as? String, before)
    try await net("deaf?desk/settings")
    flip(coach)
    sleep(1)
    try await net("up")
    let kept = expectation(for: NSPredicate(format: "value != %@", before ?? ""), evaluatedWith: coach)
    await fulfillment(of: [kept], timeout: 30)
    app.buttons["BackButton"].firstMatch.tap()

    // Out of reach when the app opens, then back without a tap.
    app.terminate()
    try await net("down")
    app.launch()
    sleep(4)
    take("Mini out of reach")
    try await net("up")
    XCTAssertTrue(app.buttons["Edit prep"].firstMatch.waitForExistence(timeout: 30))
  }
  @MainActor private func count(_ app: XCUIApplication, _ words: String) -> Int {
    app.staticTexts.matching(NSPredicate(format: "label == %@", words)).count
  }
}
