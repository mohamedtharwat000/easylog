# EasyLog

A live JavaScript / TypeScript scratchpad for [Zed](https://zed.dev): run your file as you type and see `console` output inline. It is **console-only by default** — you choose what to display by logging it — with optional automatic value probes.

> **Unofficial project.** EasyLog is inspired by Quokka but is not affiliated with or endorsed by Quokka or Wallaby.js.

![status](https://img.shields.io/badge/status-experimental-orange)

## Features

- **Console-only by default** — only explicit `console.log`, `warn`, `error`, `info`, `debug`, `table`, and other console calls are shown, on the line that called them. You decide what data to display.
- **Opt-in live values** — set `"showValues": true` to also show automatic probes for variable declarations, destructuring, and expression statements.
- **JavaScript, TypeScript, and TSX** — types, interfaces, enums, classes, generics, and JSX are stripped/transformed on the fly, no build step or config needed.
- **Local imports work** — relative `import`/`require` of `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, and packages from `node_modules` are resolved from the file's location.
- **Async output** — `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are tracked while the run is active.
- **Errors where they happen** — syntax errors show a code frame; runtime errors are placed on the line that threw (red error diagnostic).
- **Readable log dialog** — inline previews stay compact; hover an inline log (or the source line) to open a rendered Markdown popup with the complete, expanded multi-line output. Zed's **Copy Diagnostic** button copies it, and long output scrolls.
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

Each preview appears after the code as an inline hint diagnostic. Lines with several events are joined with `  │  `, deduplicated, and capped at 5 items (`… (+N more)`). Errors are still reported as error diagnostics in both modes.

## Requirements

- **Zed 1.33.0 or newer** (built and tested against Zed 1.33.0 / extension API `0.7.0`).
- **Node.js 20+** reachable by Zed. Zed's managed Node runtime is preferred; if unavailable, `node` must be on your shell `PATH`.
- Only when building from source: **Rust** with the `wasm32-wasip2` target, and **npm**.

## Installation

### Use the copy in this repository (already linked on this machine)

The extension is installed as a Zed dev extension — Zed's `extensions/installed/easylog` is a symlink to this folder. To check or re-link it manually:

```sh
ln -sfn /Users/mohamedtharwat000/easylog \
  "$HOME/Library/Application Support/Zed/extensions/installed/easylog"
```

Then reload extensions from Zed's command palette (`zed: reload extensions`). If a window was already open, restart Zed (or open the project in a new window) so the language server is registered for that project.

### Install as a dev extension from Zed

1. Build the bundled language server:

   ```sh
   cd server
   npm ci
   npm run build
   ```

2. Make sure `cargo` is on Zed's `PATH` and the WASI target is installed:

   ```sh
   rustup target add wasm32-wasip2
   ```

3. In Zed: open the command palette and run **`zed: install dev extension`**, then choose this folder.

Zed compiles the Rust extension (`src/lib.rs`) and embeds the built server bundles into the WASM module. Because the bundles are embedded at compile time, after changing anything under `server/` run `npm run build` and then rebuild the extension (for example with **`zed: rebuild dev extension`**, or by running `cargo build --target wasm32-wasip2 --release` and copying `target/wasm32-wasip2/release/easylog.wasm` to `extension.wasm`).

### Verify it is running

Open a `.js`, `.ts`, or `.tsx` file (or try `examples/demo.ts`). Within a moment after typing, console logs appear at the end of the lines that produced them. (See [Configuration](#configuration) if you want automatic values for every declaration/expression too.) In `~/.config/zed/settings.json`, make sure inline diagnostics are on (they usually are by default):

```json
{
  "diagnostics": {
    "inline": {
      "enabled": true
    }
  }
}
```

Inline rendering uses the first line of a diagnostic message, which is why multi-event lines are compact previews. Hover the inline log (diagnostic popup) or the source line (hover popup) to see the full expanded output in a scrollable Markdown dialog, and use the popup's copy button to copy it.

## Enable / disable (global or current file)

Zed 1.33 extensions cannot register their own command-palette commands, so two **Zed tasks** are provided instead. Press `cmd-shift-p` (command palette), run **`task: spawn`**, and pick:

- **`EasyLog: Toggle Current File`** — pause or resume just the file you are editing.
- **`EasyLog: Toggle Globally`** — disable EasyLog for every file, or enable it again.

Optionally, **`EasyLog: Resume All Files`** clears all per-file pauses and turns the global switch back on.

Stopping clears inline output for the affected file(s), cancels pending timers/results, and stops runner processes. Edits while stopped produce no output. Running the task again immediately re-runs the latest text and resumes live output. The global switch and per-file pauses are independent: a file paused on its own stays paused after EasyLog is re-enabled globally until you resume that file (or run **Resume All Files**).

State lives outside Zed, so it persists across restarts:

- `~/.easylog/paused/` — one small marker file per paused path.
- `~/.easylog/disabled` — present while EasyLog is disabled globally.

The underlying command is a standalone script and can also be run from a terminal:

```sh
/Users/mohamedtharwat000/easylog/bin/easylog-toggle /absolute/path/to/file.ts
/Users/mohamedtharwat000/easylog/bin/easylog-toggle --global
/Users/mohamedtharwat000/easylog/bin/easylog-toggle --resume-all
```

The tasks are defined in `~/.config/zed/tasks.json` (created for this machine). If you move this repository, update the paths there. To copy the definitions to another machine, add:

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
  }
]
```

The tasks run only on macOS/Linux (they need `/bin/sh` and `shasum` or `sha256sum`).

### Optional keyboard shortcuts

To skip the palette, bind the tasks in `~/.config/zed/keymap.json` (pick shortcuts you do not use for anything else):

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

## Configuration

All settings are optional and live under `lsp.easylog.settings`:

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

| Setting | Default | Description |
| --- | --- | --- |
| `debounceMs` | `300` | Delay after a change before re-running (0–5000 ms). |
| `timeoutMs` | `5000` | How long to wait for top-level code and background async work (200–60000 ms). |
| `syncTimeoutMs` | `3000` | Watchdog for blocking synchronous code such as an infinite loop (250–60000 ms). |
| `showValues` | `false` | When `true`, also show automatic value probes for declarations, destructuring, and expression statements. Leave `false` for console-only output (plus errors). |
| `maxFileSizeBytes` | `524288` | Files larger than this are skipped (1 KiB–10 MiB). |
| `maxRunners` | `2` | Maximum number of live runner processes per workspace (1–16). Runners for the least recently edited documents are stopped when the limit is reached; their last inline output stays until the next edit restarts a runner. |

Runner processes also exit after 30 seconds without a run (`EASYLOG_RUNNER_IDLE_MS` overrides this for testing), so opening many JavaScript/TypeScript tabs does not keep one Node process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

Settings nested under a `"easylog"` or `"easyLog"` key are also accepted.

### Binary overrides

The extension honors Zed's standard `lsp.easylog.binary` overrides:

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
- `env` adds environment variables. `EASYLOG_DEBUG_LOG=/path/to/file` writes a trace of LSP messages, runs, and published diagnostics to that file — useful when debugging inside Zed, where language-server stderr is hard to see.

### Turning it off for some languages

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
Zed ──LSP──▶ Rust extension (WASM)
                │  spawns Node with embedded server bundle
                ▼
         LSP server (server/src/server.js) ──fork──▶ runner process (runner.js)
                │                                       │
                │  publishes textDocument/publishDiagnostics (one per line)
                ▼                                       ▼
         inline hints + hover                    transformed code runs in a vm context
```

- **Instrumentation** (`server/src/instrument.js`): the file is parsed with Babel (TypeScript + React presets, CommonJS module transform). In the default console-only mode, `console.*` calls are left in place and recorded by the runner's sandbox `console` with their call-site line. With `showValues: true`, an extra pass inserts value probes after variable declarations and expression statements and wraps `console.*` calls. Generated code keeps one line per source line where possible so errors and logs map back to the right row.
- **Runner** (`server/src/runner.js`): a persistent child process per document executes the transformed code inside a fresh `vm` context. It provides a custom `require` for relative TS/JS/JSON modules and packages, wraps timers and `fetch` so pending async work can be tracked, enforces the async window, and is killed/restarted after blocking synchronous code hits the watchdog.
- **Server** (`server/src/server.js`): debounces edits, keeps one runner per open document, turns events into hint diagnostics (one per line, zero-width at end of line), uses error diagnostics for runtime/syntax errors, and answers hover requests with the full output for the line.
- **Extension** (`src/lib.rs`): registers the `easylog` language server for `JavaScript`, `TypeScript`, and `TSX`, resolves Node via `zed::node_binary_path()` with a fallback to `node` in the worktree shell, and writes the embedded server bundles into Zed's extension work directory.

Output from module top-level evaluation is suppressed so importing a module does not spam values; logs from functions defined in imported modules are attributed to the calling line in the main file.

## Security and privacy

**This extension executes your code automatically as you open and edit files**, including top-level code and imported modules, similar to Quokka in VS Code. It also allows code to use `fetch`/network access and normal Node APIs available in the runner.

- Only open and edit code you trust. Do not use this on untrusted repositories.
- The `vm` context and timeouts are reliability features, **not a security sandbox**.
- Inline display is console-only by default: automatic value probes are off unless you set `showValues: true`, so only values you explicitly log (or probe) are rendered. Console output and error messages can still contain sensitive data — avoid logging secrets.
- Prefer disabling the server for languages or removing the extension if you do not want automatic evaluation.

## Limitations

- This is a focused live-console scratchpad, not a full Quokka/Wallaby replacement: no coverage gutter, no inline timing/profiling, no debugger integration, no npm auto-install.
- Inline output is rendered as diagnostics, so only the first line of a message is visible inline; hover the inline log or line (or open the Problems panel) for the expanded Markdown dialog with the full output. Very long values are still capped (inspect depth 5, strings/arrays capped, 240-char inline preview; dialogs keep up to 20,000 characters per event and 60,000 per line).
- To keep the editor responsive, a run records at most 40 events per line and 5000 events overall; output beyond that is suppressed with a notice.
- Async output is collected only until the run settles, capped by `timeoutMs` (default 5 s). Timers or requests still pending after that are cancelled.
- TSX uses Babel's automatic JSX runtime (`react/jsx-runtime`), so `react` must be installed in the project for TSX files to run. Plain TS/JS with JSX-like generics is unaffected.
- Syntax/runtime line mapping is approximate for unusual constructs (multiple statements per line, non-ASCII text, generated helpers); output shown is from the most recent completed run, and stale output is cleared as you type.
- Zed's own TypeScript language server (`vtsls`) continues to run alongside this one; both may contribute diagnostics.

## Development

```sh
cd server
npm ci
npm test          # builds bundles and runs 51 unit + LSP integration tests
npm run build     # bundles easylog-server.cjs and easylog-runner.cjs into server/dist
```

Rebuild the extension WASM after changing the server:

```sh
cd server && npm run build && cd ..
cargo build --target wasm32-wasip2 --release
cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
```

Project layout:

```
extension.toml              Zed extension manifest ([lib] + language server registration)
Cargo.toml / src/lib.rs     Rust WASM extension (embeds server bundles, launches Node)
extension.wasm              Built extension
bin/easylog-toggle          Shell script for per-file and global enable/disable tasks
examples/                   Small demo files (JS, TS, imports)
server/src/instrument.js    Babel instrumentation (console wrapping, value probes)
server/src/runner.js        VM runner: timers/fetch tracking, module loading
server/src/server.js        LSP server: document lifecycle, runs, pause/reload
server/src/runner-client.js Runner process management, watchdog, idle exit
server/src/diagnostics.js   Inline previews + full Markdown dialog rendering
server/src/pause.js         Per-file pause markers and global disable switch
server/src/format.js        Value/console formatting helpers
server/src/logging.js       stderr + optional EASYLOG_DEBUG_LOG logging
server/test/                Node test suite (instrumentation + end-to-end LSP over stdio)
```

## License

MIT — see [LICENSE](LICENSE).
