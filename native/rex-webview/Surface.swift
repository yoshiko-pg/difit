// Off-screen window parking and the capture loop are adapted from leaf
// (https://github.com/DeepanshuMishraa/leaf, MIT).
import Accelerate
import AppKit
import WebKit

/// Reports key and main while the pane has focus, so WebKit draws the caret and focus rings.
/// The app never activates, so AppKit would otherwise treat the window as inactive.
final class PaneWindow: NSWindow {
    var paneFocused = true
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override var isKeyWindow: Bool { paneFocused }
    override var isMainWindow: Bool { paneFocused }
}

struct Config {
    let url: URL
    /// nil follows the system appearance.
    let dark: Bool?
    /// Keeps WebKit's occlusion detection on (`DIFIT_REX_OCCLUSION=on`), an escape hatch in case
    /// the private switch that turns it off misbehaves on some macOS release.
    let occlusion: Bool
    /// The zoom the person set in earlier panes (`DIFIT_REX_USER_ZOOM`); 1 when unset or out of
    /// range. The terminal side stores it rather than the helper, so a run of the smoke test,
    /// which presses the zoom chords, leaves the person's saved zoom alone.
    let userZoom: CGFloat

    static func load() -> Config? {
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["DIFIT_REX_URL"], let url = URL(string: raw), url.scheme != nil else { return nil }
        let dark: Bool? = env["DIFIT_REX_DARK"].map { $0 == "1" }
        var userZoom: CGFloat = 1
        if let saved = env["DIFIT_REX_USER_ZOOM"].flatMap(Double.init), saved.isFinite,
           saved >= minUserZoom, saved <= maxUserZoom {
            userZoom = CGFloat(saved)
        }
        return Config(url: url, dark: dark, occlusion: env["DIFIT_REX_OCCLUSION"] == "on", userZoom: userZoom)
    }

    /// Page zoom and the fitted zoom both stay within 0.5-3, so the person's zoom can't usefully
    /// leave this range.
    static let minUserZoom = 1.0 / 6
    static let maxUserZoom = 6.0
}

/// Turns WebKit snapshots into RGB888 frames at the pane's pixel size, dropping repeats.
/// `WKWebView.takeSnapshot` is the only capture method: it is public API and keeps working with
/// the window off-screen and the display asleep, where window-list capture returns nothing.
final class Capture: @unchecked Sendable {
    private let queue = DispatchQueue(label: "dev.difit.rex-webview.capture")
    /// Read and written only on `queue`.
    private var lastFrame: Data?

    /// Calls `done` on the main thread with the frame, or nil when capture failed or nothing changed.
    @MainActor
    func take(_ web: WKWebView, pixels: CGSize, dark: Bool, done: @escaping @MainActor (Data?) -> Void) {
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = true
        // In points; WebKit renders it at the window's backing scale, so this asks for an image
        // as wide as the pane in pixels rather than scaling a smaller one up.
        config.snapshotWidth = NSNumber(value: Double(pixels.width / max(web.window?.backingScaleFactor ?? 1, 1)))
        web.takeSnapshot(with: config) { image, error in
            guard let cg = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                Log.line("snapshot failed: \(error.map { "\($0)" } ?? "no image")")
                return done(nil)
            }
            self.queue.async {
                let rgb = Capture.rgb(cg, width: Int(pixels.width), height: Int(pixels.height), dark: dark)
                let changed = rgb != nil && rgb != self.lastFrame
                if changed { self.lastFrame = rgb }
                DispatchQueue.main.async { done(changed ? rgb : nil) }
            }
        }
    }

    func forget() { queue.async { self.lastFrame = nil } }

    private static func rgb(_ image: CGImage, width: Int, height: Int, dark: Bool) -> Data? {
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: space,
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
        else { return nil }
        // Transparent page areas would otherwise come out black in a light page.
        ctx.setFillColor(dark ? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1) : CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.interpolationQuality = .medium
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        var src = vImage_Buffer(data: ctx.data, height: vImagePixelCount(height), width: vImagePixelCount(width),
                                rowBytes: ctx.bytesPerRow)
        var rgb = Data(count: width * height * 3)
        let status = rgb.withUnsafeMutableBytes { buf -> vImage_Error in
            var dst = vImage_Buffer(data: buf.baseAddress, height: vImagePixelCount(height),
                                    width: vImagePixelCount(width), rowBytes: width * 3)
            return vImageConvert_RGBA8888toRGB888(&src, &dst, vImage_Flags(kvImageNoFlags))
        }
        return status == kvImageNoError ? rgb : nil
    }
}

