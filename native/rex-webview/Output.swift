// Message framing adapted from leaf (https://github.com/DeepanshuMishraa/leaf, MIT).
import Foundation

/// Messages to the terminal side on stdout: a kind byte, the body length as a little-endian
/// u32, then the body. Kind `J` carries one JSON event, kind `F` one frame.
enum Output {
    /// One serial queue, so messages never interleave and frame writes stay off the main thread.
    private static let queue = DispatchQueue(label: "dev.difit.rex-webview.output")

    /// Frame bodies go out as separate writes rather than one concatenated buffer: at Retina
    /// pane sizes the copy would be tens of megabytes per frame.
    static func send(_ kind: Character, _ parts: [Data]) {
        var header = Data([kind.asciiValue ?? 0])
        var length = UInt32(parts.reduce(0) { $0 + $1.count }).littleEndian
        withUnsafeBytes(of: &length) { header.append(contentsOf: $0) }
        queue.async {
            do {
                try FileHandle.standardOutput.write(contentsOf: header)
                for part in parts { try FileHandle.standardOutput.write(contentsOf: part) }
            } catch {
                // The terminal side is gone, and the pane with it.
                Log.line("stdout write failed: \(error)")
                exit(0)
            }
        }
    }

    /// Sends `{"event": name, ...fields}`.
    static func event(_ name: String, _ fields: [String: Any] = [:]) {
        var object = fields
        object["event"] = name
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
        else { return Log.line("could not encode event \(name)") }
        send("J", [data])
    }

    /// Sends a frame: seq, width and height as little-endian u32s, then RGB888 rows top-down.
    static func frame(seq: UInt32, width: Int, height: Int, rgb: Data) {
        var header = Data(capacity: 12)
        for value in [seq, UInt32(width), UInt32(height)] {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { header.append(contentsOf: $0) }
        }
        send("F", [header, rgb])
    }

    /// Exits once everything queued so far is written.
    static func finish(_ code: Int32) -> Never {
        queue.sync {}
        Log.line("exit \(code)")
        exit(code)
    }
}
