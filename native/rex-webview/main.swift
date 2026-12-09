// difit-rex-webview: renders a difit page in an off-screen WKWebView for a Rex terminal pane.
// Ops arrive on stdin as JSON lines; events and frames leave on stdout (see Output.swift).
import AppKit

// A closed stdout must surface as a write error, handled in Output, not kill the process.
signal(SIGPIPE, SIG_IGN)

guard let config = Config.load() else {
    Log.line("DIFIT_REX_URL is missing or not a URL")
    Output.event("failed", ["message": "DIFIT_REX_URL is missing or not a URL"])
    Output.finish(1)
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    // Never in the Dock, the app switcher or the menu bar, and never takes focus from the terminal.
    app.setActivationPolicy(.prohibited)
    let surface = Surface(config: config)
    app.mainMenu = surface.makeMenu()

    // Any menu that opens anyway (a keyboard-opened <select>, say) runs a modal tracking loop in a
    // window nobody can see; close it at once.
    NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main) { note in
        MainActor.assumeIsolated { (note.object as? NSMenu)?.cancelTrackingWithoutAnimation() }
    }

    // Reads stdin on its own thread: blocking reads keep line splitting simple, and the main thread
    // must stay free for WebKit.
    Thread.detachNewThread {
        var pending = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while true {
            let count = read(STDIN_FILENO, &buffer, buffer.count)
            if count < 0 && errno == EINTR { continue }
            if count <= 0 {
                Log.line("stdin closed")
                exit(0)
            }
            pending.append(contentsOf: buffer[0..<count])
            while let end = pending.firstIndex(of: UInt8(ascii: "\n")) {
                let line = Data(pending[pending.startIndex..<end])
                pending.removeSubrange(pending.startIndex...end)
                if !line.isEmpty { DispatchQueue.main.async { surface.handle(line) } }
            }
        }
    }

    // Reparented means the terminal side died without closing stdin (a grandchild may hold it).
    let parent = getppid()
    let watch = Timer(timeInterval: 1, repeats: true) { _ in
        if getppid() != parent {
            Log.line("parent \(parent) gone")
            exit(0)
        }
    }
    RunLoop.main.add(watch, forMode: .common)

    DispatchQueue.main.async { surface.start() }
    app.run()
}