@MainActor
final class Surface: NSObject {
    let config: Config
    let window: PaneWindow
    let web: WKWebView
    let capture = Capture()

    /// Window size in points; `pixels` / `scale`.
    var size = NSSize(width: 800, height: 600)
    /// nil until the first `resize`: frames wait for the pane's real size.
    var pixels: CGSize?
    var scale: CGFloat = 1

    var capturing = false
    var unacked: UInt32?
    var seq: UInt32 = 0
    var lastCapture = Date.distantPast
    /// Capture runs at 30 Hz until then, 2 Hz after.
    var busyUntil = Date.distantPast
    /// Clipboard changes are reported only until then: see `watchClipboard`.
    var inputUntil = Date.distantPast
    var boardCount = NSPasteboard.general.changeCount
    var lastBoardCheck = Date.distantPast
    var pasteSnapshot: (items: [NSPasteboardItem], ours: Int)?
    var lastPress: (point: NSPoint, time: TimeInterval, count: Int)?

    /// The zoom the terminal side sets to fit the text, and the person's own on top of it.
    var fitZoom: CGFloat = 1
    var userZoom: CGFloat = 1
    /// A `text` op is inserted by async JavaScript, so input ops that follow it wait here until
    /// it lands, or a key typed after a paste could reach the page first.
    var pasting = false
    var held: [Data] = []

    var dialogs: [Int: (Bool, String?) -> Void] = [:]
    var nextDialog = 0
    var crashes: [Date] = []
    var closing = false
    var closed: (() -> Void)?
    var titleObservation: NSKeyValueObservation?

    init(config: Config) {
        self.config = config
        window = PaneWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: .borderless,
                            backing: .buffered, defer: false)
        let webConfig = WKWebViewConfiguration()
        // Persistent, so difit's local settings survive between panes. The data store is keyed by
        // the bundle id embedded from Info.plist, which is why the helper's file name is fixed.
        webConfig.websiteDataStore = .default()
        webConfig.userContentController.addUserScript(
            WKUserScript(source: Surface.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: webConfig)
        super.init()
        webConfig.userContentController.add(self, name: "difitRexSelect")
        web.navigationDelegate = self
        web.uiDelegate = self
        if #available(macOS 13.3, *) { web.isInspectable = true }
        if let dark = config.dark {
            let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            NSApp.appearance = appearance
            window.appearance = appearance
        }
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.ignoresMouseEvents = true
        window.acceptsMouseMovedEvents = true
        window.isReleasedWhenClosed = false
        window.colorSpace = .sRGB
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        let container = NSView(frame: NSRect(origin: .zero, size: size))
        container.autoresizesSubviews = false
        container.addSubview(web)
        window.contentView = container
        if !config.occlusion { disableOcclusionDetection() }
        place()
        // With `--fit width` no `zoom` op ever comes, so the saved zoom is applied here.
        userZoom = config.userZoom
        applyZoom()
    }

    /// An off-screen window counts as occluded, and WebKit then throttles the page. The switch
    /// is private, so it's called only when present, through a typed IMP: `perform(_:with:)`
    /// would pass an object pointer where a BOOL is expected.
    func disableOcclusionDetection() {
        let selector = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
        guard web.responds(to: selector) else { return Log.line("occlusion: switch missing, left on") }
        typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
        unsafeBitCast(web.method(for: selector), to: Setter.self)(web, selector, false)
        Log.line("occlusion: detection off")
    }

    /// Far off every screen: snapshots don't need the window to be visible.
    func place() {
        window.setFrame(NSRect(x: -32000, y: -32000, width: size.width, height: size.height), display: true)
        web.frame = NSRect(origin: .zero, size: size)
    }

