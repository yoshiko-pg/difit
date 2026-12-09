<h1 align="center">
  <img src="public/logo.png" alt="difit" width="260">
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/difit"><img src="https://img.shields.io/npm/v/difit.svg" alt="npm version"></a>
  <a href="https://github.com/yoshiko-pg/difit/actions/workflows/pr.yml"><img src="https://github.com/yoshiko-pg/difit/actions/workflows/pr.yml/badge.svg" alt="CI"></a>
</p>

<p align="center">
  English | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">简体中文</a> | <a href="./README.ko.md">한국어</a>
</p>

![difit screenshot](docs/images/screenshot.png)

**difit** is a CLI tool that lets you view and review local git diffs with a GitHub-style viewer. In addition to clean visuals, comments can be copied as prompts for AI. The local code review tool for the AI era!

## ⚡ Quick Start

Try it first

```bash
npx difit  # View the latest commit diff in WebUI
```

Install and use

```bash
npm install -g difit
difit  # View the latest commit diff in WebUI
```

Enable use from AI agents

```bash
npx skills add yoshiko-pg/difit # Add the Skills to your agent
```

Installed skills include:

- `difit`: ask the user for a review in the difit viewer when the user explicitly opts in to difit
- `difit-review`: review a specific diff or PR and show the findings inside the difit viewer, when the user explicitly asks for difit

## 🚀 Usage

### Basic Usage

```bash
difit <target>                    # View single commit diff
difit <target> [compare-with]     # Compare two commits/branches
```

### Single commit review

```bash
difit          # HEAD (latest) commit
difit 6f4a9b7  # Specific commit
difit feature  # Latest commit on feature branch
```

### Compare two commits

```bash
difit @ main         # Compare with main branch (@ is alias for HEAD)
difit feature main   # Compare branches
difit . origin/main  # Compare working directory with remote main
```

### Special Arguments

difit supports special keywords for common diff scenarios:

```bash
difit .        # All uncommitted changes (staging area + unstaged)
difit staged   # Staging area changes
difit working  # Unstaged changes only
```

### GitHub PR

```bash
difit --pr https://github.com/owner/repo/pull/123
```

`--pr` mode fetches patches by running `gh pr diff --patch` under the hood.
It also imports unresolved inline review threads from the PR so they appear as startup comments in difit.

Authentication is handled by GitHub CLI:

1. **Login once** (recommended): `gh auth login`
2. **Token-based auth** (CI/non-interactive): set `GH_TOKEN` or `GITHUB_TOKEN`

#### GitHub Enterprise Server

For Enterprise Server PRs, authenticate GitHub CLI against your Enterprise host:

1. `gh auth login --hostname YOUR-ENTERPRISE-SERVER`
2. Or set `GH_HOST=YOUR-ENTERPRISE-SERVER` with `GH_TOKEN`/`GITHUB_TOKEN`

### Initial Comments

You can inject initial review comments when launching difit:

```bash
difit --comment '{"type":"thread","filePath":"src/example.ts","position":{"side":"new","line":10},"body":"The background for this change is..."}'
```

`--comment` is repeatable and accepts either a single JSON object or a JSON array. Supported types:

- `thread`: create a new thread at the specified diff position
- `reply`: add a reply to the latest existing thread at the same diff position

If the same comment already exists, difit skips importing it.

### Stdin

By using a pipe to pass unified diffs via stdin, you can view diffs from any tool with difit.

```bash
# View diffs from other tools
diff -u file1.txt file2.txt | difit

# Review saved patches
cat changes.patch | difit

# Compare against merge base
git diff --merge-base main feature | difit

# Review an entire existing file as newly added
git diff -- /dev/null path/to/file | difit

# Explicit stdin mode
git diff --cached | difit -
```

Stdin mode is selected with intent-first rules:

- `-` explicitly enables stdin mode
- If positional arguments (`<target>` / `[compare-with]`) or `--pr` are provided, difit treats the command as Git/PR mode and does not auto-read stdin
- Auto stdin detection applies only when no explicit mode is selected and stdin is a pipe/file/socket

## ⚙️ CLI Options

