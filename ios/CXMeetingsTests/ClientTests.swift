import XCTest

@testable import CXMeetings

final class ClientTests: XCTestCase {
  func testConsentAndRoom() {
    var draft = Setup()
    draft.link = "https://meet.google.com/abc-defg-hij?authuser=0"
    XCTAssertEqual(draft.code, "abc-defg-hij")
    XCTAssertNil(draft.request)
    draft.informed = true
    XCTAssertEqual(draft.request?["code"] as? String, "abc-defg-hij")
    XCTAssertFalse(draft.save)
    for bad in [
      "http://meet.google.com/abc-defg-hij", "https://meet.google.com.invalid/abc-defg-hij",
      "https://a@meet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hij/other",
      "voice",
    ] {
      draft.link = bad
      XCTAssertNil(draft.request)
    }
  }
  func testSplit() {
    XCTAssertNil(Spread.resolve(size: CGSize(width: 430, height: 870), fold: nil))
    let hinge = CGRect(x: 396, y: 0, width: 32, height: 700)
    let layout = Spread.resolve(size: CGSize(width: 824, height: 700), fold: hinge)
    XCTAssertEqual(layout?.left, 396)
    XCTAssertEqual(layout?.gap, 32)
  }

  @MainActor func testPackagedMacDashboard() throws {
    let page = try DashboardPage.bundled.get()
    XCTAssertTrue(page.html.contains("id=\"statPace\""))
    XCTAssertTrue(page.html.contains("data:font/woff2;base64,"))
    XCTAssertTrue(page.html.contains("default-src 'none'"))
    XCTAssertFalse(page.html.contains("onclick="))
    XCTAssertFalse(page.html.contains("@@SCRIPT@@"))
    XCTAssertTrue(page.script.contains("window.duoUpdate"))
    XCTAssertEqual(Spread.resolve(size: CGSize(width: 910, height: 660), fold: nil)?.left, 260)
  }
}

final class DesktopTests: XCTestCase {
  func testDashboardBoundary() throws {
    let root = DashboardOrigin.root
    XCTAssertTrue(DashboardOrigin.matches(root.appending(path: "present")))
    XCTAssertFalse(DashboardOrigin.matches(try XCTUnwrap(URL(string: "https://meet.google.com/"))))
    XCTAssertFalse(
      DashboardOrigin.matches(try XCTUnwrap(URL(string: "http://localhost:17890/present"))))
    XCTAssertTrue(DashboardOrigin.reader(root.appending(path: "present/action/abc-123/view")))
    XCTAssertFalse(DashboardOrigin.reader(root.appending(path: "present/action/abc-123/publish")))
    XCTAssertFalse(DashboardOrigin.reader(root.appending(path: "present/evidence/3/file")))
  }
}
