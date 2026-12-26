# EasyLog

A live JavaScript / TypeScript / Python scratchpad for [Zed](https://zed.dev) and [VS Code](https://code.visualstudio.com): run your file as you type and see console output inline. It is **console-only by default** — you choose what to display by logging it — with optional automatic value probes.

> **Unofficial project.** EasyLog is inspired by Quokka but is not affiliated with or endorsed by Quokka or Wallaby.js.

![status](https://img.shields.io/badge/status-experimental-orange)

## Features

- **Works in Zed and VS Code** — one shared language server, runner, and formatting layer, with a small native adapter for each editor.
- **Console-only by default** — only explicit JavaScript `console.*` calls and Python `print()` / `sys.stdout` / `sys.stderr` output are shown, on the line that produced them. You decide what data to display.
- **Opt-in live values** — set `showValues: true` to also show automatic probes for JavaScript declarations, destructuring, and expression statements, and Python assignments and expression statements.
- **JavaScript, TypeScript, TSX, and Python** — JS/TS types, interfaces, enums, classes, generics, and JSX are stripped/transformed on the fly; Python runs directly on your installed Python 3 interpreter. No build step or config needed.
- **Local imports work** — for JS/TS, relative `import`/`require` and dynamic `import()` of `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, and packages from `node_modules` are resolved from the file's location, including packages whose ESM subpath imports omit file extensions. Project aliases in `tsconfig.json` / `jsconfig.json` (`paths` such as `@/*` → `./src/*`, `baseUrl`, and `extends`) are honored too. Python files import local modules from the document folder and project working directory.
- **Async output** — JS/TS `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are tracked while the run is active; Python `asyncio` tasks and top-level `await` are awaited with the same timeout rules.
- **Errors where they happen** — syntax errors show a code frame; runtime errors are placed on the line that threw or raised (red error diagnostic), with JS stack frames or Python tracebacks.
- **Readable log dialog** — inline previews stay compact; hover the displayed inline hint in Zed or the source line in VS Code for one rendered Markdown popup with a type header (the type name from `Object.prototype.toString.call` for JS, e.g. `Number` or `Array`, and the Python type name for Python) and the complete, pretty-printed, syntax-highlighted multi-line output. Long arrays and JSON scroll inside the dialog instead of collapsing to `… more items`. In VS Code the popup includes a **Copy full output** link; in Zed error popups include **Copy Diagnostic**.
- **Explicit start / stop globally or per file** — four direct, idempotent actions: **Start on Current File**, **Stop on Current File**, **Start Globally**, and **Stop Globally**. No toggle guessing and no stale markers locking a file in the wrong state.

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

Python works the same way:

```py
name = "Ada"
items = [1, 2, 3]

print("items:", items)  # items: [1, 2, 3]
```

Each preview appears after the code on the same line. Lines with several events are joined with `  │  `, deduplicated, and capped at 5 items (`… (+N more)`). Errors are still reported as error diagnostics in both modes.

## Requirements

- **Zed 1.33.0 or newer** (built and tested against Zed 1.33.0 / extension API `0.7.0`), **or VS Code 1.90.0 or newer**.
- **Node.js 20+** for Zed: Zed's managed Node runtime is preferred; if unavailable, `node` must be on your shell `PATH`.
- VS Code uses its own built-in Node/Electron runtime, so the installed extension needs no separate Node.js install.
- **Python 3** to run `.py` / `.pyw` files. EasyLog looks for `python3` (then `python`) on `PATH` plus common install locations; set `EASYLOG_PYTHON` to an interpreter path to override discovery. Missing Python only affects Python files and reports a helpful error on them.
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

The VSIX bundles the VS Code adapter and shared modules into `dist/extension.js` and includes `server/dist/easylog-server.cjs` + `easylog-runner.cjs`. Reload VS Code after installing.

To run from source without packaging, open this repository in VS Code and start an Extension Development Host (`F5`), or launch one from a terminal:

```sh
code --extensionDevelopmentPath="$HOME/easylog" /path/to/workspace
```

VS Code asks you to trust the workspace on first use because EasyLog executes the open file; the extension is disabled in Restricted Mode. Server logs appear in the **EasyLog** output channel.

### Verify it is running

Open a `.js`, `.ts`, `.tsx`, or `.py` file (or try `examples/demo.ts`). Within a moment after typing, console logs appear at the end of the lines that produced them. (See [Configuration](#configuration) if you want automatic values for every declaration/expression too.)

- **Zed:** enable both inline diagnostics (for error popups) and inlay hints (for the hoverable value output) in `settings.json`:

  ```json
  {
    "diagnostics": {
      "inline": {
        "enabled": true
      }
    },
    "inlay_hints": {
      "enabled": true
    }
  }
  ```

  Hover the inline log itself — the displayed inlay hint after the code — to open the full expanded output in a scrollable Markdown dialog. Error diagnostics still appear in the Problems panel and their diagnostic popup has **Copy Diagnostic**.

- **VS Code:** inline previews are drawn after the line, and errors get red underlines and appear in the Problems panel. Hover the source line to open the Markdown dialog; use the **Copy full output** link in the popup to copy the dialog text. Error lines show VS Code's native diagnostic hover (with **Copy full output** in the Quick Fix menu). Value previews are intentionally not published as diagnostics, so VS Code does not render them twice.

## Start / stop (global or current file)

There are exactly four actions, with the same names in both editors:

- **Start on Current File** — run the current file and clear any stop override on it.
- **Stop on Current File** — stop the current file and clear its output.
- **Start Globally** — run every file now and clear all per-file overrides.
- **Stop Globally** — stop every file and clear all per-file overrides.

All four are idempotent: running the same action twice is harmless. The state
model is a global switch plus an optional per-file override:

- A per-file override wins over the global switch, so **Start on Current File**
  also works while EasyLog is stopped globally.
- **Start Globally** and **Stop Globally** reset every per-file override, so a
  previous stop can never act like a lock against a global start, and a
  previous start override never survives a global stop.
- Stopping clears inline output, cancels pending timers/results, and stops
  runner processes. Edits while stopped produce no output.

State lives outside the editor, so it persists across restarts **and is shared
between Zed and VS Code**:

- `~/.easylog/paused/<hash>` — one marker per file whose first line is `start`
  or `stop`. Old markers from the previous toggle version are treated as `stop`.
- `~/.easylog/disabled` — present while the global switch is stopped.

### Zed

Zed 1.33's extension API cannot register new entries in the `cmd-shift-p`
command palette, so the four actions are provided as **Zed tasks** (the palette
still only lists Zed's built-in `task: spawn` command). Press `cmd-shift-p`, run
`task: spawn`, and pick one of the exact four labels:

- **`EasyLog: Start on Current File`**
- **`EasyLog: Stop on Current File`**
- **`EasyLog: Start Globally`**
- **`EasyLog: Stop Globally`**

The tasks are defined in `~/.config/zed/tasks.json` (already updated on this
machine). If you move this repository, update the absolute paths:

```json
[
  {
    "label": "EasyLog: Start on Current File",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" start-file \"$ZED_FILE\"",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Stop on Current File",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" stop-file \"$ZED_FILE\"",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Start Globally",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" start-global",
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "shell": { "program": "sh" },
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Stop Globally",
    "command": "sh \"/absolute/path/to/easylog/bin/easylog-toggle\" stop-global",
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

To bypass the task picker, bind the four tasks directly in
`~/.config/zed/keymap.json` (pick shortcuts you do not already use):

```json
[
  {
    "context": "Workspace",
    "bindings": {
      "cmd-alt-shift-1": ["task::Spawn", { "task_name": "EasyLog: Start on Current File" }],
      "cmd-alt-shift-2": ["task::Spawn", { "task_name": "EasyLog: Stop on Current File" }],
      "cmd-alt-shift-3": ["task::Spawn", { "task_name": "EasyLog: Start Globally" }],
      "cmd-alt-shift-4": ["task::Spawn", { "task_name": "EasyLog: Stop Globally" }]
    }
  }
]
```

The tasks run only on macOS/Linux (they need `/bin/sh` and `shasum` or `sha256sum`).

### VS Code

Use the Command Palette (`cmd-shift-p` / `ctrl-shift-p`); all four appear directly:

- **`EasyLog: Start on Current File`** — `easylog.startCurrentFile`
- **`EasyLog: Stop on Current File`** — `easylog.stopCurrentFile`
- **`EasyLog: Start Globally`** — `easylog.startGlobal`
- **`EasyLog: Stop Globally`** — `easylog.stopGlobal`

Optional keyboard shortcuts in `keybindings.json`:

```json
[
  { "key": "cmd+alt+shift+1", "command": "easylog.startCurrentFile" },
  { "key": "cmd+alt+shift+2", "command": "easylog.stopCurrentFile" },
  { "key": "cmd+alt+shift+3", "command": "easylog.startGlobal" },
  { "key": "cmd+alt+shift+4", "command": "easylog.stopGlobal" }
]
```

### Terminal

The same state can be controlled from a shell. The CLI is used by the Zed tasks
and works from any terminal:

```sh
/path/to/easylog/bin/easylog-toggle start-file /absolute/path/to/file.ts
/path/to/easylog/bin/easylog-toggle stop-file /absolute/path/to/file.ts
/path/to/easylog/bin/easylog-toggle start-global
/path/to/easylog/bin/easylog-toggle stop-global
```

All front ends share `~/.easylog/paused/` and `~/.easylog/disabled`, so starting
or stopping a file from Zed is immediately seen by VS Code and vice versa.
`EASYLOG_PAUSE_DIR` and `EASYLOG_DISABLED_FILE` override the marker locations.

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

Runner processes (Node for JS/TS, Python for Python files) also exit after 30 seconds without a run (`EASYLOG_RUNNER_IDLE_MS` overrides this for testing), so opening many tabs does not keep one runner process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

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
- `env` adds environment variables. `EASYLOG_DEBUG_LOG=/path/to/file` writes a trace of LSP messages, runs, and published diagnostics to that file, and `EASYLOG_PYTHON=/path/to/python3` selects the Python interpreter.

### Zed: turning it off for some languages

The server starts automatically for JavaScript, TypeScript, TSX, and Python. To keep it installed but disabled for a language, exclude it in your language server list:

```json
{
  "languages": {
    "JavaScript": { "language_servers": ["!easylog", "..."] },
    "TypeScript": { "language_servers": ["!easylog", "..."] },
    "TSX": { "language_servers": ["!easylog", "..."] },
    "Python": { "language_servers": ["!easylog", "..."] }
  }
}
```

## How it works

```
Zed ──LSP──▶ Rust WASM extension (src/lib.rs)
                  │ spawns Node with embedded server bundle
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/main.ts → server.ts)
                                                   │ language adapter + runner transport
                                                   ├── Node VM runner (server/src/runner.ts)
                                                   └── Python 3 runner (embedded script)
```

Both adapters speak the same LSP protocol to the same server. For every source line the server builds a compact preview and a fenced code block with the full, pretty-printed output. Error lines are always published as error diagnostics so they keep a red range and copy action; value-only lines are published according to the client:

- **Zed:** the extension starts the server in inlay-hint mode. Value-only lines are LSP **inlay hints** with the preview as the label and the full Markdown dialog as the tooltip, because Zed only lets the pointer hover inlay hints — not inline diagnostic previews. The tooltip has a type header (e.g. `Array`) followed by only the full highlighted block, so the preview is not repeated inside the dialog. Hovering the displayed hint after the line opens the rich popup. Error lines stay error diagnostics with **Copy Diagnostic**. Inlay hints and inline diagnostics must both be enabled in Zed settings.
- **VS Code:** the adapter publishes only real diagnostics (errors, warnings, info) to VS Code's Problems panel and error underlines; value-only hint diagnostics are kept for the inline after-line decorations, hover provider, and copy command but are **not** added to the diagnostic collection, because VS Code's native marker hover would otherwise show each value a second time next to our dialog. Error lines rely on that native diagnostic hover (with **Copy full output** in the Quick Fix menu) so they are not duplicated either. It spawns the shared server using VS Code's built-in Node/Electron runtime.

Language support is dependency-inverted behind a single `LanguageAdapter` interface (`server/src/languages/types.ts`): an adapter declares its language ids and extensions, skip rules, how to create a document runner/transport, and how to map a run request onto its runner protocol. `LanguageRegistry` resolves documents by language id then extension, and `EasyLogServer` receives the registry through its constructor (the default JavaScript + Python registry is built in `server/src/languages/index.ts`; `server/src/main.ts` is the process composition root). Each adapter pairs with a `RunnerTransport` (`server/src/runner-transport.ts`); `RunnerClient` owns lifecycle, watchdog, cancel/restart, and idle exit without knowing which language is running.

- **Instrumentation** (`server/src/instrument.ts`): JS/TS files are parsed with Babel (TypeScript + React presets, CommonJS module transform). In the default console-only mode, `console.*` calls are left in place and recorded by the runner's sandbox `console` with their call-site line. With `showValues: true`, an extra pass inserts value probes after variable declarations and expression statements and wraps `console.*` calls. Generated code keeps one line per source line where possible so errors and logs map back to the right row.
- **JavaScript/TypeScript runner** (`server/src/runner.ts`): a persistent Node child per document executes the transformed code inside a fresh `vm` context. It provides a custom `require` for relative TS/JS/JSON modules, tsconfig/jsconfig `paths` and `baseUrl` aliases, and packages, and installs a module-resolution fallback so ESM packages that import extensionless subpaths (`import "pkg/sub"`) resolve like CommonJS does. It wraps timers and `fetch` so pending async work can be tracked, enforces the async window, and is killed/restarted after blocking synchronous code hits the watchdog.
- **Python runner** (`server/src/python-runner-script.ts`): embedded in the server bundle, written to a temp file, and run by the discovered Python 3 interpreter per document. It captures `print()`/stdout/stderr, compiles the file with top-level `await` support, instruments assignments and expression statements with AST probes when `showValues` is enabled, tracks `asyncio` tasks, and reports tracebacks, syntax-error code frames, and typed values (JSON-pretty for JSON-compatible containers, `pprint` otherwise).
- **Server** (`server/src/server.ts`, entry `server/src/main.ts`): debounces edits, keeps one runner per open document, turns events into hint diagnostics (one per line, zero-width at end of line), uses error diagnostics for runtime/syntax errors, and polls the pause/disable markers.
- **Shared helpers** (`shared/`): the language catalog (`languages.ts`), pause markers (`pause.ts`), document paths (`document.ts`), and dialog Markdown formatting (`dialog.ts`) used by both the server and the editors.
- **Zed extension** (`src/lib.rs`): registers the `easylog` language server for `JavaScript`, `TypeScript`, `TSX`, and `Python`, resolves Node via `zed::node_binary_path()` with a fallback to `node` in the worktree shell, and writes the embedded server bundles into Zed's extension work directory.
- **VS Code extension** (`vscode/`): manifest in `package.json`; adapter in `extension.ts`, LSP transport in `lsp-client.ts`, and editor presentation in `view.ts`, bundled to `dist/extension.js`. Supported language ids are derived from the shared catalog.

For JavaScript/TypeScript, output from module top-level evaluation is suppressed so importing a module does not spam values; logs from functions defined in imported modules are attributed to the calling line in the main file. Python output from imported modules is likewise attributed to the line in your file that triggered it.

## Security and privacy

**This extension executes your code automatically as you open and edit files**, including top-level code and imported modules, similar to Quokka in VS Code. It also allows code to use `fetch`/network access and normal Node APIs available in the runner.

- Only open and edit code you trust. Do not use this on untrusted repositories. In VS Code, only trust workspaces whose files you are willing to execute.
- The `vm` context and timeouts are reliability features, **not a security sandbox**.
- Inline display is console-only by default: automatic value probes are off unless you set `showValues: true`, so only values you explicitly log (or probe) are rendered. Console output and error messages can still contain sensitive data — avoid logging secrets.
- Prefer disabling the server/extension if you do not want automatic evaluation.

## Limitations

- This is a focused live-console scratchpad, not a full Quokka/Wallaby replacement: no coverage gutter, no inline timing/profiling, no debugger integration, no npm auto-install.
- The inline preview shows only a compact, collapsed summary. In Zed, hover the displayed inlay hint after the line to open the full Markdown dialog; error diagnostics also have **Copy Diagnostic** in their popup. Dialog headers show the logged value's type using `Object.prototype.toString.call` for JavaScript without the `[object …]` wrapper (for example `Array`, `Number`, `Map`, or `Custom` for objects with `Symbol.toStringTag`), and the Python type name for Python (for example `int`, `str`, `list`, or `dict`). Inlay hint tooltips do not have a copy button because Zed's shared hover popup hides code-block copy controls; use the error popup's copy button or copy from the dialog text. In VS Code, hover the source line for the full dialog and its **Copy full output** link; error diagnostics also appear in the Problems panel and their native hover offers **Copy full output** in the Quick Fix menu. The inline preview is collapsed and capped at 240 characters (inspect depth 5, strings/arrays capped). The dialog pretty-prints the full value instead: JSON data is highlighted as `json`, other JavaScript values as `js`, and Python values as `python`, with indented multi-line output and no item/string cutoff, up to 50,000 characters per event and 60,000 per line; anything beyond that is truncated with a notice. A single string argument that parses as JSON is beautified automatically.
- Python runs in a persistent child process for each file. `input()` is rejected because stdin is reserved for the runner protocol, stdout/stderr writes are captured, and blocking synchronous Python code is stopped by `syncTimeoutMs` and restarted on the next edit, just like JavaScript. Stub files (`.pyi`) and files under `__pycache__`, `site-packages`, or `dist-packages` are skipped.
- Python tracebacks include local project frames only; frames from installed packages are omitted from the dialog. Python value probes cover assignments (`=`, annotated assignments, augmented assignments, tuple/list destructuring) and expression statements except bare constants and direct `print()` calls.
- VS Code does not currently dispatch hover events to virtual text drawn after a line, so hover the source line itself (not the inline preview) to open the full dialog there.
- In Zed, value output appears through LSP inlay hints. Keep both `"inlay_hints": { "enabled": true }` and `"diagnostics": { "inline": { "enabled": true } }` enabled; with inlay hints off only errors are shown inline.
- To keep the editor responsive, a run records at most 40 events per line and 5000 events overall; output beyond that is suppressed with a notice.
- Async output is collected only until the run settles, capped by `timeoutMs` (default 5 s). Timers or requests still pending after that are cancelled.
- TSX uses Babel's automatic JSX runtime (`react/jsx-runtime`), so `react` must be installed in the project for TSX files to run. Plain TS/JS with JSX-like generics is unaffected.
- Syntax/runtime line mapping is approximate for unusual constructs (multiple statements per line, non-ASCII text, generated helpers); output shown is from the most recent completed run, and stale output is cleared as you type.
- Each editor's own TypeScript language server (`vtsls` in Zed, built-in TypeScript in VS Code) continues to run alongside EasyLog; both may contribute diagnostics.

## Development

```sh
cd server
npm ci
npm test          # builds bundles and runs 78 TypeScript unit + LSP integration tests
npm run build     # bundles server, runner, VS Code extension, and VS Code tests
npm run typecheck # type-checks shared, server, and VS Code TypeScript sources
```

From the repository root:

```sh
npm run build        # same bundle build
npm run typecheck    # type-check the whole repository
npm test             # server test suite (78 tests)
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
tsconfig.json                TypeScript config (@types from server/node_modules)
.vscodeignore                Files excluded from the VSIX
extension.toml               Zed extension manifest ([lib] + language server registration)
Cargo.toml / src/lib.rs      Rust WASM extension (embeds server bundles, launches Node)
extension.wasm               Built Zed extension
shared/dialog.ts             Shared hover/diagnostic Markdown formatting
shared/document.ts           Shared document path resolution
shared/languages.ts          Shared language catalog (ids, extensions, display names)
shared/pause.ts              Shared per-file start/stop overrides and global stop switch
bin/easylog-toggle           Shell CLI for the four start/stop tasks
examples/                    Small demo files (JS, TS, imports)
vscode/extension.ts          VS Code adapter: server lifecycle, document sync, commands
vscode/view.ts               VS Code diagnostics, inline previews, hover, copy support
vscode/lsp-client.ts         Minimal LSP stdio client (no runtime dependencies)
vscode/test/                 VS Code integration tests and isolated-profile runner
server/scripts/build.ts      esbuild bundling for server, runner, extension, and tests
server/src/main.ts           Composition root: process entry, default language registry
server/src/instrument.ts     Babel instrumentation (console wrapping, value probes)
server/src/runner.ts         JS/TS VM runner: timers/fetch tracking, module loading
server/src/runner-client.ts  Runner lifecycle, watchdog, idle exit (language-agnostic)
server/src/runner-transport.ts Node fork and Python process transports + interpreter discovery
server/src/python-runner-script.ts Embedded Python runner source
server/src/languages/        Language adapters (types.ts, registry.ts, javascript.ts, python.ts)
server/src/server.ts         LSP server: document lifecycle, runs, pause/reload
server/src/diagnostics.ts    Inline previews, inlay hints, full Markdown dialog rendering
server/src/format.ts         Value/console formatting helpers
server/src/logging.ts        stderr + optional EASYLOG_DEBUG_LOG logging
server/test/                 Node test suite (instrumentation, adapters, LSP, Python, DI)
dist/                        Built VS Code extension (dist/extension.js) and test bundles
```

## License

MIT — see [LICENSE](LICENSE).
