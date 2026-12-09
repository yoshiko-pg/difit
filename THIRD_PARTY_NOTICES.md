# Third-party notices

## leaf

The Rex pane helper in `native/rex-webview/` adapts code from
[leaf](https://github.com/DeepanshuMishraa/leaf):

- `Surface.swift`: off-screen window parking and the capture loop
- `Input.swift`: mouse, wheel and key synthesis, the key tables and menu routing
- `WebDelegate.swift`: the `<select>` interception script
- `Output.swift`: message framing

The Rex plugin and its installer follow leaf's plugin in the same way:

- `lua/difit/init.lua`: the focused pane's directory lookup and the split it opens
- `src/cli/rex/install.ts`: the marked block in Rex's `init.lua` and its plugin-version line

```
MIT License

Copyright (c) 2026 Deepanshu Mishra

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