    func start() {
        Output.event("ready", ["protocol": 1])
        Log.line("started on macOS \(ProcessInfo.processInfo.operatingSystemVersionString), url \(config.url), "
            + "dark \(config.dark.map { "\($0)" } ?? "system"), occlusion \(config.occlusion ? "on" : "off")")
        window.orderFrontRegardless()
        window.makeFirstResponder(web)
        titleObservation = web.observe(\.title, options: [.new]) { _, change in
            if let title = change.newValue ?? nil { Output.event("title", ["title": title]) }
        }
        web.load(URLRequest(url: config.url))
        let tick = Timer(timeInterval: 1.0 / 60, repeats: true) { _ in MainActor.assumeIsolated { self.tick() } }
        RunLoop.main.add(tick, forMode: .common)
    }

    // MARK: ops

    static let inputOps: Set<String> = ["mouse", "scroll", "key", "text"]

    /// Ops of protocol 1 (src/cli/rex/helper-protocol.ts has the full list). Added later within it:
    /// `measure` answers with a `metrics` event (the diff font's advance and line height in CSS
    /// pixels, and the page zoom), and `zoom {factor}` sets the zoom that fits the text, which
    /// the person's zoom chords multiply.
    func handle(_ line: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let op = o["op"] as? String
        else { return Log.line("unreadable line: \(String(decoding: line.prefix(200), as: UTF8.self))") }
        if pasting && Surface.inputOps.contains(op) { return held.append(line) }
        if op != "ack" && op != "close" && op != "measure" { noteInput() }
        switch op {
        case "resize": resize(width: number(o["width"]), height: number(o["height"]), scale: number(o["scale"]))
        case "ack":
            if let s = o["seq"] as? NSNumber, s.uint32Value == unacked { unacked = nil }
        case "mouse": mouse(o)
        case "scroll":
            scroll(x: number(o["x"]), y: number(o["y"]), dx: number(o["dx"]), dy: number(o["dy"]), mods: modifiers(o["mods"]))
        case "key": key(o["key"] as? String ?? "", text: o["text"] as? String ?? "", mods: modifiers(o["mods"]))
        case "text": paste(o["text"] as? String ?? "")
        case "focus": focus(o["focused"] as? Bool ?? true)
        case "dialog": answerDialog(Int(number(o["id"])), ok: o["ok"] as? Bool ?? false, text: o["text"] as? String)
        case "select": choose(Int(number(o["id"])), index: Int(number(o["index"])))
        case "measure": measure()
        case "zoom": setFitZoom(number(o["factor"]))
        case "close": close()
        default: Log.line("unknown op \(op), ignored")
        }
    }

    func number(_ value: Any?) -> CGFloat { CGFloat(truncating: (value as? NSNumber) ?? 0) }

    func resize(width: CGFloat, height: CGFloat, scale: CGFloat) {
        guard width >= 1, height >= 1 else { return Log.line("resize to \(width)x\(height) ignored") }
        self.scale = scale > 0 ? scale : 1
        let limit: CGFloat = 16384
        pixels = CGSize(width: min(width, limit).rounded(), height: min(height, limit).rounded())
        size = NSSize(width: max(1, (min(width, limit) / self.scale).rounded()),
                      height: max(1, (min(height, limit) / self.scale).rounded()))
        place()
        capture.forget()
        Log.line("resized to \(pixels.map { "\(Int($0.width))x\(Int($0.height))" } ?? "") pixels at scale \(self.scale)")
    }

    /// Runs the input ops held behind a paste, until one of them is a paste itself.
    func pasteDone() {
        pasting = false
        while !pasting, !held.isEmpty { handle(held.removeFirst()) }
    }

    func setFitZoom(_ factor: CGFloat) {
        guard factor > 0 else { return Log.line("zoom \(factor) ignored") }
        fitZoom = factor
        applyZoom()
    }

    func applyZoom() {
        web.pageZoom = min(3, max(0.5, fitZoom * userZoom))
        Log.line("page zoom \(web.pageZoom) (fit \(fitZoom), user \(userZoom))")
    }

