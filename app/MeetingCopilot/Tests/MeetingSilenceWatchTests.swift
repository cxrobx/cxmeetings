import XCTest
@testable import MeetingCopilot

/// A meeting track of exact zeros: a quiet call, or a dead tap? The old
/// watchdog could not tell, so it warned once either way and never repaired.
final class MeetingSilenceWatchTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_000_000)

    /// Drives the watch a second at a time and records what it asked for.
    private struct Rig {
        var watch: MeetingSilenceWatch
        var now: Date
        var buffers = 0
        var nonZero = 0
        var log: [MeetingSilenceWatch.Action] = []

        init(_ start: Date) {
            watch = MeetingSilenceWatch(startedAt: start)
            now = start
        }

        mutating func run(_ seconds: Int, delivering: Bool = true, sound: Bool = false, tone: Bool = false, toneFailed: Bool = false) {
            for _ in 0..<seconds {
                now += 1
                if delivering { buffers += 90 }
                if sound { nonZero += 90 }
                note(watch.tick(now: now, buffers: buffers, nonZero: nonZero, toneHeard: tone, toneFailed: toneFailed))
            }
        }

        mutating func rebuilt(_ result: MeetingSilenceWatch.RebuildResult) {
            note(watch.rebuildFinished(result, now: now))
        }

        private mutating func note(_ action: MeetingSilenceWatch.Action) {
            if action != .none { log.append(action) }
        }
    }

    func testAQuietCallIsNeverWarnedAboutOrRebuilt() {
        // 2026-11-24: zeros for the opening, then a normal call. It warned.
        var rig = Rig(t0)
        rig.run(24)
        XCTAssertEqual(rig.log, [], "still inside the grace")
        rig.run(1)
        rig.run(1, tone: true)
        XCTAssertEqual(rig.log, [.startProbe, .endProbeQuiet])
        rig.run(119)
        XCTAssertEqual(rig.log.count, 2, "asks again only after two minutes")
        rig.run(1)
        XCTAssertEqual(rig.log.last, .startProbe)
    }

    func testADeadTapIsRebuiltAndRecoversWithoutBotheringTheUser() {
        var rig = Rig(t0)
        rig.run(25)
        rig.run(4)
        XCTAssertEqual(rig.log, [.startProbe, .rebuild])
        rig.rebuilt(.succeeded)
        rig.run(1, tone: true)
        XCTAssertEqual(rig.log, [.startProbe, .rebuild, .endProbeQuiet])
    }

    func testATapDeadAfterARebuildWarnsOnceKeepsRetryingAndClears() {
        // A denied permission: a fresh tap delivers zeros too.
        var rig = Rig(t0)
        rig.run(29)
        rig.rebuilt(.succeeded)
        rig.run(4)
        XCTAssertEqual(rig.log, [.startProbe, .rebuild, .endProbeDead(firstTime: true)])
        rig.run(64)
        rig.rebuilt(.succeeded)
        rig.run(4)
        XCTAssertEqual(Array(rig.log.dropFirst(3)), [.startProbe, .rebuild, .endProbeDead(firstTime: false)])
        rig.run(1, sound: true)
        XCTAssertEqual(rig.log.last, .recovered)
    }

    func testAFailedRebuildIsRetriedThoughNoBuffersArrive() {
        var rig = Rig(t0)
        rig.run(29)
        rig.rebuilt(.failed)
        XCTAssertEqual(rig.log.last, .endProbeDead(firstTime: true))
        rig.run(60, delivering: false)
        XCTAssertEqual(rig.log.last, .rebuild, "there is no tap left to deliver buffers")
        rig.rebuilt(.succeeded)
        XCTAssertEqual(rig.log.last, .startProbe, "the tone had been stopped")
        rig.run(1, tone: true)
        XCTAssertEqual(rig.log.last, .recovered)
    }

    func testRealSoundEndsAProbeBeforeAnyRebuild() {
        var rig = Rig(t0)
        rig.run(28)
        rig.run(1, sound: true)
        XCTAssertEqual(rig.log, [.startProbe, .endProbe])
        rig.run(59)
        XCTAssertEqual(rig.log.count, 2, "someone listening quietly is given a minute")
        rig.run(1)
        XCTAssertEqual(rig.log.last, .startProbe)
    }

    func testSoundWhileARebuildFinishesIsNotCalledDead() {
        var rig = Rig(t0)
        rig.run(29)
        rig.run(1, sound: true)
        rig.rebuilt(.succeeded)
        rig.run(10)
        XCTAssertEqual(rig.log, [.startProbe, .rebuild, .endProbe])
    }

    func testAWorkingCallIsLeftAlone() {
        var rig = Rig(t0)
        for _ in 0..<60 {
            rig.run(5, sound: true)
            rig.run(50)
        }
        XCTAssertEqual(rig.log, [])
    }

    func testNoBuffersMeansNothingIsPlayingSoNoTone() {
        // Gotcha #31. A tone here could wake or switch the user's AirPods.
        var rig = Rig(t0)
        rig.run(600, delivering: false)
        XCTAssertEqual(rig.log, [])
    }

    func testAToneThatCannotPlayNeverTriggersARebuild() {
        var rig = Rig(t0)
        rig.run(25)
        rig.run(10, toneFailed: true)
        XCTAssertEqual(rig.log, [.startProbe, .endProbeUntested(firstTime: true)])
    }

    // MARK: - Mask

    func testTheToneIsBlankedAndSpeechIsNot() {
        let mask = ToneMask()
        let tone = Float(TestTone.amplitude)
        XCTAssertFalse(mask.shouldBlank(peak: tone, now: t0), "off: nothing is touched")
        mask.begin()
        XCTAssertFalse(mask.heard)
        XCTAssertFalse(mask.shouldBlank(peak: 0, now: t0))
        XCTAssertFalse(mask.shouldBlank(peak: 0.05, now: t0), "speech passes during a probe")
        XCTAssertFalse(mask.heard, "speech is not the tone")
        XCTAssertTrue(mask.shouldBlank(peak: tone, now: t0))
        XCTAssertTrue(mask.heard)
        mask.end(now: t0)
        XCTAssertTrue(mask.shouldBlank(peak: tone, now: t0 + 0.5), "buffers in flight when the tone stops")
        XCTAssertFalse(mask.shouldBlank(peak: tone, now: t0 + 1.5))
    }
}
