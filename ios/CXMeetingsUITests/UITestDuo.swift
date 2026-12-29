import XCTest

/// How far the iPhone Duo simulator is opened, in degrees.
enum DuoPosture: Double {
    case closed = 0
    /// Open, but bent enough that the fold is an active division between the panes.
    case partlyFolded = 130
    case flat = 180
}

/// The first angle to arrive, from whichever thread brings it.
private final class Reading: @unchecked Sendable {
    private let lock = NSLock()
    private var first: Double?
    var degrees: Double? { lock.withLock { first } }
    func set(_ value: Double) { lock.withLock { first = first ?? value } }
}

/// Folds and turns the simulator with the events Device Hub sends, from inside the simulator.
/// XCUIDevice has a hinge too, but the iOS 27.2 simulator ignores it, and naming its class
/// would stop these tests from loading in the MacBook Pro's Xcode 27.0.
/// The events' layout comes from duoctl (github.com/skarol/duoctl, MIT).
private enum Hinge {
    private typealias CreateClient = @convention(c) (CFAllocator?, Int32, CFDictionary?) -> Unmanaged<AnyObject>?
    private typealias Serialize = @convention(c) (CFTypeRef, CFOptionFlags) -> Unmanaged<CFData>?
    private typealias CreateEvent = @convention(c) (CFAllocator?, UInt64, UInt32, UInt32, UInt32, UnsafePointer<UInt8>?, CFIndex, UInt32) -> Unmanaged<AnyObject>?
    private typealias Dispatch = @convention(c) (AnyObject, AnyObject) -> Void

    private static let ioKit = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_NOW)
    private static func symbol<T>(_ name: String, as type: T.Type) throws -> T {
        unsafeBitCast(try XCTUnwrap(dlsym(ioKit, name), "\(name) is missing from this simulator"), to: type)
    }

    /// What this process last set. Unknown at first: a run that was stopped halfway
    /// can leave a shared simulator open or on its side.
    static var angle: Double?
    static var isUpright = false
    static var isOpen: Bool { (angle ?? 0) > 90 }

    static func send(_ source: String, _ type: String, _ values: [Any]) throws {
        let client = try XCTUnwrap(symbol("IOHIDEventSystemClientCreateWithType", as: CreateClient.self)(nil, 4, nil)).takeRetainedValue()
        let serialize = try symbol("IOCFSerialize", as: Serialize.self)
        let event = try symbol("IOHIDEventCreateVendorDefinedEvent", as: CreateEvent.self)
        let dispatch = try symbol("IOHIDEventSystemClientDispatchEvent", as: Dispatch.self)
        for value in values {
            for provider in ["com.apple.Virtualization.VirtualMachines", "com.apple.Virtualization"] {
                let payload: [String: Any] = ["provider": provider, "source": source, "type": type, "value": value]
                let data = try XCTUnwrap(serialize(payload as CFDictionary, 1)).takeRetainedValue() as Data
                let sent = try data.withUnsafeBytes { bytes in
                    try XCTUnwrap(event(nil, mach_absolute_time(), 0xFF61, 0x5B, 0, bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, 0))
                }.takeRetainedValue()
                dispatch(client, sent)
            }
            usleep(16_000)
        }
        usleep(100_000) // Letting go of the client at once can drop the last event.
    }

    /// The angle apps are told, from the source UIKit reads.
    static func read() throws -> Double {
        dlopen("/System/Library/Frameworks/CoreMotion.framework/CoreMotion", RTLD_NOW)
        let type = try XCTUnwrap(NSClassFromString("CMAngleManager") as? NSObject.Type, "This simulator has no hinge")
        let manager = type.init()
        // Not the main queue: an async test is still running on it, so nothing would arrive.
        let reading = Reading()
        let handler: @convention(block) (NSObject?) -> Void = { angle in
            if let value = angle?.value(forKey: "angleDegrees") as? NSNumber { reading.set(value.doubleValue) }
        }
        manager.perform(NSSelectorFromString("startAngleUpdatesToQueue:handler:"), with: OperationQueue(), with: unsafeBitCast(handler, to: AnyObject.self))
        let deadline = Date().addingTimeInterval(5)
        while reading.degrees == nil, Date() < deadline { usleep(20_000) }
        manager.perform(NSSelectorFromString("stopAngleUpdates"))
        return try XCTUnwrap(reading.degrees, "The simulator did not report its hinge angle")
    }

    /// Moves in small steps, like a hand. After a jump the simulator can stop switching displays.
    static func turn(to target: Double) throws {
        let start = try angle ?? read()
        angle = start
        guard abs(start - target) > 1 else { return }
        try send("hinge-slider-control", "range", (1...24).map { step in
            let t = Double(step) / 24
            return start + (target - start) * t * t * (3 - 2 * t)
        })
        angle = target
        let deadline = Date().addingTimeInterval(5)
        while abs(try read() - target) > 5, Date() < deadline { usleep(200_000) }
        XCTAssertEqual(try read(), target, accuracy: 5, "The hinge did not move") // 130 reads as 126.6.
    }
}

/// For setUp: every test starts with the phone closed and upright.
func closeDuo() throws {
    if !Hinge.isUpright { try turnDuo(.portrait) }
    try Hinge.turn(to: 0)
}

/// Turns the phone. Held upright, the open Duo is wide. Turned on its side, it is tall.
/// XCUIDevice.orientation can't turn the open phone, and after a turn it waits a minute for an animation.
func turnDuo(_ orientation: UIDeviceOrientation) throws {
    let name = try XCTUnwrap([UIDeviceOrientation.portrait: "portrait", .landscapeLeft: "landscape-left"][orientation])
    try Hinge.send("orientation-picker-control", "enum", [name])
    Hinge.isUpright = orientation == .portrait
}

/// The display in use, for screenshots.
var duoScreen: XCUIScreen { Hinge.isOpen ? XCUIScreen.screens.last! : .main }

extension XCUIApplication {
    /// Measure, swipe and tap on this in open tests. The app's own frame ignores how the
    /// open Duo is turned, so gestures on `app` itself miss.
    var window: XCUIElement { windows.firstMatch }
}

extension XCTestCase {
    /// Opens the phone for this test. Call it before launching the app.
    func openDuo(_ posture: DuoPosture) throws {
        addTeardownBlock { try closeDuo() }
        try Hinge.turn(to: posture.rawValue)
    }
}
