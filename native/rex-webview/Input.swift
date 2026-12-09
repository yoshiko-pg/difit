// Mouse, wheel and key synthesis, the key tables and menu routing are adapted from leaf
// (https://github.com/DeepanshuMishraa/leaf, MIT).
import AppKit
import WebKit

extension Surface {
    /// Input keeps capture fast for a while, and opens a short window in which clipboard changes
    /// are taken to be the page's (a copy, a cut, a "copy" button) and reported.
    func noteInput() {
        let now = Date()
        // Changes made while nothing was typed or clicked here belong to other apps.
        if now >= inputUntil { boardCount = NSPasteboard.general.changeCount }
        busyUntil = now.addingTimeInterval(1.2)
        inputUntil = now.addingTimeInterval(2)
    }

    func watchClipboard() {
        lastBoardCheck = Date()
        let board = NSPasteboard.general
        guard board.changeCount != boardCount else { return }
        boardCount = board.changeCount
        if let text = board.string(forType: .string), !text.isEmpty { Output.event("clipboard", ["text": text]) }
    }

    func modifiers(_ value: Any?) -> NSEvent.ModifierFlags {
        var flags: NSEvent.ModifierFlags = []
        for name in value as? [String] ?? [] {
            switch name {
            case "shift": flags.insert(.shift)
            case "ctrl": flags.insert(.control)
            case "alt": flags.insert(.option)
            case "cmd": flags.insert(.command)
            default: break
            }
        }
        return flags
    }

    /// Frame pixels from the top left to window points from the bottom left.
    func point(x: CGFloat, y: CGFloat) -> NSPoint { NSPoint(x: x / scale, y: window.frame.height - y / scale) }

