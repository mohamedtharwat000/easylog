# Quokka for Zed

A live JavaScript / TypeScript scratchpad for [Zed](https://zed.dev): run your file as you type and see `console` output inline, Quokka-style. It is **console-only by default** — you choose what to display by logging it — with optional automatic value probes.

> **Unofficial project.** This is not affiliated with or endorsed by Quokka or Wallaby.js. It is an independent extension that brings a similar workflow to Zed.

![status](https://img.shields.io/badge/status-experimental-orange)

## Features

- **Console-only by default** — only explicit `console.log`, `warn`, `error`, `info`, `debug`, `table`, and other console calls are shown, on the line that called them. You decide what data to display.
- **Opt-in live values** — set `"showValues": true` to also show automatic probes for variable declarations, destructuring, and expression statements.
- **JavaScript, TypeScript, and TSX** — types, interfaces, enums, classes, generics, and JSX are stripped/transformed on the fly, no build step or config needed.
- **Local imports work** — relative `import`/`require` of `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, and packages from `node_modules` are resolved from the file's location.
- **Async output** — `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are tracked while the run is active.
- **Errors where they happen** — syntax errors show a code frame; runtime errors are placed on the line that threw (red error diagnostic).
- **Full detail on hover** — inline previews are compact; hover a line (or open the Problems panel) for the complete multi-line output.
- **Start / stop per file** — pause live evaluation for the current file from Zed's command palette and resume it later; paused files show no inline output and run no code.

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

The extension is installed as a Zed dev extension — Zed's `extensions/installed/quokka-zed` is a symlink to this folder. To check or re-link it manually:

```sh
ln -sfn /Users/mohamedtharwat000/zed-quokka \
  "$HOME/Library/Application Support/Zed/extensions/installed/quokka-zed"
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

Zed compiles the Rust extension (`src/lib.rs`) and embeds the built server bundles into the WASM module. Because the bundles are embedded at compile time, after changing anything under `server/` run `npm run build` and then rebuild the extension (for example with **`zed: rebuild dev extension`**, or by running `cargo build --target wasm32-wasip2 --release` and copying `target/wasm32-wasip2/release/quokka_zed.wasm` to `extension.wasm`).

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

Inline rendering uses the first line of a diagnostic message, which is why multi-event lines are compact previews. Hover the line to see the full output.

## Start / stop on the current file

Zed 1.33 extensions cannot register their own command-palette commands, so the per-file toggle is exposed as a **Zed task** instead:

1. Open the file you want to pause or resume.
2. Press `cmd-shift-p` (command palette) and run **`task: spawn`**.
3. Pick **`Quokka: Toggle on Current File`**.

Pausing clears that file's inline output, cancels its pending timers/results, and stops its runner process. Edits while paused produce no output. Running the same task again immediately re-runs the latest text and resumes live output. **`Quokka: Resume All Files`** removes all pause markers.

Pause markers live in `~/.quokka-zed/paused/` (one small file per paused path), so a paused file stays paused across Zed restarts until you resume it. The underlying command is a standalone script and can also be run from a terminal:

```sh
/Users/mohamedtharwat000/zed-quokka/bin/quokka-toggle /absolute/path/to/file.ts
```

The tasks are defined in `~/.config/zed/tasks.json` (created for this machine). If you move this repository, update the path there. To copy the definition to another machine, add:

```json
[
  {
    "label": "Quokka: Toggle on Current File",
    "command": "sh \"/absolute/path/to/zed-quokka/bin/quokka-toggle\" \"$ZED_FILE\"",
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

The task runs only on macOS/Linux (it needs `/bin/sh` and `shasum` or `sha256sum`).

### Optional keyboard shortcut

To skip the palette, bind the task in `~/.config/zed/keymap.json` (pick a shortcut you do not use for anything else):

```json
[
  {
    "context": "Workspace",
    "bindings": {
      "cmd-alt-shift-q": ["task::Spawn", { "task_name": "Quokka: Toggle on Current File" }]
    }
  }
]
```

## Configuration

All settings are optional and live under `lsp.quokka-zed.settings`:

```json
{
  "lsp": {
    "quokka-zed": {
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

Runner processes also exit after 30 seconds without a run (`QUOKKA_ZED_RUNNER_IDLE_MS` overrides this for testing), so opening many JavaScript/TypeScript tabs does not keep one Node process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

Settings nested under a `"quokka-zed"` or `"quokkaZed"` key are also accepted.

### Binary overrides

The extension honors Zed's standard `lsp.quokka-zed.binary` overrides:

```json
{
  "lsp": {
    "quokka-zed": {
      "binary": {
        "path": "/absolute/path/to/node",
        "arguments": ["/absolute/path/to/quokka-zed-server.cjs"],
        "env": { "QUOKKA_ZED_DEBUG_LOG": "/tmp/quokka-zed.log" }
      }
    }
  }
}
```

- `path` overrides the Node.js executable (defaults to Zed's Node runtime, then `node` from the shell environment).
- `arguments` overrides the server entry arguments; normally leave this unset.
- `env` adds environment variables. `QUOKKA_ZED_DEBUG_LOG=/path/to/file` writes a trace of LSP messages, runs, and published diagnostics to that file — useful when debugging inside Zed, where language-server stderr is hard to see.

### Turning it off for some languages

The server starts automatically for JavaScript, TypeScript, and TSX. To keep it installed but disabled for a language, exclude it in your language server list:

```json
{
  "languages": {
    "JavaScript": { "language_servers": ["!quokka-zed", "..."] },
    "TypeScript": { "language_servers": ["!quokka-zed", "..."] },
    "TSX": { "language_servers": ["!quokka-zed", "..."] }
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
- **Extension** (`src/lib.rs`): registers the `quokka-zed` language server for `JavaScript`, `TypeScript`, and `TSX`, resolves Node via `zed::node_binary_path()` with a fallback to `node` in the worktree shell, and writes the embedded server bundles into Zed's extension work directory.

Output from module top-level evaluation is suppressed so importing a module does not spam values; logs from functions defined in imported modules are attributed to the calling line in the main file.

## Security and privacy

**This extension executes your code automatically as you open and edit files**, including top-level code and imported modules, just like Quokka does in VS Code. It also allows code to use `fetch`/network access and normal Node APIs available in the runner.

- Only open and edit code you trust. Do not use this on untrusted repositories.
- The `vm` context and timeouts are reliability features, **not a security sandbox**.
- Inline display is console-only by default: automatic value probes are off unless you set `showValues: true`, so only values you explicitly log (or probe) are rendered. Console output and error messages can still contain sensitive data — avoid logging secrets.
- Prefer disabling the server for languages or removing the extension if you do not want automatic evaluation.

## Limitations

- This is a focused Quokka-style tool, not a full Quokka/Wallaby replacement: no coverage gutter, no inline timing/profiling, no debugger integration, no npm auto-install.
- Inline output is rendered as diagnostics, so only the first line of a message is visible inline; hover or the Problems panel shows the rest. Very long values are truncated in previews (inspect depth 5, strings/arrays capped, 240-char inline preview).
- To keep the editor responsive, a run records at most 40 events per line and 5000 events overall; output beyond that is suppressed with a notice.
- Async output is collected only until the run settles, capped by `timeoutMs` (default 5 s). Timers or requests still pending after that are cancelled.
- TSX uses Babel's automatic JSX runtime (`react/jsx-runtime`), so `react` must be installed in the project for TSX files to run. Plain TS/JS with JSX-like generics is unaffected.
- Syntax/runtime line mapping is approximate for unusual constructs (multiple statements per line, non-ASCII text, generated helpers); output shown is from the most recent completed run, and stale output is cleared as you type.
- Zed's own TypeScript language server (`vtsls`) continues to run alongside this one; both may contribute diagnostics.

## Development

```sh
cd server
npm ci
npm test          # builds bundles and runs 46 unit + LSP integration tests
npm run build     # bundles server.cjs and runner.cjs into server/dist
```

Rebuild the extension WASM after changing the server:

```sh
cd server && npm run build && cd ..
cargo build --target wasm32-wasip2 --release
cp target/wasm32-wasip2/release/quokka_zed.wasm extension.wasm
```

Project layout:

```
extension.toml          Zed extension manifest ([lib] + language server registration)
Cargo.toml / src/lib.rs Rust WASM extension (embeds server bundles, launches Node)
extension.wasm          Built extension
bin/quokka-toggle       Shell script that pauses/resumes one file (used by the Zed task)
examples/               Small demo files (JS, TS, imports)
server/src/instrument.js Babel instrumentation
server/src/runner.js     VM runner, timers/fetch tracking, module loading
server/src/server.js     LSP server, diagnostics, hover, config
server/src/format.js     Value/console formatting
server/test/             Node test suite (instrumentation + end-to-end LSP over stdio)
```

## License

MIT — see [LICENSE](LICENSE).
