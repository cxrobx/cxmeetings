import XCTest
@testable import MeetingCopilot

/// Regression target: `engine.start()` succeeded but the tap never fired for a whole meeting,
/// unnoticed. Pins the capture-health rules.
final class CaptureHealthTests: XCTestCase {

    // MARK: - Mic verdict

    func testMicHealthyAsSoonAsAnyBufferArrives() {
        // One buffer is enough — even before the grace window closes.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 1, elapsed: 0.5, restartsUsed: 0),
            .healthy
        )
    }

    func testMicWaitsOutTheGraceWindowBeforeJudging() {
        // notes4chris's bug in mirror image: a slow start must not be called
        // dead. Nothing may happen before `grace` elapses.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 0, elapsed: 7.9, restartsUsed: 0, grace: 8.0),
            .wait
        )
    }

    func testMicRestartsOnceGraceElapsesWithNoBuffers() {
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 0, elapsed: 8.0, restartsUsed: 0, grace: 8.0),
            .restart
        )
    }

    func testMicGivesUpAfterRestartLadderExhausted() {
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 0, elapsed: 20, restartsUsed: 2, maxRestarts: 2),
            .giveUp
        )
    }

    func testMicSilenceIsNotTreatedAsDeath() {
        // A muted or quiet mic still fires the tap (`mic peak=0.0000`), so the verdict may key
        // only on buffer count, or a good capture is restarted.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 400, elapsed: 60, restartsUsed: 0),
            .healthy
        )
    }

    func testMicRealWorldDeadSessionIsCaught() {
        // The actual failure: ~100s of capture, zero tap callbacks.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(buffers: 0, elapsed: 100, restartsUsed: 0),
            .restart
        )
    }

    func testMicThatStopsMidSessionIsCaught() {
        // 2026-09-25: ~28 s of buffers, then none for the rest of the meeting.
        // One early buffer used to make the mic healthy for good.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(
                buffers: 160, elapsed: 400, restartsUsed: 0, sinceLastBuffer: 5.0, stallGrace: 5.0
            ),
            .restart
        )
    }

    func testMicStillDeliveringIsNotAStall() {
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(
                buffers: 160, elapsed: 400, restartsUsed: 0, sinceLastBuffer: 4.9, stallGrace: 5.0
            ),
            .healthy
        )
    }

    func testMicDeliveringOnlyExactZerosIsCaught() {
        // Buffers still arrive, but not one non-zero sample for 15 s: a
        // denied, hijacked or wedged mic. A quiet room is never exact zero.
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(
                buffers: 900, elapsed: 120, restartsUsed: 0,
                sinceLastBuffer: 0.1, sinceLastSignal: 15, zeroGrace: 15
            ),
            .restart
        )
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(
                buffers: 900, elapsed: 120, restartsUsed: 0,
                sinceLastBuffer: 0.1, sinceLastSignal: 14.9, zeroGrace: 15
            ),
            .healthy
        )
    }

    func testMicStallGivesUpAfterRestartLadderExhausted() {
        XCTAssertEqual(
            AudioCaptureManager.micVerdict(
                buffers: 160, elapsed: 400, restartsUsed: 2, sinceLastBuffer: 30, maxRestarts: 2
            ),
            .giveUp
        )
    }

    // MARK: - Counters

    func testCountersDistinguishNoBuffersFromZeroValuedBuffers() {
        let health = CaptureHealth()
        for _ in 0..<10 { health.recordMic(peak: 0.0) }
        let stats = health.snapshot()
        // Ten silent buffers: the tap IS alive, so buffers must be non-zero
        // while nonZero stays at 0. Collapsing these two would resurrect the
        // exact bug this watchdog exists to catch.
        XCTAssertEqual(stats.micBuffers, 10)
        XCTAssertEqual(stats.micNonZero, 0)
        XCTAssertEqual(stats.meetingBuffers, 0)
    }

    func testResetMicLeavesMeetingCountersIntact() {
        let health = CaptureHealth()
        health.recordMic(peak: 0.5)
        health.recordMeeting(peak: 0.5)
        health.resetMic()
        let stats = health.snapshot()
        // A mic restart must not erase the meeting track's history, or the
        // meeting grace window would silently restart along with it.
        XCTAssertEqual(stats.micBuffers, 0)
        XCTAssertEqual(stats.meetingBuffers, 1)
        XCTAssertEqual(stats.meetingNonZero, 1)
    }
}
