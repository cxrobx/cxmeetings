import AppKit

/// AppKit copies the evidence image because WKWebView's clipboard API loses the click's user
/// activation across the fetch (server/src/present/evidence.ts).
enum EvidenceClipboard {
    /// Writes the image and returns whether it landed. Data that is not an
    /// image leaves the pasteboard as it was.
    @discardableResult
    static func copy(imageData data: Data, to pasteboard: NSPasteboard = .general) -> Bool {
        guard let image = NSImage(data: data), image.isValid else { return false }
        pasteboard.clearContents()
        return pasteboard.writeObjects([image])
    }
}
