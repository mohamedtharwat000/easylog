# EasyLog

A live JavaScript / TypeScript scratchpad for [Zed](https://zed.dev) and [VS Code](https://code.visualstudio.com): run your file as you type and see `console` output inline. It is **console-only by default** — you choose what to display by logging it — with optional automatic value probes.

> **Unofficial project.** EasyLog is inspired by Quokka but is not affiliated with or endorsed by Quokka or Wallaby.js.

![status](https://img.shields.io/badge/status-experimental-orange)

## Features

- **Works in Zed and VS Code** — one shared language server, runner, and formatting layer, with a small native adapter for each editor.
- **Console-only by default** — only explicit `console.log`, `warn`, `error`, `info`, `debug`, `table`, and other console calls are shown, on the line that called them. You decide what data to display.
- **Opt-in live values** — set `showValues: true` to also show automatic probes for variable declarations, destructuring, and expression statements.
- **JavaScript, TypeScript, and TSX** — types, interfaces, enums, classes, generics, and JSX are stripped/transformed on the fly, no build step or config needed.
- **Local imports work** — relative `import`/`require` of `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, and packages from `node_modules` are resolved from the file's location.
- **Async output** — `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are tracked while the run is active.
- **Errors where they happen** — syntax errors show a code frame; runtime errors are placed on the line that threw (red error diagnostic).
- **Readable log dialog** — inline previews stay compact; hover the inline log in Zed or the source line in VS Code for one rendered Markdown popup with the complete, pretty-printed, syntax-highlighted multi-line output and a copy action. Long arrays and JSON scroll inside the dialog instead of collapsing to `… more items`.
- **Enable / disable globally or per file** — turn EasyLog off for everything with one command, or pause just the current file. Disabled files show no inline output and run no code.

Example output on a TypeScript file (default console-only mode):

```ts
const user = { name: "Ada", langs: ["TypeScript", "Rust"] };
const doubled = [1, 2, 3].map((n) => n * 2);

console.log("doubled:", doubled);                    // doubled: [ 2, 4, 6 ]
console.log("user:", user.name, user.langs.length);  // user: Ada 2
```

With `"showValues": true`, declarations and expression statements are also probed automatically:

```ts
const total = doubled.reduce((sum, n) => sum + n, 0);  // total = 12
console.log("total", total);                           // total 12
```

Each preview appears after the code on the same line. Lines with several events are joined with `  │  `, deduplicated, and capped at 5 items (`… (+N more)`). Errors are still reported as error diagnostics in both modes.

## Requirements

- **Zed 1.33.0 or newer** (built and tested against Zed 1.33.0 / extension API `0.7.0`), **or VS Code 1.90.0 or newer**.
- **Node.js 20+** for Zed: Zed's managed Node runtime is preferred; if unavailable, `node` must be on your shell `PATH`.
- VS Code uses its own built-in Node/Electron runtime, so the installed extension needs no separate Node.js install.
- Only when building from source: **Node.js 20+ with npm**; for the Zed extension, **Rust** with the `wasm32-wasip2` target.

## Installation

### Zed

The extension is a Rust WASM dev extension. Build the server bundles, then build the WASM extension (see [Development](#development)) and install this folder with **`zed: install dev extension`**. On this machine it is already linked:

```sh
ln -sfn "$HOME/easylog" \
  "$HOME/Library/Application Support/Zed/extensions/installed/easylog"
```

Then reload extensions from Zed's command palette (`zed: reload extensions`). If a window was already open, restart Zed (or open the project in a new window) so the language server is registered for that project.

Zed compiles `src/lib.rs` and embeds the built server bundles into the WASM module. Because the bundles are embedded at compile time, after changing anything under `server/` or `shared/` run `npm run build` and then rebuild the extension (for example with **`zed: rebuild dev extension`**, or with the cargo command in [Development](#development)).

### VS Code

Build the server bundles, package a VSIX, and install it:

```sh
npm --prefix server ci
npm run package
code --install-extension easylog-0.1.0.vsix
```

The VSIX includes the VS Code adapter, the shared modules, and `server/dist/easylog-server.cjs` + `easylog-runner.cjs`. Reload VS Code after installing.

To run from source without packaging, open this repository in VS Code and start an Extension Development Host (`F5`), or launch one from a terminal:

```sh
code --extensionDevelopmentPath="$HOME/easylog" /path/to/workspace
```

VS Code asks you to trust the workspace on first use because EasyLog executes the open file; the extension is disabled in Restricted Mode. Server logs appear in the **EasyLog** output channel.

### Verify it is running

Open a `.js`, `.ts`, or `.tsx` file (or try `examples/demo.ts`). Within a moment after typing, console logs appear at the end of the lines that produced them. (See [Configuration](#configuration) if you want automatic values for every declaration/expression too.)

- **Zed:** make sure inline diagnostics are on (they usually are by default) in `settings.json`:

  ```json
  {
    "diagnostics": {
      "inline": {
        "enabled": true
      }
    }
  }
  ```

  Hover the inline log or source line to see the full expanded output in a scrollable Markdown dialog. **Copy Diagnostic** copies the message; the Problems panel also lists every item.

- **VS Code:** inline previews are drawn after the line, errors get red underlines, and full output is available in the Problems panel. Hover the source line to open the Markdown dialog; use the **Copy full output** link in the popup to copy the dialog text.

## Enable / disable (global or current file)

Stopping clears inline output for the affected file(s), cancels pending timers/results, and stops runner processes. Edits while stopped produce no output. Running the toggle again immediately re-runs the latest text and resumes live output. The global switch and per-file pauses are independent: a file paused on its own stays paused after EasyLog is re-enabled globally until you resume that file (or run **Resume All Files**).

State lives outside the editor, so it persists across restarts **and is shared between Zed and VS Code**:

- `~/.easylog/paused/` — one small marker file per paused path.
- `~/.easylog/disabled` — present while EasyLog is disabled globally.

### Zed

Zed 1.33 extensions cannot register their own command-palette commands, so **Zed tasks** are provided instead. Press `cmd-shift-p`, run **`task: spawn`**, and pick:

- **`EasyLog: Toggle Current File`** — pause or resume just the file you are editing.
- **`EasyLog: Toggle Globally`** — disable EasyLog for every file, or enable it again.
- **`EasyLog: Resume All Files`** — clear all per-file pauses and turn the global switch back on.

The tasks are defined in `~/.config/zed/tasks.json`. If you move this repository, update the paths there. To copy the definitions to another machine, add:

```json
[
  {
    "label": "EasyLog: Toggle Current File",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" \"$ZED_FILE\"",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Toggle Globally",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" --global",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Resume All Files",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" --resume-all",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  }
]
```

Optional keyboard shortcuts in `~/.config/zed/keymap.json` (pick shortcuts you do not use for anything else):

```json
[
  {
    "context": "Workspace",
    "bindings": {
      "cmd-alt-shift-q": ["task::Spawn", { "task_name": "EasyLog: Toggle Current File" }],
      "cmd-alt-shift-g": ["task::Spawn", { "task_name": "EasyLog: Toggle Globally" }]
    }
  }
]
```

The tasks run only on macOS/Linux (they need `/bin/sh` and `shasum` or `sha256sum`).

### VS Code

Use the Command Palette (`cmd-shift-p` / `ctrl-shift-p`):

- **`EasyLog: Toggle Current File`**
- **`EasyLog: Toggle Globally`**
- **`EasyLog: Resume All Files`**

Optional keyboard shortcuts in `keybindings.json`:

```json
[
  {
    "key": "cmd+alt+shift+q",
    "command": "easylog.toggleCurrentFile"
  },
  {
    "key": "cmd+alt+shift+g",
    "command": "easylog.toggleGlobal"
  }
]
```

### Terminal

The same markers can be controlled from a shell. The CLI is used by the Zed tasks and works from any terminal:

```sh
/path/to/easylog/bin/easylog-toggle /absolute/path/to/file.ts
/path/to/easylog/bin/easylog-toggle --global
/path/to/easylog/bin/easylog-toggle --resume-all
```

All three front ends share `~/.easylog/paused/` and `~/.easylog/disabled`, so toggling a file from Zed is immediately seen by VS Code and vice versa. `EASYLOG_PAUSE_DIR` and `EASYLOG_DISABLED_FILE` override the marker locations.

## Configuration

All settings are optional and have the same names and defaults in both editors.

### Zed

Settings live under `lsp.easylog.settings`:

```json
{
  "lsp": {
    "easylog": {
      "settings": {
        "debounceMs": 300,
        "timeoutMs": 5000,
        "syncTimeoutMs": 3000,
        "showValues": false,
        "maxFileSizeBytes": 524288,
        "maxRunners": 2
      }
    }
  }
}
```

### VS Code

Settings are regular VS Code settings (`easylog.*`):

```json
{
  "easylog.debounceMs": 300,
  "easylog.timeoutMs": 5000,
  "easylog.syncTimeoutMs": 3000,
  "easylog.showValues": false,
  "easylog.maxFileSizeBytes": 524288,
  "easylog.maxRunners": 2
}
```

| Setting | Default | Description |
| --- | --- | --- |
| `debounceMs` | `300` | Delay after a change before re-running (0–5000 ms). |
| `timeoutMs` | `5000` | How long to wait for top-level code and background async work (200–60000 ms). |
| `syncTimeoutMs` | `3000` | Watchdog for blocking synchronous code such as an infinite loop (250–60000 ms). |
| `showValues` | `false` | When `true`, also show automatic value probes for declarations, destructuring, and expression statements. Leave `false` for console-only output (plus errors). |
| `maxFileSizeBytes` | `524288` | Files larger than this are skipped (1 KiB–10 MiB). |
| `maxRunners` | `2` | Maximum number of live runner processes per workspace (1–16). Runners for the least recently edited documents are stopped when the limit is reached; their last inline output stays until the next edit restarts a runner. |

Runner processes also exit after 30 seconds without a run (`EASYLOG_RUNNER_IDLE_MS` overrides this for testing), so opening many JavaScript/TypeScript tabs does not keep one Node process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

Settings nested under an `"easylog"` or `"easyLog"` key in configuration notifications are also accepted by the server.

### Debug logging and binary overrides

In VS Code, server stderr is available in the **EasyLog** output channel. Set `EASYLOG_DEBUG_LOG=/path/to/file` in the environment that launches VS Code to write a detailed trace of LSP messages, runs, and published diagnostics.

In Zed, the extension honors Zed's standard `lsp.easylog.binary` overrides:

```json
{
  "lsp": {
    "easylog": {
      "binary": {
        "path": "/absolute/path/to/node",
        "arguments": ["/absolute/path/to/easylog-server.cjs"],
        "env": { "EASYLOG_DEBUG_LOG": "/tmp/easylog.log" }
      }
    }
  }
}
```

- `path` overrides the Node.js executable (defaults to Zed's Node runtime, then `node` from the shell environment).
- `arguments` overrides the server entry arguments; normally leave this unset.
- `env` adds environment variables. `EASYLOG_DEBUG_LOG=/path/to/file` writes a trace of LSP messages, runs, and published diagnostics to that file.

### Zed: turning it off for some languages

The server starts automatically for JavaScript, TypeScript, and TSX. To keep it installed but disabled for a language, exclude it in your language server list:

```json
{
  "languages": {
    "JavaScript": { "language_servers": ["!easylog", "..."] },
    "TypeScript": { "language_servers": ["!easylog", "..."] },
    "TSX": { "language_servers": ["!easylog", "..."] }
  }
}
```

## How it works

```
Zed ──LSP──▶ Rust WASM extension (src/lib.rs)
                  │ spawns Node with embedded server bundle
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/server.js)
                                                   │ fork
                                                   ▼
                                         runner process (server/src/runner.js)
```

Both adapters speak the same LSP protocol to the same server. The server publishes one diagnostic per source line: the first line of the diagnostic message is the compact preview, followed by a fenced code block with the full expanded output. Each editor adapter presents that data natively:

- **Zed:** diagnostics are inline hints; the first line renders inline and the Markdown message renders in the diagnostic popup with the full output and copy action. Hovering the inline log opens that single rich popup (the server does not advertise LSP hover, so Zed does not stack a second popup).
- **VS Code:** the adapter maps diagnostics to VS Code's Problems panel and error underlines, renders previews as inline after-line decorations, registers a hover provider for source lines, and adds a **Copy full output** command link. It spawns the shared server using VS Code's built-in Node/Electron runtime.

Shared modules:

- **Instrumentation** (`server/src/instrument.js`): the file is parsed with Babel (TypeScript + React presets, CommonJS module transform). In the default console-only mode, `console.*` calls are left in place and recorded by the runner's sandbox `console` with their call-site line. With `showValues: true`, an extra pass inserts value probes after variable declarations and expression statements and wraps `console.*` calls. Generated code keeps one line per source line where possible so errors and logs map back to the right row.
- **Runner** (`server/src/runner.js`): a persistent child process per document executes the transformed code inside a fresh `vm` context. It provides a custom `require` for relative TS/JS/JSON modules and packages, wraps timers and `fetch` so pending async work can be tracked, enforces the async window, and is killed/restarted after blocking synchronous code hits the watchdog.
- **Server** (`server/src/server.js`): debounces edits, keeps one runner per open document, turns events into hint diagnostics (one per line, zero-width at end of line), uses error diagnostics for runtime/syntax errors, and polls the pause/disable markers.
- **Shared helpers** (`shared/`): pause markers (`pause.js`), document paths (`document.js`), and dialog Markdown formatting (`dialog.js`) used by both the server and the VS Code adapter.
- **Zed extension** (`src/lib.rs`): registers the `easylog` language server for `JavaScript`, `TypeScript`, and `TSX`, resolves Node via `zed::node_binary_path()` with a fallback to `node` in the worktree shell, and writes the embedded server bundles into Zed's extension work directory.
- **VS Code extension** (`vscode/`): manifest in `package.json`; adapter in `extension.js`, LSP transport in `lsp-client.js`, and editor presentation in `view.js`.

Output from module top-level evaluation is suppressed so importing a module does not spam values; logs from functions defined in imported modules are attributed to the calling line in the main file.

## Security and privacy

**This extension executes your code automatically as you open and edit files**, including top-level code and imported modules, similar to Quokka in VS Code. It also allows code to use `fetch`/network access and normal Node APIs available in the runner.

- Only open and edit code you trust. Do not use this on untrusted repositories. In VS Code, only trust workspaces whose files you are willing to execute.
- The `vm` context and timeouts are reliability features, **not a security sandbox**.
- Inline display is console-only by default: automatic value probes are off unless you set `showValues: true`, so only values you explicitly log (or probe) are rendered. Console output and error messages can still contain sensitive data — avoid logging secrets.
- Prefer disabling the server/extension if you do not want automatic evaluation.

## Limitations

- This is a focused live-console scratchpad, not a full Quokka/Wallaby replacement: no coverage gutter, no inline timing/profiling, no debugger integration, no npm auto-install.
- Inline output is derived from diagnostics, so only the first line of a message is shown inline. In Zed, hover the inline log; in VS Code, hover the source line (or open the Problems panel) for the expanded Markdown dialog with the full output. In VS Code, the copy link is in the hover popup; in Zed, use **Copy Diagnostic** in the diagnostic popup. The inline preview is collapsed and capped at 240 characters (inspect depth 5, strings/arrays capped). The dialog pretty-prints the full value instead: JSON data is highlighted as `json`, other JavaScript values as `js`, with indented multi-line output and no item/string cutoff, up to 50,000 characters per event and 60,000 per line; anything beyond that is truncated with a notice. A single string argument that parses as JSON is beautified automatically.
- VS Code does not currently dispatch hover events to virtual text drawn after a line, so hover the source line itself (not the inline preview) to open the full dialog there.
- To keep the editor responsive, a run records at most 40 events per line and 5000 events overall; output beyond that is suppressed with a notice.
- Async output is collected only until the run settles, capped by `timeoutMs` (default 5 s). Timers or requests still pending after that are cancelled.
- TSX uses Babel's automatic JSX runtime (`react/jsx-runtime`), so `react` must be installed in the project for TSX files to run. Plain TS/JS with JSX-like generics is unaffected.
- Syntax/runtime line mapping is approximate for unusual constructs (multiple statements per line, non-ASCII text, generated helpers); output shown is from the most recent completed run, and stale output is cleared as you type.
- Each editor's own TypeScript language server (`vtsls` in Zed, built-in TypeScript in VS Code) continues to run alongside EasyLog; both may contribute diagnostics.

## Development

```sh
cd server
npm ci
npm test          # builds bundles and runs 51 unit + LSP integration tests
npm run build     # bundles easylog-server.cjs and easylog-runner.cjs into server/dist
```

From the repository root:

```sh
npm run build        # same server bundle build
npm test             # server test suite (51 tests)
npm run test:vscode  # builds, then runs VS Code integration tests in an isolated profile
npm run package      # builds and packages easylog-0.1.0.vsix (uses npx @vscode/vsce)
```

`npm run test:vscode` uses `/Applications/Visual Studio Code.app` on macOS, `code` from `PATH` on Linux, or `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe` on Windows. Set `VSCODE_BIN` to use another VS Code-compatible executable. The test profile and pause markers live in a temporary directory, so your real editors and `~/.easylog` are untouched.

Rebuild the Zed extension WASM after changing the server or shared modules:

```sh
npm run build
rustup target add wasm32-wasip2   # first time only
cargo build --target wasm32-wasip2 --release
cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
```

Project layout:

```
package.json                 VS Code manifest, settings, commands, and packaging scripts
.vscodeignore                Files excluded from the VSIX
extension.toml               Zed extension manifest ([lib] + language server registration)
Cargo.toml / src/lib.rs      Rust WASM extension (embeds server bundles, launches Node)
extension.wasm               Built Zed extension
shared/dialog.js             Shared hover/diagnostic Markdown formatting
shared/document.js           Shared document path resolution
shared/pause.js              Shared per-file pause markers and global disable switch
bin/easylog-toggle           Shell script for per-file and global enable/disable tasks
examples/                    Small demo files (JS, TS, imports)
vscode/extension.js          VS Code adapter: server lifecycle, document sync, commands
vscode/view.js               VS Code diagnostics, inline previews, hover, copy support
vscode/lsp-client.js         Minimal LSP stdio client (no runtime dependencies)
vscode/test/                 VS Code integration tests and isolated-profile runner
server/src/instrument.js     Babel instrumentation (console wrapping, value probes)
server/src/runner.js         VM runner: timers/fetch tracking, module loading
server/src/runner-client.js  Runner process management, watchdog, idle exit
server/src/server.js         LSP server: document lifecycle, runs, pause/reload
server/src/diagnostics.js    Inline previews + full Markdown dialog rendering
server/src/format.js         Value/console formatting helpers
server/src/logging.js        stderr + optional EASYLOG_DEBUG_LOG logging
server/test/                 Node test suite (instrumentation + end-to-end LSP over stdio)
```

## License

MIT — see [LICENSE](LICENSE).