| Flag                  | Default         | Description                                                                                             |
| --------------------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `<target>`            | HEAD            | Commit hash, tag, HEAD~n, branch, or special arguments                                                  |
| `[compare-with]`      | -               | Optional second commit to compare with (shows diff between the two)                                     |
| `--merge-base`        | false           | Resolve the base revision with `git merge-base` before diffing (Git revision mode only)                 |
| `--pr <url>`          | -               | GitHub PR URL to review (e.g., https://github.com/owner/repo/pull/123)                                  |
| `--comment <json>`    | -               | Inject initial comments (repeatable; accepts a JSON object or array)                                    |
| `--port`              | 4966            | Preferred port; falls back to +1 if occupied                                                            |
| `--host`              | 127.0.0.1       | Host address to bind server to (use 0.0.0.0 for external access)                                        |
| `--no-open`           | false           | Don't automatically open browser                                                                        |
| `--clean`             | false           | Clear all existing comments and viewed files on startup                                                 |
| `--include-untracked` | false           | Automatically include untracked files in diff (only with `.` or `working`)                              |
| `--keep-alive`        | false           | Keep server running after browser disconnects (stop manually with Ctrl+C)                               |
| `--background`        | false           | Keep the server running in the background and output JSON connection info                               |
| `--context <lines>`   | git default (3) | Limit surrounding context lines per change (`0` shows changes only; not available with `--pr` or stdin) |

## 💬 Comment System

difit includes a review comment system that makes it easy to provide feedback to AI coding agents:

1. **Add Comments**: Click the comment button on any diff line or drag to select a range
2. **Edit Comments**: Edit existing comments with the edit button
3. **Generate Prompts**: Comments include a "Copy Prompt" button that formats the context for AI coding agents
4. **Copy All**: Use "Copy All Prompt" to copy all comments in a structured format
5. **Persistent Storage**: Comments are saved in browser localStorage per commit

### Comment Prompt Format

```sh
src/components/Button.tsx:L42   # This line is automatically added
Make this variable name more descriptive
```

For range selections:

```sh
src/components/Button.tsx:L42-L48   # This line is automatically added
This section is unnecessary
```

## 🤖 Calling from Agents

You can install the following Skills to work with difit from AI agents.

```sh
npx skills add yoshiko-pg/difit
```

Installed skills include:

- `difit`: ask the user for a review in the difit viewer when the user explicitly opts in to difit
- `difit-review`: review a specific diff or PR and show the findings inside the difit viewer, when the user explicitly asks for difit

After code edits or automated review, the agent can start the difit server with the appropriate skill.

## 🖥️ Rex Terminal Pane

On macOS, difit can show the review inside a pane of the [Rex](https://www.superlogical.com/rex) terminal, next to your shell or agent, instead of in a browser tab. It's the same web UI, drawn into the pane with the Kitty graphics protocol.

![difit in a Rex pane beside Claude Code](docs/images/rex-pane.png)

Requirements: macOS 13 or later and Rex. The npm package ships a prebuilt viewer helper; if it's missing, the first pane compiles one from the bundled Swift sources, which needs the Xcode Command Line Tools (`xcode-select --install`).

### Install

```bash
npm install -g difit
difit rex install    # adds difit's actions to Rex's command palette and reloads Rex
```

`difit rex install` copies the plugin to `<rex config dir>/plugins/difit/init.lua` and adds a marked block to Rex's `init.lua` that loads it. It runs `rex config check` and puts the old file back if the check fails. Running it again changes nothing unless the plugin changed; `difit rex uninstall` removes the block and the plugin.

If you use the [Amber](https://github.com/rawnly/amber) plugin manager, add difit to your plugin list instead and run `amber install`. The plugin then starts `difit` from your `PATH`, so install difit globally first.

```lua
amber.setup({
  plugins = {
    { "yoshiko-pg/difit", opts = { keys = { review = "cmd+shift+d" } } },
  },
})
```

### Palette actions

Each action opens the review in a split to the right of the focused pane, for the git repository that pane is in. Closing the pane stops the server.

| Action                     | Reviews                                                                        |
| -------------------------- | ------------------------------------------------------------------------------ |
| `difit_review`             | Uncommitted changes when there are any, else `HEAD`; takes `target`, `compare` |
| `difit_review_uncommitted` | Staged and unstaged changes (`.`)                                              |
| `difit_review_staged`      | Staged changes                                                                 |
| `difit_review_working`     | Unstaged changes                                                               |
| `difit_review_head`        | The last commit                                                                |
| `difit_review_pr`          | A GitHub pull request; takes `url`                                             |

From a shell: `rex do difit_review target=feature compare=main`.

### Options

With `difit rex install`, put options in `difit.lua` beside Rex's `init.lua`. Reinstalling never touches it. With Amber, pass the same table as `opts`.

```lua
-- ~/.config/rex/difit.lua
return {
  -- Action name without "difit_" -> key.
  keys = { review = "cmd+shift+d", review_staged = "cmd+shift+s" },
  -- "text" (default) or "width"; see below.
  fit = "text",
  -- "vertical" stacks the panes; "before" puts difit left of or above the focused pane.
  split = { direction = "horizontal", side = "after" },
  -- Send Cmd shortcuts to a focused difit pane (default true).
  passthrough = true,
  -- The command that starts difit. The installer sets node and the CLI it ran from.
  bin = { "difit" },
}
```

`fit` picks how the page fills the pane. `text` (the default) zooms the page so diff text is the same size as the terminal's text, which may switch difit to its narrow layout in a half-width split. `width` keeps the page at least 1000 CSS pixels wide so the side-by-side layout stays, with smaller text. `difit rex pane --fit width` does the same from the command line.

### Keyboard

- Ctrl+Q (or Ctrl+C) closes the review and prints your comments in the pane. A pane opened from the palette keeps them on screen until you press a key.
- Closing the pane also ends the review and frees its port at once. Rex would otherwise keep a pane closed from its UI running for about a minute so the close can be undone, so undoing the close brings back a pane whose review has ended.
- With the plugin installed, Cmd+C, Cmd+X, Cmd+A, Cmd+Z, Shift+Cmd+Z and Cmd+=, Cmd+-, Cmd+0 act on the page while a difit pane is focused, and do what Rex does everywhere else. Cmd+V pastes as usual.
- Without the plugin, or with `passthrough = false`, use Option instead of Cmd for those keys.
- The zoom you set with Cmd+= and Cmd+- carries over to every later pane. It's kept as a multiple of the size that fits the terminal's font, as `rexZoom` in `~/.difit/config.json`, so it follows a change of terminal font size. Cmd+0 goes back to the fitted size.

### Fallbacks

`difit rex pane` opens the review in the browser instead, and says why, when it runs on another OS or macOS before 13, inside tmux, in a terminal that doesn't answer a Kitty graphics query, or when no helper can be found or built. `difit rex doctor` runs the same checks and prints a fix for each failure.

### From agents

An agent running in a Rex pane can open the review beside itself with `difit rex open`. It needs no plugin. It prints `{"port":…,"url":…,"pid":…,"isEmpty":…,"block_id":…}` once the server is up; read comments with `difit comment get --port <port>`. With `--wait` it then blocks until the user closes the pane and prints the comments. The bundled skills use it when `REX_BLOCK` is set.

```bash
difit rex open . --wait
```

| Command                             | Description                                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `difit rex pane [target] [compare]` | Show the review in this pane. Takes `difit`'s diff and comment flags, plus `--fit text\|width` and `--hold`      |
| `difit rex open [target] [compare]` | Open `rex pane` in a split beside `$REX_BLOCK`. Adds `--wait`, `--no-focus`, `--split right\|left\|above\|below` |
| `difit rex install` / `uninstall`   | Add or remove the palette actions. `--no-reload` skips `rex config reload`                                       |
| `difit rex doctor`                  | Check whether the pane can draw here                                                                             |

### How it works

```mermaid
flowchart LR
  A["Palette action or<br/>difit rex open"] --> B["difit rex pane<br/>in a Rex split"]
  B --> S["difit server"]
  B <-->|"input / frames"| H["Swift helper<br/>off-screen WKWebView"]
  H -->|"loads"| S
  B -->|"Kitty graphics"| P["Rex pane"]
  P -->|"keys and mouse"| B
```

`difit rex pane` starts the usual difit server and a small Swift helper that loads the page in an off-screen WebKit view. The helper streams frames back; the pane sends only the rows that changed to the terminal as Kitty graphics images, and passes keys and mouse events back to the page. Links to other sites open in your browser.

## 🎨 Syntax Highlighting Languages

- **JavaScript/TypeScript**: `.js`, `.jsx`, `.ts`, `.tsx`, `.svelte`
- **Web Technologies**: HTML, CSS, JSON, XML, Markdown
- **Shell Scripts**: `.sh`, `.bash`, `.zsh`, `.fish`
- **Backend Languages**: PHP, SQL, Ruby, Java, Groovy, Scala, Perl, Elixir, Haskell, Clojure
- **Systems Languages**: C, C++, C#, Rust, Go
- **Mobile Languages**: Swift, Kotlin, Dart
- **Infrastructure as Code**: Terraform (HCL), Nix
- **Others**: Python, Protobuf, YAML, Solidity, Vim script, GDScript

## 🔍 Auto-collapsed Files

difit automatically identifies and collapses certain files to keep your view clean:

- **Deleted files**: Removed files are auto-collapsed since they don't require close review
- **Generated files**: Auto-generated code is collapsed by default. This includes:
  - Lock files (`package-lock.json`, `go.sum`, `Cargo.lock`, `Gemfile.lock`, etc.)
  - Minified files (`*.min.js`, `*.min.css`)
  - Source maps (`*.map`)
  - Generated code:
    - Orval (`*.msw.ts`, `*.zod.ts`, `*.api.ts`)
    - Dart (`*.g.dart`, `*.freezed.dart`)
    - C# (`*.g.cs`, `*.designer.cs`)
    - Protobuf (`*.pb.go`, `*.pb.cc`, `*.pb.h`)
  - Frameworks:
    - Ruby on Rails (`db/schema.rb`)
    - Laravel (`_ide_helper.php`)
    - Gradle (`gradle.lockfile`)
    - Python (`uv.lock`, `pdm.lock`)
  - Generic generated files (`*.generated.cs`, `*.generated.ts`, `*.generated.js`)
  - Content-based detection:
    - Files containing `@generated` marker
    - Files containing `DO NOT EDIT` header
    - Language-specific generated headers (Go, Python, etc.)

## 🛠️ Development

```bash
# Install dependencies
pnpm install

# Start development server (with hot reload)
# This runs both Vite dev server and CLI with NODE_ENV=development
pnpm run dev

# Build and start production server
pnpm run start <target>

# Build for production
pnpm run build

# Run tests
pnpm test

# Run typecheck, lint, and format
pnpm run check
pnpm run format
```

### Development Workflow

- **`pnpm run dev`**: Starts both Vite dev server (with hot reload) and CLI server simultaneously
- **`pnpm run start <target>`**: Builds everything and starts production server (for testing final build)
- **Development mode**: Uses Vite's dev server for hot reload and fast development
- **Production mode**: Serves built static files (used by npx and production builds)

## 🏗️ Architecture

- **CLI**: Commander.js for argument parsing with comprehensive validation
- **Backend**: Express server with simple-git for diff processing
- **GitHub Integration**: GitHub CLI (`gh pr diff --patch`) for PR patch retrieval
- **Frontend**: React 18 + TypeScript + Vite
- **Styling**: Tailwind CSS v4 with GitHub-like dark theme
- **Syntax Highlighting**: Prism.js with dynamic language loading
- **Testing**: Vitest for unit tests with co-located test files
- **Quality**: oxlint, oxfmt, lefthook pre-commit hooks

## 📋 Requirements

- Node.js ≥ 21.0.0
- Git repository with commits to review
- GitHub CLI (`gh`) for `--pr` mode
- macOS 13 or later and [Rex](https://www.superlogical.com/rex) for the Rex terminal pane

## 📄 License

MIT
