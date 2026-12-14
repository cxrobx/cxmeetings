import XCTest
@testable import MeetingCopilot

final class SuggestionAttentionTests: XCTestCase {
    func testLaterSendsOnlyTheActionID() throws {
        let data = try JSONEncoder().encode(ClientMessage.actionLater(actionId: "a"))
        let value = try JSONDecoder().decode([String: String].self, from: data)
        XCTAssertEqual(value, ["type": "action.later", "actionId": "a"])
    }

    func testStreamingAndUrgencyAreDecodedWithoutBreakingOldServers() throws {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let base = #""id":"a","type":"analysis","title":"Costs","description":"Compare","triggerQuote":"Check costs","estimatedDurationSec":10,"state":"suggested","createdAt":"2026-10-01T12:00:00Z""#
        let old = try decoder.decode(ActionSuggestion.self, from: Data(("{" + base + "}").utf8))
        XCTAssertNil(old.attention)
        let json = "{" + base + #","streaming":true,"attention":{"level":"urgent","why":"Time-sensitive"}}"#
        let current = try decoder.decode(ActionSuggestion.self, from: Data(json.utf8))
        XCTAssertEqual(current.attention?.level, "urgent")
        XCTAssertEqual(current.streaming, true)
    }
}
