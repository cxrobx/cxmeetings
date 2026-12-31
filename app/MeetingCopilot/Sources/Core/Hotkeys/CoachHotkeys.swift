import AppKit
import Carbon.HIToolbox

/// ⌃⌥1/2/3 ask the coach from any app. Carbon hotkeys, so they need no Accessibility grant and the
/// meeting app doesn't receive the key.
/// Control is required: from macOS 15, RegisterEventHotKey refuses Option or Option-Shift only
/// chords.
/// Registered only during a meeting. A clash with an exclusive registrant fails with
/// eventHotKeyExistsErr (-9878), which the caller reports; a non-exclusive one can't be seen and
/// loses the chord meanwhile.
@MainActor
final class CoachHotkeys {
    enum Ask: UInt32, CaseIterable {
        case checkIn = 1
        case missed = 2
        case suggest = 3

        var keyCode: UInt32 {
            switch self {
            case .checkIn: return UInt32(kVK_ANSI_1)
            case .missed: return UInt32(kVK_ANSI_2)
            case .suggest: return UInt32(kVK_ANSI_3)
            }
        }

        var chord: String { "⌃⌥\(rawValue)" }

        var label: String {
            switch self {
            case .checkIn: return "How am I doing?"
            case .missed: return "Missed anything?"
            case .suggest: return "Suggest"
            }
        }
    }

    /// 'MCHK' — tags our hotkey IDs so the handler ignores anyone else's.
    private static let signature: OSType = 0x4D43_484B

    var onPress: ((Ask) -> Void)?
    private var refs: [EventHotKeyRef] = []
    private var handler: EventHandlerRef?

    var isRegistered: Bool { !refs.isEmpty }

    /// Registers all three chords. Returns the chords that could not be
    /// registered, with their status, so the caller can say which are taken.
    @discardableResult
    func register() -> [(Ask, OSStatus)] {
        guard !isRegistered else { return [] }
        installHandlerIfNeeded()
        var failed: [(Ask, OSStatus)] = []
        for ask in Ask.allCases {
            var ref: EventHotKeyRef?
            let status = RegisterEventHotKey(
                ask.keyCode,
                UInt32(controlKey | optionKey),
                EventHotKeyID(signature: Self.signature, id: ask.rawValue),
                GetApplicationEventTarget(),
                OptionBits(kEventHotKeyExclusive),
                &ref
            )
            if status == noErr, let ref {
                refs.append(ref)
            } else {
                failed.append((ask, status))
            }
        }
        return failed
    }

    func unregister() {
        for ref in refs { UnregisterEventHotKey(ref) }
        refs.removeAll()
    }

    private func installHandlerIfNeeded() {
        guard handler == nil else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let context = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetApplicationEventTarget(), { _, event, userData in
            guard let event, let userData else { return OSStatus(eventNotHandledErr) }
            var id = EventHotKeyID()
            let status = GetEventParameter(
                event,
                EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID),
                nil,
                MemoryLayout<EventHotKeyID>.size,
                nil,
                &id
            )
            guard status == noErr, id.signature == CoachHotkeys.signature,
                  let ask = Ask(rawValue: id.id) else { return OSStatus(eventNotHandledErr) }
            let hotkeys = Unmanaged<CoachHotkeys>.fromOpaque(userData).takeUnretainedValue()
            // Carbon dispatches hotkey events on the main thread.
            MainActor.assumeIsolated { hotkeys.onPress?(ask) }
            return noErr
        }, 1, &spec, context, &handler)
    }
}
