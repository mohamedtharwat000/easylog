<div align="center">

# EasyLog

**A free, open-source live scratchpad for [Zed](https://zed.dev) and [VS Code](https://code.visualstudio.com).**
Write code, see runtime values appear inline as you type, and hover any value for a rich, scrollable inspector.

![status](https://img.shields.io/badge/status-experimental-orange)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![editors](https://img.shields.io/badge/editors-Zed%20%7C%20VS%20Code-007ACC)
![languages](https://img.shields.io/badge/languages-JS%20%C2%B7%20TS%20%C2%B7%20JSX%20%C2%B7%20TSX%20%C2%B7%20Python-3c873a)

<a href="docs/screenshots/hero.png"><img src="docs/screenshots/hero.png" alt="EasyLog in VS Code: live console output appears inline on each line and hovering shows a rich, pretty-printed dialog" width="900"></a>

<sub>Screenshots use VS Code's Default Dark Modern theme. In Zed the same output appears as hoverable inlay hints.</sub>

</div>

> **Unofficial project.** EasyLog is inspired by Quokka but is not affiliated with or endorsed by Quokka or Wallaby.js.

No launch configuration. No breakpoints. No watch pane. No terminal tab. Just write a `console.log` (or turn on `showValues`), save nothing, and the live value appears inline — hover it for the complete, pretty-printed, syntax-highlighted result.

```ts
const prices = [12, 18, 7];
const total = prices.reduce((sum, n) => sum + n, 0);

console.log("total:", total);  // ← EasyLog shows: total: 37
```

## Why EasyLog?

- **Debug without a debugger** — skip launch configs, breakpoints, and stepping; see values right next to the code that produced them.
- **A fast feedback loop for learning** — edit one thing and immediately see what the runtime does, in JavaScript, TypeScript, or Python.
- **Free, with no paid tier** — MIT-licensed, every feature is in the open-source extension, with no accounts, trials, or locked features.
- **Built to grow across languages** — the server talks to dependency-inverted language adapters, so new runtimes plug in without rewriting the editors or UI.

## Features

- **Live re-run as you type** — files rerun after a short debounce (default 300 ms) in a persistent per-file process; output appears on the call-site lines.
- **Console-only by default** — shows only what you log with `console.*` or Python `print()`/stdout/stderr. Errors are always shown.
- **Opt-in value probes** — set `showValues: true` to also show values for JS/TS declarations, destructuring, and expression statements, and Python assignments and expressions.
- **Rich hover dialog** — full value pretty-printed with syntax highlighting and a type header (bare JS type names like `Number`, `Array`, `Object`; Python type names like `int`, `dict`). No item or depth cutoff.
- **Errors where they happen** — runtime errors are underlined on the throwing line with the full JS stack or Python traceback; syntax errors show a code frame.
- **Real project imports** — relative TS/JS/JSON modules, dynamic imports, `tsconfig.json`/`jsconfig.json` aliases, `node_modules` packages (including extensionless ESM subpaths), and local Python modules.
- **Async-aware** — timers, promises, `fetch`, and top-level `await` are tracked while a run is active, with a watchdog for blocking code.
- **Explicit start / stop** — four idempotent actions, stored outside the editors and shared between Zed and VS Code.

## Supported languages

| Language | Extensions | Runtime | Language IDs |
| --- | --- | --- | --- |
| JavaScript / JSX | `.js`, `.jsx`, `.mjs`, `.cjs` | Node.js VM runner | `javascript`, `javascriptreact` |
| TypeScript / TSX | `.ts`, `.tsx`, `.mts`, `.cts` | Node.js VM runner | `typescript`, `typescriptreact` |
| Python | `.py`, `.pyw` | Python 3 interpreter | `python` |

- Skipped: `*.d.ts`/`*.d.mts`/`*.d.cts`, `node_modules`, `.pyi` stubs, `__pycache__`, `site-packages`, `dist-packages`.
- TypeScript types, interfaces, enums, classes, generics, and JSX are transformed on the fly by Babel — no build step or project config. JSX uses Babel's automatic runtime, so `react` must be installed.
- Zed registers `JavaScript`, `TypeScript`, `TSX`, and `Python` (JSX files are handled as JavaScript). VS Code activates on the language IDs above.

### Planned language runtimes

A 2026-12-26 audit of npm/WebAssembly runtimes is in **[docs/RUNTIME-AUDIT.md](docs/RUNTIME-AUDIT.md)**. Short version — none of these are shipped yet:

- **Next up:** Pyodide as an optional Python fallback, Lua via `wasmoon`, C/C++ via `@live-codes/clang-wasm` (real Clang 22), and Java via `@live-codes/java-wasm` (real `javac` + TeaVM; needs a Node worker wrapper). Compiled languages start console-only.
- **Experimental:** Rust via Miri — real std-only Rust, but a large download, Node wrapper, and license clarification are needed first.
- **Not yet:** Go has no drop-in npm/WASM runtime (system `go run` later); Ruby's WASM build is ~93 MB; PHP's Node WASM build is GPL.
- **Plan:** download runtime assets on first use, verify checksums, and cache them under `~/.easylog/runtimes/` — never embed them in the VSIX or Zed WASM. JS/TS remain native, and system Python stays primary.

## Quick start

### Requirements

- **Editor:** Zed 1.33.0+ (extension API `0.7.0`) **or** VS Code 1.90.0+.
- **Node.js 20+** for Zed (Zed's managed runtime is preferred; otherwise `node` on `PATH`). VS Code uses its own built-in runtime.
- **Python 3** for Python files (`python3`, then `python`, on `PATH` plus common install locations; override with `EASYLOG_PYTHON`).
- **Building from source:** Node.js 20+ with npm; for Zed also Rust with the `wasm32-wasip2` target.

### VS Code

**From the Marketplace** (once published): search for **EasyLog** by `mohamedtharwat000`, or run:

```sh
code --install-extension mohamedtharwat000.easylog
```

**From a local VSIX build:**

```sh
npm --prefix server ci
npm run package
code --install-extension easylog-0.1.0.vsix
```

Trust the workspace on first use — EasyLog executes the open file and is disabled in Restricted Mode. Server logs are in the **EasyLog** output channel.

### Zed

**From the extension registry** (once published): run `zed: extensions`, search for **EasyLog**, and click **Install**.

**As a local dev extension:**

```sh
npm --prefix server ci
npm run build
rustup target add wasm32-wasip2   # first time only
cargo build --release --target wasm32-wasip2
cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
```

Then run `zed: install dev extension` and pick this repository (or `zed: reload extensions` if it is already installed as a dev extension; open a new Zed window if the server is not picked up). After changing anything under `server/` or `shared/`, run `npm run build` and rebuild the extension (the server bundles are embedded in the WASM).

**Required Zed settings** — enable both inline diagnostics (error popups) and inlay hints (hoverable values):

```json
{
  "diagnostics": { "inline": { "enabled": true } },
  "inlay_hints": { "enabled": true }
}
```

In Zed, hover the displayed inline hint after the line to open the full dialog. Error diagnostics stay inline and their popup has **Copy Diagnostic**.

### Verify it is running

Open `examples/demo.ts` or a new file:

```ts
const values = [3, 1, 4, 1, 5];
console.log("sorted:", [...values].sort());
```

You should see `sorted: [ 1, 1, 3, 4, 5 ]` after the log line. Hover the output in Zed, or the source line in VS Code, for the full dialog.

If nothing appears, check the **EasyLog** output channel in VS Code, Zed's `diagnostics.inline.enabled` and `inlay_hints.enabled`, workspace trust, and that `node` (for Zed) or Python (for `.py` files) is available.

## How to use EasyLog

### 1. Console output is the default

EasyLog only shows what you actually log, which keeps output intentional even in large files.

```ts
const user = { name: "Ada", langs: ["TypeScript", "Rust"] };
const scores = [10, 20, 30];

console.log("user:", user.name, user.langs.length); // user: Ada 2
console.log("scores:", scores);                     // scores: [ 10, 20, 30 ]
```

```py
name = "Ada"
items = [1, 2, 3]

print("items:", items)            # items: [1, 2, 3]
print("metadata:", {"ok": True})  # pretty-printed as JSON in the dialog
```

![EasyLog in VS Code running a Python script: inline print output appears next to each call, and hovering opens a dialog with a pretty-printed dict](docs/screenshots/python.png)

*Python works the same way: `print()` output appears next to each call, and hovering opens the full value in a syntax-highlighted dialog.*

- Supported JS console methods: `log`, `info`, `warn`, `error`, `debug`, `dir`, `table`, `trace`, `assert`, `time`/`timeLog`/`timeEnd`, `count`/`countReset`. `warn` and `error` add a `[warn] ` / `[error] ` prefix; a thrown `Error` is what creates a red error diagnostic.
- Python captures `print()` to stdout/stderr and direct `sys.stdout` / `sys.stderr` writes.
- A single string argument that looks like a JSON object or array is parsed and pretty-printed automatically. Multiple arguments are formatted like Node's `console.log` and Python's `print()`.

### 2. Automatic value probes (`showValues`)

Prefer not to write `console.log`? Turn on `showValues`:

```json
// VS Code settings.json
{ "easylog.showValues": true }
```

```json
// Zed settings.json
{ "lsp": { "easylog": { "settings": { "showValues": true } } } }
```

```ts
const user = { name: "Ada", age: 36 };
const total = [1, 2, 3].reduce((sum, n) => sum + n, 0); // total = 6
const { name, age } = user;                             // name = "Ada"  age = 36
total * 2;                                              // 12
```

![EasyLog showValues mode in VS Code: each declaration shows its runtime value inline](docs/screenshots/values.png)

*With `showValues: true`, declarations and expressions show their runtime values inline — no `console.log` needed.*

- **JS/TS:** variable declarations, destructuring declarations, and expression statements, rendered as `name = value` or just the value.
- **Python:** assignments (including annotated, augmented, and destructuring) and expression statements, rendered as `name = value`.
- Probes run in the same run as your code, so they reflect real runtime values, and the setting applies live without a restart.
- Leave it `false` when you want only deliberate logs.

### 3. The full log dialog

Hovering shows the complete output, not the compact preview:

- **Zed:** hover the displayed inline hint after the line.
- **VS Code:** hover the source line (not the preview text).

The dialog contains:

1. **A type header.** For JS/TS it is the bare type from `Object.prototype.toString.call(value)` — e.g. `Number`, `String`, `Array`, `Object`, `Map`, or a custom `Symbol.toStringTag`; multiple arguments are joined with ` · ` (e.g. `String · Array`). For Python it is the Python type name (`int`, `str`, `list`, `dict`, …).
2. **The full detail**, pretty-printed with syntax highlighting (`json`, `js`, `python`, or `text`) and no depth limit or item/string cutoff.
3. **Copy.** In VS Code the title has a **Copy full output** link. In Zed, error popups have **Copy Diagnostic**; inlay tooltips are selectable text.

![EasyLog hover dialog in VS Code showing an array of objects pretty-printed with syntax highlighting](docs/screenshots/dialog.png)

*The hover dialog is scrollable and shows the full value, not the compact preview.*

**Inline preview rules:** multiple events on one line are joined with `  │  `, identical previews are deduplicated, and the preview is collapsed to one line and capped at 240 characters. At most 5 items are previewed inline (the rest show as `… (+N more)`), while the dialog still lists everything. Hard caps: 40 events per line and 5000 events per run.

### 4. Errors where they happen

Errors are always reported, even in console-only mode.

- **Runtime errors** get a red range on the line that threw or raised, with the cleaned JS stack or Python traceback (local project frames) in the hover.
- **Syntax errors** show a code frame pointing at the offending token or line.
- **Inspect/copy:** Zed shows a diagnostic popup with **Copy Diagnostic**. VS Code uses its native diagnostic hover (full message once) plus **EasyLog: Copy full output** in the Quick Fix menu (or lightbulb).
- Output logged before the failure stays visible; a runtime error ends that run, and fixing the code reruns automatically. `console.error("oops")` is only a normal log line with an `[error] ` prefix — use `throw` or Python `raise` for real diagnostics.

![EasyLog in VS Code: a runtime error is underlined on the line that threw, with the native hover showing the error message, stack trace, and Quick Fix link](docs/screenshots/error.png)

*Runtime errors land on the line that threw. Hover shows the stack trace; **Quick Fix** offers **EasyLog: Copy full output**.*

### 5. Loops, branches, imports, and async

**Logs inside loops work.** Every iteration executes the log and appends its output to the same call-site line, joined with `  │  ` in the preview; the dialog lists all iterations (up to the 40/line cap).

```ts
for (let n = 1; n <= 7; n += 1) console.log("n", n);
// inline:  n 1  │  n 2  │  n 3  │  n 4  │  n 5  │  … (+2 more)
// hover:   includes n 6 and n 7 as well
```

**Dead branches produce nothing.** EasyLog reports what actually runs — it does not evaluate untaken branches. A log or `showValues` probe inside `if (false) { … }`, an untaken `else`, or a condition that is false at runtime never fires, so no phantom output appears. For JS/TS, `showValues` also skips `for`-loop head declarations (`for (let i = 0; …)`) and single-statement bodies without braces; logs in single-statement loop bodies like `for (…) console.log(…)` still work. Python probes inside loop and function bodies run on each execution.

**Imports and aliases.** Relative `import`/`require` and dynamic `import()` resolve `.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts/.json`; `tsconfig.json`/`jsconfig.json` `paths`, `baseUrl`, and `extends` work; `node_modules` packages load from the file's location, including ESM packages with extensionless subpath imports. Node built-ins work. Output logged while evaluating an imported module is not attributed to your document's lines; logs from functions it exports are attributed to the calling line in your file. Python resolves local modules from the document folder and project working directory.

**Async work.** `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are collected while a run is active, up to `timeoutMs` (default 5000 ms). Python `asyncio` tasks and top-level `await` follow the same window. Blocking code (e.g. `while (true) {}`) is stopped by the `syncTimeoutMs` watchdog (default 3000 ms) and restarted on the next edit. `input()` is not available in Python because stdin carries the runner protocol.

### 6. Start and stop: per file or globally

| Action | What it does |
| --- | --- |
| **Start on Current File** | Run the current file and clear its per-file stop override. |
| **Stop on Current File** | Stop the current file and clear its output. |
| **Start Globally** | Run every file and clear all per-file overrides. |
| **Stop Globally** | Stop every file and clear all per-file overrides. |

All four actions are idempotent. A per-file override wins over the global switch; global start/stop resets all per-file overrides. Stopping clears inline output, cancels pending work, and stops runner processes. State persists across restarts and is shared between editors:

- `~/.easylog/paused/<hash>` — per-file override (`start` or `stop` on the first line; older markers are treated as `stop`).
- `~/.easylog/disabled` — present while the global switch is stopped.

- **VS Code:** all four commands are in the Command Palette: `easylog.startCurrentFile`, `easylog.stopCurrentFile`, `easylog.startGlobal`, `easylog.stopGlobal`.
- **Zed:** the actions are **Zed tasks** (Zed 1.33 cannot register palette commands), added to `~/.config/zed/tasks.json`; they call `bin/easylog-toggle`.
- **Terminal:** `/path/to/easylog/bin/easylog-toggle start-file /path/to/file.ts` (also `stop-file`, `start-global`, `stop-global`).

Full Zed task JSON, optional keybindings, environment variables, and the Zed binary override are in **[docs/EDITOR-NOTES.md](docs/EDITOR-NOTES.md)**.

### 7. Configuration

All settings have the same names, defaults, and ranges in both editors, and changes apply at runtime.

| Setting | Default | Range | Description |
| --- | --- | --- | --- |
| `debounceMs` | `300` | 0–5000 | Delay after a change before re-running (ms). |
| `timeoutMs` | `5000` | 200–60000 | How long to wait for top-level and background async work (ms). |
| `syncTimeoutMs` | `3000` | 250–60000 | Watchdog for blocking synchronous code (ms). |
| `showValues` | `false` | boolean | Also show automatic value probes. |
| `maxFileSizeBytes` | `524288` | 1 KiB–10 MiB | Files larger than this are skipped. |
| `maxRunners` | `2` | 1–16 | Maximum live runner processes per workspace (least recently edited are stopped). |

In VS Code use `"easylog.<setting>"` keys in `settings.json`; in Zed place them under `"lsp": { "easylog": { "settings": { … } } }`. Unused runner processes exit after 30 seconds of idleness and restart automatically on the next edit. See [docs/EDITOR-NOTES.md](docs/EDITOR-NOTES.md#configuration) for environment variables and advanced overrides.

### 8. Editor notes

- **Zed** — values are published as LSP inlay hints (tooltip = full Markdown dialog); errors are inline diagnostics with **Copy Diagnostic**. Keep `diagnostics.inline.enabled` and `inlay_hints.enabled` on. The extension locates Zed's managed Node runtime, falling back to `node` from the shell, and writes the embedded server bundles into its working directory.
- **VS Code** — value previews are drawn after the line as decorations and are intentionally **not** published as diagnostics, so they do not appear in the Problems panel and are not shown twice; errors use VS Code's native diagnostic hover. Server logs appear in the **EasyLog** output channel.

### 9. Tips and recipes

- **Explore an algorithm or recursion:** log inside the loop/function and read the merged per-line output or the full dialog.
- **Peek at JSON from `fetch`:** `console.log("response:", await (await fetch(url)).json())` — the dialog highlights the full JSON.
- **Reduce noise:** keep `showValues` off, or use **Stop on Current File** while editing unrelated lines.
- **Infinite loops:** the `syncTimeoutMs` watchdog kills the stuck runner and recovers on the next edit; lower `syncTimeoutMs` for faster recovery.
- **Slow async work:** raise `timeoutMs` so timers and requests can finish.

## Architecture

```
Zed ──LSP──▶ Rust WASM extension (src/lib.rs)
                  │ spawns Node with embedded server bundle
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/main.ts → server.ts)
                                                   │ language adapter + runner transport
                                                   ├── Node VM runner (server/src/runner.ts)
                                                   └── Python 3 runner (embedded script)
```

Both editors speak LSP to the same server. Language support is dependency-inverted behind a `LanguageAdapter` interface and injected at the composition root, so the server has no hard-coded JavaScript branches. The VS Code adapter ships a minimal dependency-free LSP client; tests cover instrumentation, adapters, LSP, Python, and DI.

The full request pipeline, project tree, adapter interfaces, and a step-by-step **Adding a new language** guide live in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Development

```sh
npm --prefix server ci
npm run typecheck
npm test                 # 78 server unit + LSP integration tests
npm run test:vscode      # 10 VS Code integration tests (needs local VS Code)
npm run build
npm run package          # produces easylog-0.1.0.vsix
```

For the Zed WASM bundle, run `npm run build` then `cargo build --release --target wasm32-wasip2` and copy `target/wasm32-wasip2/release/easylog.wasm` to `extension.wasm`. `examples/` contains small demo files (`demo.ts`, `demo.js`, `imports.ts` + `math.ts`).

## Publishing

Complete walkthroughs for the **VS Code Marketplace** (publisher setup, Trusted Publishing via GitHub Actions OIDC, PAT flow, manual VSIX upload, verification, common errors) and the **Zed Extension Registry** (prerequisites, submodule PR flow, updates) are in **[docs/PUBLISHING.md](docs/PUBLISHING.md)**.

Before the first release, run the full test suite and builds, then keep the version in sync in `package.json`, `extension.toml`, `Cargo.toml`, and the registry PR (`0.1.0` today). The repository is public at <https://github.com/mohamedtharwat000/easylog> and `LICENSE` (MIT) is at the root.

> **Zed policy note:** the registry's prerequisites say language-server extensions should not bundle the server and should use an ID suffix such as `-lsp` or `-language-server`. EasyLog currently embeds its server bundles in the WASM via `include_bytes!`; before opening a Zed registry PR, refactor to download release assets (and rename the ID if required) or ask maintainers for an exception. Local dev installs are unaffected. Details are in [docs/PUBLISHING.md](docs/PUBLISHING.md#step-0--check-zeds-publishing-prerequisites-important).

## Security and limitations

- EasyLog executes your open file locally with your user permissions — open only trusted code. It is disabled in VS Code Restricted Mode. EasyLog itself sends no telemetry and requires no account.
- Requires Node.js (bundled with VS Code, or Zed's runtime) and, for Python files, Python 3. JSX requires `react` in the project.
- Experimental project; official support targets Zed 1.33+ on macOS/Linux (Zed tasks need `/bin/sh` and `shasum`/`sha256sum`) and VS Code 1.90+. Syntax coverage beyond Babel/TypeScript and standard Python is intentionally minimal.

## FAQ

**Do logs inside loops work?**
Yes. Each iteration adds its output to the same line, joined with `  │  ` in the inline preview (first 5 items, then `… (+N more)`); the hover dialog shows all iterations, up to the 40-events-per-line cap (5000 per run).

**What about logs inside a dead `if` branch?**
Nothing is shown for code that does not execute. EasyLog does not statically evaluate branches, so logs and `showValues` probes inside `if (false) { … }`, untaken `else` blocks, or conditions that are false at runtime produce no output. `showValues` also skips `for`-loop head declarations and single-statement wrapper bodies in JS/TS.

**Why don't logged values appear in the VS Code Problems panel?**
Intentionally: value output is shown inline and in the hover dialog, and publishing it as a diagnostic would duplicate the hover message and clutter Problems. Only real errors appear there.

**How is this different from Quokka?**
EasyLog is an independent, unofficial project: free and MIT-licensed with no paid tier, open source, supports both Zed and VS Code, runs Python as well as JS/TS, and is built around dependency-inverted language adapters.

**Python is not found — what do I do?**
Install Python 3, or set `EASYLOG_PYTHON` to the interpreter path (see [docs/EDITOR-NOTES.md](docs/EDITOR-NOTES.md#configuration)).

**Can I use EasyLog in a project with path aliases and `node_modules`?**
Yes. Open the file inside the project; relative imports, `tsconfig.json`/`jsconfig.json` `paths`/`baseUrl`/`extends`, and `node_modules` packages resolve from the file's location.

## License

[MIT](LICENSE) © 2026 Mohamed Tharwat
