import Foundation

/// Lines for the file named by `DIFIT_REX_LOG`. Writes are synchronous so the lines logged just
/// before `exit` reach the file.
enum Log {
    private static let start = Date()
    private static let lock = NSLock()
    private static let handle: FileHandle? = {
        guard let path = ProcessInfo.processInfo.environment["DIFIT_REX_LOG"], !path.isEmpty else { return nil }
        FileManager.default.createFile(atPath: path, contents: nil)
        return FileHandle(forWritingAtPath: path)
    }()

    static func line(_ text: @autoclosure () -> String) {
        guard let handle else { return }
        let data = Data("\(String(format: "%9.3f", Date().timeIntervalSince(start))) \(text())\n".utf8)
        lock.lock()
        defer { lock.unlock() }
        try? handle.write(contentsOf: data)
    }
}