    /// Tells the terminal side, which keeps the person's zoom for the next pane.
    func userZoomChanged() {
        applyZoom()
        Output.event("user_zoom", ["factor": Double(userZoom)])
    }

    /// Measures a long run of digits in the diff table's font: one glyph's width would be rounded.
    /// difit draws the diff after fetching it, so this waits up to 5 s for the table, then
    /// measures a stand-in with the table's classes (an empty diff has no table).
    static let measureScript = """
        const deadline = Date.now() + 5000;
        let table = document.querySelector('table.font-mono');
        while (!table && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          table = document.querySelector('table.font-mono');
        }
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        let host = table;
        if (!host) {
          host = document.createElement('span');
          host.className = 'font-mono text-sm leading-5';
          document.body.appendChild(host);
        }
        const style = getComputedStyle(host);
        const probe = document.createElement('span');
        probe.textContent = '0'.repeat(200);
        for (const name of ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
            'letter-spacing', 'font-feature-settings', 'font-variant-ligatures']) {
          probe.style.setProperty(name, style.getPropertyValue(name));
        }
        Object.assign(probe.style, { position: 'absolute', left: '-100000px', top: '0',
          visibility: 'hidden', whiteSpace: 'pre' });
        document.body.appendChild(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        if (host !== table) host.remove();
        const lineHeight = Number.parseFloat(style.lineHeight);
        return { advance: width / 200, lineHeight: Number.isFinite(lineHeight) ? lineHeight : 0,
          fontSize: Number.parseFloat(style.fontSize), font: style.fontFamily,
          source: table ? 'diff' : 'probe' };
        """

    func measure() {
        web.callAsyncJavaScript(Surface.measureScript, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                guard var fields = value as? [String: Any] else { return Log.line("measure returned \(String(describing: value))") }
                fields["zoom"] = self.web.pageZoom
                Log.line("measured \(fields)")
                Output.event("metrics", fields)
            case .failure(let error):
                Log.line("measure failed: \(error)")
            }
        }
    }

    func focus(_ focused: Bool) {
        guard focused != window.paneFocused else { return }
        window.paneFocused = focused
        // WebKit re-reads `isKeyWindow` when the window says its key state changed.
        NotificationCenter.default.post(
            name: focused ? NSWindow.didBecomeKeyNotification : NSWindow.didResignKeyNotification, object: window)
        NotificationCenter.default.post(
            name: focused ? NSWindow.didBecomeMainNotification : NSWindow.didResignMainNotification, object: window)
    }

    /// Loads about:blank so the page unloads cleanly, then exits once that's done or after 300 ms.
    func close() {
        guard !closing else { return }
        closing = true
        Log.line("closing")
        cancelDialogs()
        closed = {
            Output.event("closed")
            Output.finish(0)
        }
        if let blank = URL(string: "about:blank") { web.load(URLRequest(url: blank)) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.closed?() }
    }

    // MARK: capture loop

    func tick() {
        let now = Date()
        if now < inputUntil, now.timeIntervalSince(lastBoardCheck) >= 0.1 { watchClipboard() }
        guard let pixels, !capturing, unacked == nil, !closing else { return }
        let interval = now < busyUntil || web.isLoading ? 1.0 / 30 : 0.5
        guard now.timeIntervalSince(lastCapture) >= interval * 0.9 else { return }
        capturing = true
        lastCapture = now
        let dark = web.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        capture.take(web, pixels: pixels, dark: dark) { rgb in
            self.capturing = false
            // A frame packed before a resize would be the wrong size for the pane.
            guard let rgb, pixels == self.pixels, !self.closing else { return }
            self.emit(rgb, pixels)
        }
    }

    func emit(_ rgb: Data, _ pixels: CGSize) {
        seq &+= 1
        unacked = seq
        busyUntil = Date().addingTimeInterval(1.2)
        if seq <= 3 || seq % 100 == 0 { Log.line("frame \(seq) \(Int(pixels.width))x\(Int(pixels.height))") }
        Output.frame(seq: seq, width: Int(pixels.width), height: Int(pixels.height), rgb: rgb)
    }
}