    func mouse(_ o: [String: Any]) {
        let point = point(x: number(o["x"]), y: number(o["y"]))
        let flags = modifiers(o["mods"])
        let button = o["button"] as? String ?? "left"
        let action = o["action"] as? String ?? "move"
        let now = ProcessInfo.processInfo.systemUptime
        let type: NSEvent.EventType
        switch (action, button) {
        case ("down", "right"): type = .rightMouseDown
        case ("down", "middle"): type = .otherMouseDown
        case ("down", _): type = .leftMouseDown
        case ("up", "right"): type = .rightMouseUp
        case ("up", "middle"): type = .otherMouseUp
        case ("up", _): type = .leftMouseUp
        case ("drag", "right"): type = .rightMouseDragged
        case ("drag", "middle"): type = .otherMouseDragged
        case ("drag", _): type = .leftMouseDragged
        default: type = .mouseMoved
        }
        // The terminal reports single presses; AppKit's double and triple clicks are counted here.
        var clicks = 1
        if action == "down" {
            if let last = lastPress, now - last.time < NSEvent.doubleClickInterval,
               abs(last.point.x - point.x) < 5, abs(last.point.y - point.y) < 5 {
                clicks = last.count + 1
            }
            lastPress = (point, now, clicks)
        } else if action == "up", let last = lastPress {
            clicks = last.count
        }
        guard let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: flags, timestamp: now,
                                             windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                                             clickCount: type == .mouseMoved ? 0 : clicks,
                                             pressure: action == "down" || action == "drag" ? 1 : 0) else { return }
        // AppKit routes a posted move by the real pointer, which is never over this window, and
        // WKWebView's own mouseMoved ignores it: WebKit takes moves only from the owner of its
        // tracking area, a private object.
        if type == .mouseMoved {
            let moved = #selector(NSResponder.mouseMoved(with:))
            let owner = web.trackingAreas.lazy.filter { $0.options.contains(.mouseMoved) }
                .compactMap { $0.owner as AnyObject? }.first { $0.responds(to: moved) }
            _ = owner?.perform(moved, with: event)
            return
        }
        // Through the app's queue rather than straight to the window: controls track a press in
        // a loop that reads that queue, and would never see a release sent any other way.
        NSApp.postEvent(event, atStart: false)
    }

    /// Wheel events can only be made through Core Graphics. Made that way they belong to no
    /// window, and AppKit reads their screen position as the position in the window they're
    /// sent to.
    func scroll(x: CGFloat, y: CGFloat, dx: CGFloat, dy: CGFloat, mods: NSEvent.ModifierFlags) {
        let point = point(x: x, y: y)
        guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                               wheel1: Int32((-dy / scale).rounded()), wheel2: Int32((-dx / scale).rounded()),
                               wheel3: 0) else { return }
        cg.location = CGPoint(x: point.x, y: (NSScreen.screens.first?.frame.height ?? 0) - point.y)
        // Continuous, as a trackpad's are: WebKit moves the page by exactly this much at once
        // instead of easing there over several frames.
        cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
        var flags = CGEventFlags()
        if mods.contains(.shift) { flags.insert(.maskShift) }
        if mods.contains(.control) { flags.insert(.maskControl) }
        if mods.contains(.option) { flags.insert(.maskAlternate) }
        if mods.contains(.command) { flags.insert(.maskCommand) }
        cg.flags = flags
        guard let event = NSEvent(cgEvent: cg) else { return }
        window.sendEvent(event)
    }

    /// Named keys: their virtual key code and the character AppKit gives them.
    static let named: [String: (code: UInt16, character: Int)] = [
        "enter": (36, 0x0D), "tab": (48, 0x09), "backspace": (51, 0x7F), "esc": (53, 0x1B), "space": (49, 0x20),
        "left": (123, NSLeftArrowFunctionKey), "right": (124, NSRightArrowFunctionKey),
        "down": (125, NSDownArrowFunctionKey), "up": (126, NSUpArrowFunctionKey),
        "home": (115, NSHomeFunctionKey), "end": (119, NSEndFunctionKey),
        "pageup": (116, NSPageUpFunctionKey), "pagedown": (121, NSPageDownFunctionKey),
        "delete": (117, NSDeleteFunctionKey), "insert": (114, NSHelpFunctionKey),
        "f1": (122, NSF1FunctionKey), "f2": (120, NSF2FunctionKey), "f3": (99, NSF3FunctionKey),
        "f4": (118, NSF4FunctionKey), "f5": (96, NSF5FunctionKey), "f6": (97, NSF6FunctionKey),
        "f7": (98, NSF7FunctionKey), "f8": (100, NSF8FunctionKey), "f9": (101, NSF9FunctionKey),
        "f10": (109, NSF10FunctionKey), "f11": (103, NSF11FunctionKey), "f12": (111, NSF12FunctionKey),
    ]

    /// US layout key codes for typed characters, so shortcuts that read the key code find the key.
    static let keyCodes: [Character: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
        "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
        "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
        "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
        ".": 47, "`": 50, " ": 49,
    ]

    func key(_ name: String, text: String, mods: NSEvent.ModifierFlags) {
        var flags = mods
        let code: UInt16
        let characters: String
        let unmodified: String
        if let key = Surface.named[name], let scalar = UnicodeScalar(key.character) {
            code = key.code
            characters = String(Character(scalar))
            unmodified = characters
            if key.character >= 0xF700 { flags.insert(.function) }
            if (123...126).contains(key.code) { flags.insert(.numericPad) }
        } else if let first = text.first {
            let lower = Character(first.lowercased())
            code = Surface.keyCodes[lower] ?? 0
            unmodified = String(lower)
            if mods.contains(.control), let ascii = lower.asciiValue, (97...122).contains(ascii) {
                characters = String(Character(UnicodeScalar(ascii - 96)))
            } else {
                characters = text
            }
        } else {
            return Log.line("key \(name) ignored")
        }
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
                             timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                             context: nil, characters: characters, charactersIgnoringModifiers: unmodified,
                             isARepeat: false, keyCode: code)
        }
        guard let down = event(.keyDown), let up = event(.keyUp) else { return }
        // The app is never active, so AppKit won't offer chords to the menu bar itself.
        if flags.contains(.command) || flags.contains(.control) {
            if performMenuItem(for: down, in: NSApp.mainMenu) { return }
            if window.performKeyEquivalent(with: down) { return }
        }
        window.sendEvent(down)
        window.sendEvent(up)
    }

    /// Finds the menu item a key event names and performs it, aiming items without a target at
    /// the window's first responder. True when one ran.
    func performMenuItem(for event: NSEvent, in menu: NSMenu?) -> Bool {
        guard let menu else { return false }
        let wanted = event.modifierFlags.intersection([.command, .shift, .option, .control])
        let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
        for item in menu.items {
            if performMenuItem(for: event, in: item.submenu) { return true }
            guard let action = item.action, !item.keyEquivalent.isEmpty else { continue }
            var mask = item.keyEquivalentModifierMask
            if item.keyEquivalent != item.keyEquivalent.lowercased() { mask.insert(.shift) }
            guard item.keyEquivalent.lowercased() == key, mask == wanted else { continue }
            if let target = item.target { return NSApp.sendAction(action, to: target, from: item) }
            return window.firstResponder?.tryToPerform(action, with: item) ?? false
        }
        return false
    }

    /// The menu is never shown; `performMenuItem` walks it to route chords.
    func makeMenu() -> NSMenu {
        let main = NSMenu()
        func submenu(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = NSMenu(title: title)
            items.forEach { holder.submenu?.addItem($0) }
            main.addItem(holder)
        }
        func item(_ title: String, _ action: Selector, _ key: String, _ mods: NSEvent.ModifierFlags = .command,
                  target: AnyObject? = nil) -> NSMenuItem {
            let entry = NSMenuItem(title: title, action: action, keyEquivalent: key)
            entry.keyEquivalentModifierMask = mods
            entry.target = target
            return entry
        }
        submenu("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ])
        // "+" arrives with or without shift depending on how the terminal reports it.
        submenu("View", [
            item("Zoom In", #selector(zoomIn(_:)), "=", target: self),
            item("Zoom In", #selector(zoomIn(_:)), "+", target: self),
            item("Zoom In", #selector(zoomIn(_:)), "+", [.command, .shift], target: self),
            item("Zoom Out", #selector(zoomOut(_:)), "-", target: self),
            item("Actual Size", #selector(resetZoom(_:)), "0", target: self),
        ])
        return main
    }

    /// The person's zoom multiplies the fitted one, so a pane resize keeps their choice, and
    /// "Actual Size" means the size that fits the text to the terminal.
    @objc func zoomIn(_ sender: Any?) {
        userZoom = min(3 / fitZoom, userZoom * 1.1)
        userZoomChanged()
    }
    @objc func zoomOut(_ sender: Any?) {
        userZoom = max(0.5 / fitZoom, userZoom / 1.1)
        userZoomChanged()
    }
    @objc func resetZoom(_ sender: Any?) {
        userZoom = 1
        userZoomChanged()
    }

    /// `insertText` drives React-controlled fields and keeps paste in order with the keys around
    /// it. Where the page declines it, the text goes through the clipboard and cmd+v instead.
    func paste(_ text: String) {
        guard !text.isEmpty else { return }
        pasting = true
        web.callAsyncJavaScript("return document.execCommand('insertText', false, text)", arguments: ["text": text],
                                in: nil, in: .page) { result in
            if case .success(let value) = result, (value as? Bool) == true { return self.pasteDone() }
            Log.line("insertText declined, pasting through the clipboard")
            self.pasteThroughClipboard(text)
            self.pasteDone()
        }
    }

    /// Puts `text` on the clipboard for the moment cmd+v takes, then puts back what was there.
    func pasteThroughClipboard(_ text: String) {
        let board = NSPasteboard.general
        // Pastes in quick succession keep the clipboard from before the first.
        let saved: [NSPasteboardItem]
        if let pending = pasteSnapshot, board.changeCount == pending.ours {
            saved = pending.items
        } else {
            saved = board.pasteboardItems?.map { item in
                let copy = NSPasteboardItem()
                for type in item.types { if let data = item.data(forType: type) { copy.setData(data, forType: type) } }
                return copy
            } ?? []
        }
        board.clearContents()
        board.setString(text, forType: .string)
        let ours = board.changeCount
        boardCount = ours
        pasteSnapshot = (saved, ours)
        key("", text: "v", mods: .command)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            // A later paste restores instead; anything copied since stays.
            guard let pending = self.pasteSnapshot, pending.ours == ours else { return }
            self.pasteSnapshot = nil
            guard board.changeCount == ours else { return }
            board.clearContents()
            if !pending.items.isEmpty { board.writeObjects(pending.items) }
            self.boardCount = board.changeCount
        }
    }
}
