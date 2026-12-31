#ifndef CWHISPERVAD_H
#define CWHISPERVAD_H

// Umbrella header for the Silero VAD subset of whisper.cpp's C API; re-exports whisper.h wholesale
// to avoid redeclaring types.
// Swift finds whisper.h via /opt/homebrew/include (Package.swift); at runtime
// libwhisper.1.8.3.dylib loads from the bundle's Resources/whisper/lib/ via rpath, the same dylib
// whisper-server uses.

#include <whisper.h>

#endif /* CWHISPERVAD_H */
