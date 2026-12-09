// The <select> interception script is adapted from leaf (https://github.com/DeepanshuMishraa/leaf, MIT).
import AppKit
import WebKit

extension Surface: WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    /// Native menus would open as windows nobody sees, and a context menu's tracking loop would
    /// block the main thread. So `<select>` presses are stopped before WebKit opens its menu and
    /// their options go to the terminal side, and the native context menu is suppressed.
    static let pageScript = """
        (() => {
          let next = 0;
          let current = null;
          document.addEventListener('contextmenu', (event) => event.preventDefault(), true);
          document.addEventListener('mousedown', (event) => {
            const el = event.target && event.target.closest ? event.target.closest('select') : null;
            if (!el || el.multiple || el.size > 1 || el.disabled || event.button !== 0) return;
            event.preventDefault();
            el.focus();
            // Remembered by identity: the answer names a row, wherever the page moves the option.
            current = { id: ++next, el, options: Array.from(el.options) };
            window.webkit.messageHandlers.difitRexSelect.postMessage({
              id: current.id,
              options: current.options.map((o) => (o.label || o.text || '').trim()),
              selected: el.selectedIndex,
            });
          }, true);
          window.__difitRexChoose = (id, index) => {
            if (!current || current.id !== id) return false;
            const { el, options } = current;
            current = null;
            const option = options[index];
            if (!option || option.disabled) return false;
            const at = Array.from(el.options).indexOf(option);
            if (at < 0) return false;
            if (el.selectedIndex === at) return true;
            el.selectedIndex = at;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          };
        })();
        """

    // MARK: navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if closing { return closed?() ?? () }
        let url = webView.url?.absoluteString ?? ""
        Log.line("loaded \(url)")
        Output.event("loaded", ["url": url])
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func failed(_ error: Error) {
        let ns = error as NSError
        // Cancelled loads and navigations this helper stopped to open elsewhere aren't failures.
        if closing || (ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled)
            || (ns.domain == "WebKitErrorDomain" && ns.code == 102) { return }
        Log.line("load failed: \(ns)")
        Output.event("failed", ["message": ns.localizedDescription])
    }

    /// The pane shows difit only. The page renders untrusted content (diffs, markdown), so the main
    /// frame stays on difit's own origin, and anything else is cancelled; a clicked link may
    /// still open in the browser (see `openExternally`).
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame ?? true,
              !isDifit(url), url.absoluteString != "about:blank"
        else { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        openExternally(url, clicked: navigationAction.navigationType == .linkActivated)
    }

    /// `target="_blank"` links and `window.open`: never a second view.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            openExternally(url, clicked: navigationAction.navigationType == .linkActivated)
        }
        return nil
    }

    /// Scheme, host and port all match `DIFIT_REX_URL`: another localhost port is another app.
    func isDifit(_ url: URL) -> Bool {
        func origin(_ url: URL) -> String? {
            guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
            return "\(scheme)://\(host):\(url.port ?? (scheme == "https" ? 443 : scheme == "http" ? 80 : -1))"
        }
        return origin(url) != nil && origin(url) == origin(config.url)
    }

    /// Only a clicked http(s) link reaches the browser: a script can't open things by itself, and
    /// other schemes (file, app URL schemes) would hand untrusted content to other apps.
    func openExternally(_ url: URL, clicked: Bool) {
        let scheme = url.scheme?.lowercased() ?? ""
        guard !closing, clicked, scheme == "http" || scheme == "https" else {
            return Log.line("dropped navigation to \(url.absoluteString) (clicked \(clicked))")
        }
        Log.line("opening \(url.absoluteString) in the default browser")
        NSWorkspace.shared.open(url)
    }

    /// A crashed page comes back by itself, unless it keeps crashing.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        crashes = crashes.filter { now.timeIntervalSince($0) < 30 } + [now]
        Log.line("web content process ended (\(crashes.count) in 30 s)")
        guard crashes.count <= 3 else {
            return Output.event("failed", ["message": "The page's web content process keeps crashing"])
        }
        webView.reload()
    }

    // MARK: dialogs

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
        ask("alert", message, nil) { _, _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        ask("confirm", message, nil) { ok, _ in completionHandler(ok) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
        ask("prompt", prompt, defaultText) { ok, text in completionHandler(ok ? (text ?? defaultText ?? "") : nil) }
    }

    /// The page waits, blocked, until the terminal side answers with a `dialog` op.
    func ask(_ kind: String, _ message: String, _ defaultText: String?, answer: @escaping (Bool, String?) -> Void) {
        if closing { return answer(false, nil) }
        nextDialog += 1
        dialogs[nextDialog] = answer
        var fields: [String: Any] = ["id": nextDialog, "kind": kind, "message": message]
        if let defaultText { fields["default"] = defaultText }
        Output.event("dialog", fields)
    }

    func answerDialog(_ id: Int, ok: Bool, text: String?) {
        guard let answer = dialogs.removeValue(forKey: id) else { return Log.line("dialog \(id) is not open") }
        answer(ok, text)
    }

    func cancelDialogs() {
        let open = dialogs
        dialogs = [:]
        for (_, answer) in open { answer(false, nil) }
    }

    // MARK: <select>

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let id = body["id"] as? NSNumber,
              let options = body["options"] as? [String] else { return }
        Output.event("select", ["id": id.intValue, "options": options,
                                "selected": (body["selected"] as? NSNumber)?.intValue ?? -1])
    }

    /// A negative index, or one for a disabled option, closes the list without a change.
    func choose(_ id: Int, index: Int) {
        web.callAsyncJavaScript("return window.__difitRexChoose(id, index)", arguments: ["id": id, "index": index],
                                in: nil, in: .page) { result in
            if case .failure(let error) = result { Log.line("select \(id) failed: \(error)") }
        }
    }
}
