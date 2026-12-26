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

EasyLog is built around one idea: **you should be able to see what your code is doing without setting up a debugger.**

| If you want to… | Classic debug workflow | With EasyLog |
| --- | --- | --- |
| See a variable's value | Set a breakpoint, launch a debug session, step, inspect | Write a log or enable `showValues`; the value appears inline on that line |
| Explore how data changes | Add print statements, rerun manually in a terminal | Edit the file; EasyLog reruns automatically after each change |
| Understand an unfamiliar algorithm or library | Break it apart with temporary files | Log intermediate values in place and inspect the full structures in a hover dialog |
| Debug an async callback or API response | Configure breakpoints in async code, wait for pauses | `setTimeout`, promises, and `fetch` output are collected while the run is active |
| Learn a new language | Wire up an interpreter, build config, debugger config | Open a supported file; run it as-is with no build step or project setup |
| Find where something throws | Read a terminal stack trace and map it back by hand | Errors are underlined at the line that threw, with full stack or traceback |

**Made for learners.** If you are new to programming or to a language, EasyLog turns every edit into a feedback loop: change one thing, immediately see what the runtime produces. There is nothing to configure and no debugger concepts to learn first.

**Free, with no paid tier.** EasyLog is MIT-licensed and every feature is in the open-source extension. There are no accounts, subscriptions, trials, or locked features.

**Built to grow across languages.** JavaScript, TypeScript, TSX, JSX, and Python are supported today. The server is built on dependency-inverted language adapters, so adding another runtime means adding an adapter, not rewriting the server, editors, or formatting. The same live-value workflow can scale to more languages over time.

## Table of contents

- [Features](#features)
- [Supported languages](#supported-languages)
- [Quick start](#quick-start)
  - [Requirements](#requirements)
  - [Install in VS Code](#install-in-vs-code)
  - [Install in Zed](#install-in-zed)
  - [Verify it is running](#verify-it-is-running)
- [How to use EasyLog](#how-to-use-easylog)
  - [1. Console output is the default](#1-console-output-is-the-default)
  - [2. Automatic value probes (`showValues`)](#2-automatic-value-probes-showvalues)
  - [3. Inline previews](#3-inline-previews)
  - [4. The full log dialog](#4-the-full-log-dialog)
  - [5. Errors where they happen](#5-errors-where-they-happen)
  - [6. Imports, aliases, and real projects](#6-imports-aliases-and-real-projects)
  - [7. Async work and long-running code](#7-async-work-and-long-running-code)
  - [8. Start and stop: per file or globally](#8-start-and-stop-per-file-or-globally)
  - [9. Editor notes: Zed](#9-editor-notes-zed)
  - [10. Editor notes: VS Code](#10-editor-notes-vs-code)
  - [11. Configuration](#11-configuration)
  - [12. Tips and recipes](#12-tips-and-recipes)
- [Architecture and project structure](#architecture-and-project-structure)
  - [How it works](#how-it-works)
  - [Adding a new language](#adding-a-new-language)
  - [Project structure](#project-structure)
- [Publishing EasyLog](#publishing-easylog)
  - [Before you publish](#before-you-publish)
  - [Publish to the VS Code Marketplace](#publish-to-the-vs-code-marketplace)
  - [Publish to the Zed Extension Registry](#publish-to-the-zed-extension-registry)
  - [Release checklist](#release-checklist)
- [Security and privacy](#security-and-privacy)
- [Limitations](#limitations)
- [Development](#development)
- [FAQ](#faq)
- [License](#license)

## Features

- **Live re-run as you type** — after a short debounce (default 300 ms) EasyLog runs the active file in a persistent, per-document process and shows output on the lines that produced it. Output from the previous run is cleared while you type so you never read stale results.
- **Console-only by default** — only what you log is shown: JavaScript `console.*` calls and Python `print()` / `sys.stdout` / `sys.stderr`. Nothing is displayed for declarations unless you ask for it. Runtime and syntax errors are always shown.
- **Opt-in automatic value probes** — set `showValues: true` to also display values for JavaScript/TypeScript declarations, destructuring, and expression statements, and Python assignments and expression statements — no `console.log` needed.
- **JavaScript, TypeScript, JSX, TSX, and Python out of the box** — TypeScript types, interfaces, enums, classes, generics, and JSX are transformed on the fly by Babel; Python runs on your installed Python 3. No build step, bundler, or project configuration required.
- **Real project imports work** — relative `import` / `require` and dynamic `import()` of `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`, and `.json`, `tsconfig.json` / `jsconfig.json` `paths`, `baseUrl`, and `extends` aliases, and packages from `node_modules` — including ESM packages whose internal subpath imports omit file extensions. Python imports local modules from the document folder and the project working directory.
- **Async-aware execution** — `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are tracked while a run is active; Python `asyncio` tasks and top-level `await` follow the same timeout rules. Blocking synchronous code is stopped by a watchdog so an accidental infinite loop does not freeze the editor.
- **Errors where they happen** — syntax errors produce a code frame; runtime errors are placed on the line that threw or raised as a red diagnostic with the full JS stack or Python traceback. In Zed the error popup has **Copy Diagnostic**; in VS Code **Copy full output** is available from the error's hover and Quick Fix menu.
- **Readable log dialog** — inline previews stay compact. Hover the inline value in Zed or the source line in VS Code to open one scrollable Markdown dialog with:
  - a type header (for JavaScript/TypeScript the bare type name from `Object.prototype.toString.call`, e.g. `Number`, `String`, `Array`, `Map`, `Custom`; for Python the Python type name, e.g. `int`, `str`, `list`, `dict`),
  - the complete value, pretty-printed across multiple lines with syntax highlighting (`json`, `js`, `python`, or `text`),
  - no collapse to `… more items` for long arrays or objects.
- **Explicit start / stop, global or per file** — four direct, idempotent actions: **Start on Current File**, **Stop on Current File**, **Start Globally**, and **Stop Globally**. No toggle guessing. State persists outside the editors and is shared between Zed and VS Code.
- **No dependencies in the VS Code adapter** — the VS Code extension ships its own minimal LSP client and uses VS Code's built-in Node/Electron runtime. The Zed extension is a small Rust WASM wrapper around the same shared server.
- **Dependency-inverted language layer** — the server talks to a `LanguageAdapter` interface, not to JavaScript or Python directly. New languages plug in through a registry populated at the composition root.

## Supported languages

| Language | File extensions | Runtime | Language ids | Notes |
| --- | --- | --- | --- | --- |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` | Node.js VM runner | `javascript`, `javascriptreact` | JSX uses Babel's automatic runtime (`react` must be installed for JSX files). |
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` | Node.js VM runner | `typescript`, `typescriptreact` | Types, interfaces, enums, generics, and TSX are stripped/transformed on the fly. |
| Python | `.py`, `.pyw` | Python 3 interpreter | `python` | `.pyi` stubs and files under `__pycache__`, `site-packages`, or `dist-packages` are skipped. |

- JavaScript/TypeScript declaration files (`*.d.ts`, `*.d.mts`, `*.d.cts`) and files inside `node_modules` are skipped.
- In Zed, the extension registers the `JavaScript`, `TypeScript`, `TSX`, and `Python` languages (JSX files are handled as JavaScript). In VS Code, the language ids `javascript`, `javascriptreact`, `typescript`, `typescriptreact`, and `python` activate EasyLog.

## Quick start

### Requirements

- **Editor:** Zed 1.33.0 or newer (extension API `0.7.0`), **or** VS Code 1.90.0 or newer.
- **Node.js 20+** for Zed. Zed's managed Node runtime is preferred; if it is unavailable, `node` must be on your shell `PATH`. VS Code needs no separate Node install because it uses its own built-in runtime.
- **Python 3** to run `.py` / `.pyw` files. EasyLog looks for `python3`, then `python`, on `PATH` plus common install locations. Set `EASYLOG_PYTHON` to override the interpreter. A missing Python only affects Python files and shows a helpful error on them.
- **Only when building from source:** Node.js 20+ with npm, and for the Zed extension Rust with the `wasm32-wasip2` target.

### Install in VS Code

**From the Marketplace** (once the extension is published):

1. Open the Extensions view (`cmd-shift-x` / `ctrl-shift-x`), search for **EasyLog**, and install the one published by `mohamedtharwat000`.
2. Or install by id:

   ```sh
   code --install-extension mohamedtharwat000.easylog
   ```

**From a local VSIX build** (works right now without publishing):

```sh
npm --prefix server ci
npm run package
code --install-extension easylog-0.1.0.vsix
```

The VSIX bundles the VS Code adapter and shared modules into `dist/extension.js` and includes `server/dist/easylog-server.cjs` + `easylog-runner.cjs`. Reload VS Code after installing.

**From source without packaging:** open this repository in VS Code and start an Extension Development Host (`F5`), or launch one from a terminal:

```sh
code --extensionDevelopmentPath="$PWD" /path/to/workspace
```

VS Code asks you to trust the workspace on first use because EasyLog executes the open file; the extension is disabled in Restricted Mode. Server logs are available in the **EasyLog** output channel.

### Install in Zed

**From the Zed extension registry** (once the extension is published):

1. Open the command palette and run **`zed: extensions`**.
2. Search for **EasyLog** and click **Install**.

**As a local dev extension** (works right now without publishing):

```sh
npm --prefix server ci
npm run build
rustup target add wasm32-wasip2   # first time only
cargo build --release --target wasm32-wasip2
cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
```

Then either:

- run **`zed: install dev extension`** from the command palette and pick this repository folder, or
- if it is already installed on this machine, reload it with **`zed: reload extensions`**:

  ```sh
  ln -sfn "$HOME/easylog" \
    "$HOME/Library/Application Support/Zed/extensions/installed/easylog"
  ```

If a window was already open, restart Zed or open the project in a new window so the language server is registered for that project.

Zed compiles `src/lib.rs` and embeds the built server bundles (`server/dist/easylog-server.cjs` and `easylog-runner.cjs`) into the WASM module. Because those bundles are embedded at compile time, after changing anything under `server/` or `shared/` run `npm run build` and then rebuild the extension (for example with **`zed: rebuild dev extension`**, or with the cargo command above).

**Required Zed settings.** Enable both inline diagnostics (for error popups) and inlay hints (for the hoverable value output) in Zed's `settings.json`:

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

### Verify it is running

Open a `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`, `.py`, or `.pyw` file, or try one of the files in [`examples/`](examples) (`examples/demo.ts` is a good start). Within a moment after opening or typing, console logs should appear at the end of the lines that produced them.

Try it in a new file:

```ts
const values = [3, 1, 4, 1, 5];
console.log("sorted:", [...values].sort());
```

You should see `sorted: [ 1, 1, 3, 4, 5 ]` appear after the `console.log` line. Hover that output (Zed) or the source line (VS Code) to see the full dialog.

- **Zed:** hover the inline log itself — the displayed inlay hint after the code — to open the full expanded output. Error diagnostics appear inline and in the Problems panel, and their diagnostic popup has **Copy Diagnostic**.
- **VS Code:** hover the source line (not the preview) to open the Markdown dialog; use the **Copy full output** link in the popup. Errors get red underlines, appear in the Problems panel, and their native hover offers **Copy full output** in the Quick Fix menu.

If nothing appears: check the **EasyLog** output channel in VS Code, confirm Zed's `diagnostics.inline.enabled` and `inlay_hints.enabled` are on, make sure the workspace is trusted in VS Code, and check that `node` (for Zed) or Python (for `.py` files) is available.

## How to use EasyLog

### 1. Console output is the default

EasyLog is **console-only by default**: values appear only where you log them. This keeps output intentional and predictable, even in large files.

```ts
const user = { name: "Ada", langs: ["TypeScript", "Rust"] };
const scores = [10, 20, 30];

console.log("user:", user.name, user.langs.length); // user: Ada 2
console.log("scores:", scores);                     // scores: [ 10, 20, 30 ]
console.log("average:", scores.reduce((a, b) => a + b, 0) / scores.length);
```

Each `console.log` shows on the line that called it. The runner implements the common console surface:

- `console.log`, `console.info`, `console.debug`, `console.dir`, `console.table` — displayed as output.
- `console.warn` and `console.error` — displayed with a `[warn] ` / `[error] ` prefix. These are log output, not runtime exceptions (a thrown `Error` creates a red error diagnostic instead).
- `console.trace` and `console.assert` — displayed with a `[trace] ` / `[assert] ` prefix; `assert` only logs when the condition is falsy.
- `console.time` / `timeLog` / `timeEnd` and `console.count` / `countReset` — timing and counting helpers.
- Less common `console.*` methods are harmless no-ops so scratchpads that reference them still run.

Python works the same way. `print()` to stdout or stderr, and direct `sys.stdout` / `sys.stderr` writes, are captured and attached to the calling line:

```py
name = "Ada"
items = [1, 2, 3]

print("items:", items)            # items: [1, 2, 3]
print("metadata:", {"ok": True})  # formatted as JSON in the dialog
```

A single string argument that looks like a JSON object or array is parsed and pretty-printed automatically. Multiple arguments are formatted like Node's `console.log` (spaces between arguments, objects inspected with depth) and Python's `print()`.

![EasyLog in VS Code running a Python script: inline print output appears next to each call, and hovering opens a dialog with a pretty-printed dict](docs/screenshots/python.png)

*Python works the same way: `print()` output appears next to each call, and hovering opens the full value in a syntax-highlighted dialog.*

### 2. Automatic value probes (`showValues`)

If you would rather not write `console.log` at all, set `showValues` to `true`:

**VS Code** (`settings.json`):

```json
{
  "easylog.showValues": true
}
```

**Zed** (`settings.json`):

```json
{
  "lsp": {
    "easylog": {
      "settings": {
        "showValues": true
      }
    }
  }
}
```

Now declarations, destructuring, and expression statements are probed automatically:

```ts
const user = { name: "Ada", age: 36 };
const total = [1, 2, 3].reduce((sum, n) => sum + n, 0); // total = 6
const { name, age } = user;                             // name = "Ada"  age = 36
total * 2;                                              // 12
console.log("total", total);                            // total 6
```

- **JavaScript / TypeScript probes:** variable declarations (`const`, `let`, `var`), destructuring declarations, and expression statements. Probes render as `name = value`, or just the value for an anonymous expression statement.
- **Python probes:** assignments (`=`, annotated assignments, augmented assignments, tuple/list destructuring) and expression statements, except bare constants and direct `print()` calls. Python probes render as `name = value`.
- Probes are evaluated in the same run as your code, so they reflect real runtime values.
- `showValues` applies live when you change the setting — no editor restart needed.
- Leave it `false` when you want only deliberate logs. Probes are great for exploration and learning; explicit logs are great for focused output.

![EasyLog showValues mode in VS Code: each declaration shows its runtime value inline](docs/screenshots/values.png)

*With `"easylog.showValues": true`, every declaration shows its runtime value inline — no `console.log` needed.*

### 3. Inline previews

Every line with output gets one compact inline preview at the end of that line:

- Multiple events on the same line are joined with `  │  `.
- Identical previews are deduplicated.
- At most **5 items** are previewed per line; extra items are summarized as `… (+N more)`, and the dialog still contains all of them.
- Each preview is collapsed to a single line: newlines become ` ⏎ ` and tabs become two spaces.
- Previews are capped at **240 characters**, with a shallow inspect depth of 5.
- To keep the editor responsive, a run records at most **40 events per line** and **5000 events overall**; anything beyond that is suppressed with a notice.

Inline output is always from the most recent completed run. While you type, previous output is cleared until the new run finishes.

### 4. The full log dialog

Hovering shows the complete output, not the compact preview:

- **Zed:** hover the displayed inline log (the inlay hint label after the line). Zed opens the Markdown dialog as the inlay hint tooltip.
- **VS Code:** hover the source line. VS Code shows the Markdown dialog through the EasyLog hover provider.

The dialog contains:

1. **A type header.**
   - For JavaScript/TypeScript, the type name comes from `Object.prototype.toString.call(value)` with the `[object …]` wrapper removed:
     - primitives and built-ins: `Number`, `String`, `Boolean`, `Undefined`, `Null`, `BigInt`, `Symbol`, `Array`, `Object`, `Function`, `Map`, `Set`, `Date`, `RegExp`, `Error`, `Promise`, and so on;
     - objects with a custom `Symbol.toStringTag` show that tag instead, for example `Custom`;
     - multiple arguments are merged into a unique list joined by ` · `, for example `String · Array` or `String · Number`.
   - For Python, the header uses the Python type name, for example `str`, `int`, `float`, `bool`, `list`, `dict`, `tuple`, or `set`.
2. **One fenced code block with the full detail.**
   - JSON-shaped data is highlighted as `json`, other JavaScript values as `js`, and Python values as `python`; plain text and errors use `text`.
   - Arrays and objects are pretty-printed across multiple lines with no depth cap and no item/string cutoff in the dialog.
   - When a line has several events, the dialog includes all of them; if their languages differ, the richest language wins (`json` < `python` < `js`, with `text` lowest).
   - Each event is capped at 50,000 characters and each line at 60,000 characters; anything beyond that is truncated with a notice.
3. **Copy actions.**
   - **VS Code:** the dialog title includes a **Copy full output** link that copies the detail text to the clipboard (`easylog.copyOutput`). The status bar confirms the copy.
   - **Zed:** error diagnostic popups have **Copy Diagnostic**. Inlay hint tooltips do not have a copy button because Zed's shared hover popup hides code-block copy controls; select the text from the dialog if you need to copy a value.

![EasyLog hover dialog in VS Code showing an array of objects pretty-printed with syntax highlighting](docs/screenshots/dialog.png)

*The hover dialog shows the complete, scrollable value — not the compact preview.*

Example dialog in VS Code for `console.log("doubled:", doubled)` (shown as raw Markdown):

````markdown
**EasyLog** · line 2 · `String · Array` · [Copy full output](command:easylog.copyOutput?...)

```js
doubled: [
  2,
  4,
  6
]
```
````

### 5. Errors where they happen

Errors are always reported, even in console-only mode.

- **Runtime errors** are placed on the line that threw (or raised) with a red range:
  - JavaScript/TypeScript shows the cleaned stack trace from the runner;
  - Python shows the traceback with local project frames (installed-package frames are omitted);
  - the error message and location are shown in the inline error dialog.
- **Syntax errors** show a code frame pointing at the offending token or line.
- **How to inspect and copy:**
  - **Zed:** red inline diagnostic + Problems panel entry; the diagnostic popup has **Copy Diagnostic**.
  - **VS Code:** red squiggle + Problems panel entry; hover the error for VS Code's native diagnostic hover (which shows the full error once) and open the Quick Fix menu (or the lightbulb) for **EasyLog: Copy full output**. Error lines do not also show the custom EasyLog hover, so the message is never duplicated.
- **Error output before a failure is kept:** if line 1 logs a value and line 2 throws, line 1's output remains visible next to line 1 and the error is on line 2.

```ts
console.log("before");           // before
throw new Error("boom");         // ← error diagnostic on this line
```

- **What does not throw still logs:** `console.error("oops")` is displayed as a normal log line with an `[error] ` prefix; use `throw` or Python `raise` for real error diagnostics.
- A runtime error ends that run. Fix the code and EasyLog reruns automatically.

![EasyLog in VS Code: a runtime error is underlined on the line that threw, with the native hover showing the error message, stack trace, and Quick Fix link](docs/screenshots/error.png)

*Runtime errors land on the line that threw. Hover shows the stack trace; **Quick Fix** offers **EasyLog: Copy full output**.*

### 6. Imports, aliases, and real projects

EasyLog runs your file where it lives and resolves imports from that location, so most real projects work without configuration.

**JavaScript / TypeScript:**

```ts
import { distance } from "./math";                  // relative TS/JS/JSON modules
import data from "./data.json";                     // JSON imports
import { something } from "some-package";           // node_modules packages
import "next-auth/providers/credentials";           // extensionless ESM subpaths
const mod = await import("./lazy");                 // dynamic import
```

- Relative `import` / `require` and dynamic `import()` resolve `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, and `.json` files without a build step.
- Type-only imports are stripped; namespace exports, re-exports, and `import.meta` work.
- `tsconfig.json` / `jsconfig.json` `paths` (e.g. `"@/*": ["./src/*"]`), `baseUrl`, and `extends` are honored, so alias imports such as `import { db } from "@/lib/db"` resolve just like in your editor.
- Packages in `node_modules` are resolved from the file's location and project working directory. A module-resolution fallback lets ESM packages that import extensionless subpaths (for example `next-auth` importing `"next/server"`) load correctly instead of throwing `ERR_MODULE_NOT_FOUND`.
- Output emitted while evaluating an imported module (for example a top-level `console.log` inside it) is not attributed to lines in the active document. Logs from functions defined in imported modules are attributed to the calling line in your main file.
- TSX/JSX uses Babel's automatic runtime (`react/jsx-runtime`), so `react` must be installed in the project for JSX files to run. Plain TS/JS without JSX is unaffected.
- Node built-ins (`fs`, `path`, `crypto`, `node:child_process`, …) are available as in normal Node code.

**Python:**

```py
import helpers          # local module next to the file or on the project path
from utils import parse
```

Python imports resolve local modules from the document folder and the project working directory. Output from imported modules is attributed to the line in your file that triggered it.

### 7. Async work and long-running code

EasyLog keeps watching a run until it settles or the timeout window closes.

**JavaScript / TypeScript:**

```ts
setTimeout(() => console.log("later"), 100);       // collected while the run is active
setInterval(() => console.log("tick"), 250);       // repeats until the timeout window ends
Promise.resolve(42).then((n) => console.log(n));   // promises are tracked
const res = await fetch("https://example.com");    // top-level await + fetch work
console.log(await res.text());
```

**Python:**

```py
import asyncio

async def work():
    await asyncio.sleep(0.1)
    print("done")

asyncio.create_task(work())   # tasks are tracked
await asyncio.sleep(0.2)      # top-level await is supported
```

- The runner waits for top-level code and background async work up to `timeoutMs` (default 5000 ms). Timers or requests still pending after that are cancelled.
- `console.log` output from timers, callbacks, and promises appears when it fires, as long as the run is still active.
- Blocking synchronous code (for example `while (true) {}`) is detected by the `syncTimeoutMs` watchdog (default 3000 ms). The runner is killed and restarted on the next edit, so the editor stays responsive.
- Python runs in a persistent child process per file. `input()` is rejected because stdin is reserved for the runner protocol. Stdout/stderr writes are captured, and blocking Python code is handled by `syncTimeoutMs` the same way as JavaScript.

### 8. Start and stop: per file or globally

EasyLog exposes exactly four explicit actions with the same names in both editors:

| Action | What it does |
| --- | --- |
| **Start on Current File** | Run the current file and clear any stop override on it. |
| **Stop on Current File** | Stop running the current file and clear its output. |
| **Start Globally** | Run every file now and clear all per-file overrides. |
| **Stop Globally** | Stop every file and clear all per-file overrides. |

All four are **idempotent**: running the same action twice is harmless. The state model is a global switch plus an optional per-file override:

- A per-file override wins over the global switch, so **Start on Current File** also works while EasyLog is stopped globally.
- **Start Globally** and **Stop Globally** reset every per-file override, so a previous stop never acts like a lock against a global start, and a previous start override never survives a global stop.
- Stopping clears inline output, cancels pending timers/results, and stops runner processes. Edits while stopped produce no output.

State lives outside the editors, so it persists across restarts **and is shared between Zed and VS Code**:

- `~/.easylog/paused/<hash>` — one marker per file whose first line is `start` or `stop`. Old markers from the previous toggle version are treated as `stop`.
- `~/.easylog/disabled` — present while the global switch is stopped.

#### Zed

Zed 1.33's extension API cannot register new entries in the command palette, so EasyLog's four actions are provided as **Zed tasks**. Press `cmd-shift-p`, run **`task: spawn`**, and pick one of the exact four labels:

- `EasyLog: Start on Current File`
- `EasyLog: Stop on Current File`
- `EasyLog: Start Globally`
- `EasyLog: Stop Globally`

The tasks are defined in `~/.config/zed/tasks.json` and call the small shell CLI `bin/easylog-toggle` from this repository. On a new machine, add them yourself (on this machine they are already configured). If the repository is not at `/absolute/path/to/easylog`, update the paths. The tasks run only on macOS/Linux because they need `/bin/sh` and `shasum` or `sha256sum`.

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

To bypass the task picker, bind the four tasks directly in `~/.config/zed/keymap.json` (pick shortcuts you do not already use):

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

#### VS Code

All four commands appear directly in the Command Palette (`cmd-shift-p` / `ctrl-shift-p`):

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

#### Terminal

The same state can be controlled from any shell. The CLI is what the Zed tasks call:

```sh
/path/to/easylog/bin/easylog-toggle start-file /absolute/path/to/file.ts
/path/to/easylog/bin/easylog-toggle stop-file /absolute/path/to/file.ts
/path/to/easylog/bin/easylog-toggle start-global
/path/to/easylog/bin/easylog-toggle stop-global
```

All front ends share `~/.easylog/paused/` and `~/.easylog/disabled`, so starting or stopping a file from Zed is immediately seen by VS Code and vice versa. `EASYLOG_PAUSE_DIR` and `EASYLOG_DISABLED_FILE` override the marker locations.

### 9. Editor notes: Zed

- **Inline values are LSP inlay hints.** The EasyLog Zed adapter starts the shared server in inlay-hint mode. Value-only lines are published as inlay hints whose label is the compact preview and whose tooltip is the full Markdown dialog. Hover the displayed hint after the line to open it.
- **Errors are inline diagnostics** with red ranges and Problems panel entries; the diagnostic popup includes **Copy Diagnostic**.
- Keep both `"diagnostics": { "inline": { "enabled": true } }` and `"inlay_hints": { "enabled": true }` in Zed settings. With inlay hints disabled, only errors are shown inline.
- **Zed starts the server with Node.js.** The Rust extension locates Zed's managed Node runtime via `zed::node_binary_path()`, falling back to `node` from the worktree shell environment, and writes the embedded server/runner bundles into the extension's work directory.
- **Start/stop actions are tasks** (`bin/easylog-toggle`), as described above.
- **To keep EasyLog installed but disabled for some languages**, exclude it from the language server list:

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

### 10. Editor notes: VS Code

- **Inline previews are drawn after the line** as decorations, and errors get red underlines plus Problems panel entries.
- **Hover the source line** to open the Markdown dialog. Hovering the preview text itself does nothing because VS Code does not dispatch hover events to virtual text drawn after a line.
- **Value previews are intentionally not published as diagnostics.** VS Code's built-in marker hover would otherwise render the value's raw message next to the EasyLog dialog and show every logged value twice. Value lines still have the inline preview, rich hover dialog, and copy action, but they do not appear in the Problems panel.
- **Errors use VS Code's native diagnostic hover** (with **EasyLog: Copy full output** in the Quick Fix menu) and are not also shown through the custom hover provider, so errors are never duplicated either. The Problems panel lists errors only.
- **Server logs** appear in the **EasyLog** output channel (`View → Output → EasyLog`).
- **Workspace trust:** EasyLog executes the open file, so it is disabled in Restricted Mode; trust the workspace to use it.
- **No separate Node.js is needed:** the adapter spawns the shared server with VS Code's own Electron/Node runtime.

### 11. Configuration

All settings are optional and have the same names, defaults, and ranges in both editors.

| Setting | Default | Range | Description |
| --- | --- | --- | --- |
| `debounceMs` | `300` | 0–5000 | Delay after a change before re-running (milliseconds). |
| `timeoutMs` | `5000` | 200–60000 | How long to wait for top-level code and background async work (milliseconds). |
| `syncTimeoutMs` | `3000` | 250–60000 | Watchdog for blocking synchronous code such as an infinite loop (milliseconds). |
| `showValues` | `false` | boolean | When `true`, also show automatic value probes for declarations, destructuring, and expression statements. Leave `false` for console-only output plus errors. |
| `maxFileSizeBytes` | `524288` | 1 KiB–10 MiB | Files larger than this are skipped. |
| `maxRunners` | `2` | 1–16 | Maximum number of live runner processes per workspace. Runners for the least recently edited documents are stopped when the limit is reached; their last inline output stays until the next edit restarts a runner. |

**Zed** — settings live under `lsp.easylog.settings`:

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

**VS Code** — settings are regular `easylog.*` settings:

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

- Changes apply at runtime without restarting the editor. Settings nested under an `"easylog"` or `"easyLog"` key in configuration notifications are also accepted by the server.
- Runner processes exit after 30 seconds without a run (`EASYLOG_RUNNER_IDLE_MS` overrides this for testing), so opening many tabs does not keep one runner process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

**Environment variables and advanced overrides:**

| Variable | Used by | Purpose |
| --- | --- | --- |
| `EASYLOG_PYTHON` | Server / Python transport | Path to the Python 3 interpreter to use instead of auto-discovery. |
| `EASYLOG_DEBUG_LOG` | Server | Path to a file for a detailed trace of LSP messages, runs, and published diagnostics. |
| `EASYLOG_RUNNER_IDLE_MS` | Runner lifecycle | Idle timeout before an unused runner process exits (default 30000 ms). |
| `EASYLOG_PAUSE_DIR` | Pause store / CLI | Override the per-file override directory (default `~/.easylog/paused`). |
| `EASYLOG_DISABLED_FILE` | Pause store / CLI | Override the global stop marker (default `~/.easylog/disabled`). |
| `EASYLOG_PAUSE_POLL_MS` | Pause store | How often the server polls the pause/stop markers. |

**Zed binary override.** The Zed extension honors Zed's standard `lsp.easylog.binary` overrides:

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
- `env` adds environment variables, for example `EASYLOG_DEBUG_LOG=/path/to/file` or `EASYLOG_PYTHON=/path/to/python3`.

### 12. Tips and recipes

- **Explore a loop or algorithm:** log inside the loop and remove the log when you understand it.
  ```ts
  for (const n of [3, 1, 4]) console.log("step", n, "seen", seen);
  ```
- **Peek at JSON from `fetch` without building UI:**
  ```ts
  const data = await (await fetch("https://example.com/api")).json();
  console.log("response:", data); // dialog highlights the full JSON
  ```
- **See full objects instead of `[Object]` previews:** the inline preview is intentionally compact; hover the line for the full, multi-line object in the dialog.
- **Trace recursion:**
  ```ts
  function fib(n: number): number {
    console.log("fib", n);
    return n < 2 ? n : fib(n - 1) + fib(n - 2);
  }
  fib(5);
  ```
- **Compare values while learning Python:**
  ```py
  print("types:", type(1).__name__, type("a").__name__, type([]).__name__)
  ```
- **Reduce output noise:** keep `showValues` off and log only what you need, or stop the current file with **Stop on Current File** while editing unrelated lines.
- **Slow project with many async tasks:** raise `timeoutMs` so timers and fetches have time to finish.
- **Infinite loop during experiments:** the `syncTimeoutMs` watchdog kills the stuck runner and it restarts on the next edit; lower `syncTimeoutMs` if you want faster recovery.
- **Import-heavy scratchpad:** open the file inside the project so relative imports, tsconfig aliases, and `node_modules` resolve from the right place.

## Architecture and project structure

### How it works

```
Zed ──LSP──▶ Rust WASM extension (src/lib.rs)
                  │ spawns Node with embedded server bundle
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/main.ts → server.ts)
                                                   │ language adapter + runner transport
                                                   ├── Node VM runner (server/src/runner.ts)
                                                   └── Python 3 runner (embedded script)
```

Both editors speak the same LSP protocol to the same language server. For every source line the server builds a compact preview and a fenced code block with the full, pretty-printed output. Error lines are always published as error diagnostics so they keep a red range and copy action; value-only lines are published according to the client:

- **Zed:** the extension starts the server in inlay-hint mode. Value-only lines are LSP **inlay hints** with the preview as the label and the full Markdown dialog as the tooltip. Error lines stay error diagnostics with **Copy Diagnostic**.
- **VS Code:** the adapter publishes only real diagnostics (errors, warnings, info) to the Problems panel and error underlines. Value-only hint diagnostics are kept for the inline after-line decorations, hover provider, and copy command, but are **not** added to the diagnostic collection, so VS Code's native marker hover never duplicates our dialog. Error lines use VS Code's native diagnostic hover (plus a Quick Fix **Copy full output** action), so they are not duplicated either.

**Run pipeline (per edit):**

1. The editor sends the document text over LSP (VS Code's adapter and the Zed server both use the same server lifecycle and debouncing).
2. The server waits `debounceMs`, looks up the document's language through the `LanguageRegistry`, and asks the matching `LanguageAdapter` to create (or reuse) a `RunnerClient`.
3. The adapter maps the run request onto its runner protocol and the injected `RunnerTransport` delivers it to a persistent per-document runner process.
4. The runner executes the file:
   - **JavaScript/TypeScript:** Babel transforms TS/JSX (and adds value probes when `showValues` is on) into code whose lines map back to the source. A fresh `vm` context provides a console recorder, a custom module loader for relative TS/JS/JSON modules, tsconfig aliases, packages, and an ESM resolution fallback, plus wrapped timers and `fetch` so pending async work can be tracked.
   - **Python:** an embedded runner script is written to a temp file and executed by the discovered Python 3 interpreter. It captures `print`/stdout/stderr, compiles the file with top-level `await`, instruments assignments and expression statements via the AST when `showValues` is on, tracks `asyncio` tasks, and reports tracebacks, syntax-error code frames, and typed values.
5. The runner streams events (logs, values, errors) back over newline-delimited JSON. Each event carries its call-site line/column and a compact preview plus full formatted text.
6. The server turns events into line diagnostics/inlay hints, hover dialogs, copy details, and error diagnostics, and publishes them to the editor.
7. Blocking code trips the `syncTimeoutMs` watchdog; `RunnerClient` kills and replaces the runner on the next edit. Unused runners exit after 30 seconds of idleness.

**Language adapters.** Language support is dependency-inverted behind one interface (`server/src/languages/types.ts`):

- `LanguageAdapter` declares a runtime family's id, language ids, file extensions, skip rules, how to create a per-document runner wired to a transport, and how to build a run-protocol message.
- `LanguageRegistry` resolves documents by LSP language id first and file extension second; unknown documents are left alone. Duplicate language ids are rejected at construction.
- `EasyLogServer` receives the registry through its constructor; `server/src/main.ts` is the process composition root and injects `createDefaultLanguageRegistry()` (JavaScript/TypeScript + Python). There are no hard-coded JavaScript branches in the server.
- `RunnerClient` depends only on `RunnerTransport` (`NodeForkTransport`, `PythonProcessTransport`). It owns lifecycle, watchdog, cancellations/restarts, and idle exit without knowing which language is running.

### Adding a new language

To add a runtime (for example Ruby, Go, Lua, or a second Python runtime), implement the same seam:

1. **Describe the language in the shared catalog** (`shared/languages.ts`): add a `LanguageDescriptor` with a runtime family `id`, `displayName`, `languageIds` (LSP id → default extension), `extensions`, and `languageNames`. The VS Code adapter derives its supported language ids from this catalog; the server registry and the Zed manifest use the same ids.
2. **Implement a `LanguageAdapter`** in `server/src/languages/<language>.ts` (the transport class in this sketch is illustrative; step 3 implements it):

   ```ts
   import { RunnerClient } from "../runner-client";
   import type { RunnerDocument, RunnerHost } from "../runner-client";
   import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

   export class RubyLanguageAdapter implements LanguageAdapter {
     readonly id = "ruby";
     readonly displayName = "Ruby";
     readonly languageIds = ["ruby"] as const;
     readonly extensions = [".rb"] as const;

     skipReason(doc: LanguageDocumentInfo): string | null {
       return doc.filename.toLowerCase().includes("/vendor/") ? "vendor files are skipped" : null;
     }

     createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
       return new RunnerClient(host, doc, () => new RubyProcessTransport());
     }

     createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
       return {
         id: request.id,
         code: request.code,
         filename: request.filename,
         showValues: request.showValues,
         timeoutMs: request.timeoutMs,
       };
     }
   }
   ```

3. **Add a `RunnerTransport`** for the process boundary (`server/src/runner-transport.ts`): spawn the runtime, forward newline-delimited JSON messages to handlers, and implement `send`, `kill`, `isAlive`, and `pid`. If the language format is scriptable, embed a small runner script like `server/src/python-runner-script.ts`, which speaks the shared run protocol (`run` → `event` streams → `done`).
4. **Register it at the composition root** in `server/src/languages/index.ts`:

   ```ts
   export function createDefaultLanguageRegistry(): LanguageRegistry {
     return new LanguageRegistry([
       new JavaScriptLanguageAdapter(),
       new PythonLanguageAdapter(),
       new RubyLanguageAdapter(),
     ]);
   }
   ```

5. **Declare the language in the editor adapters:** add the language to `[language_servers.easylog]` in `extension.toml` (with a `"Display Name" = "<lsp-language-id>"` entry under `language_ids`) for Zed, and add its LSP language id to `activationEvents` in `package.json` for VS Code (users also need that language's own syntax extension installed).
6. **Add tests** under `server/test/` (registry resolution, run message, runner events, skip rules) and document the new language in this README. Rebuild bundles and the WASM extension.

The server, dialog formatting, hover UI, pause/start-stop system, and both editors stay unchanged.

### Project structure

```
package.json                 VS Code manifest, settings, commands, and packaging scripts
tsconfig.json                TypeScript config (@types from server/node_modules)
.vscodeignore                Files excluded from the VSIX
extension.toml               Zed extension manifest ([lib] + language server registration)
Cargo.toml / src/lib.rs      Rust WASM extension (embeds server bundles, launches Node)
extension.wasm               Built Zed extension (generated, git-ignored)
shared/dialog.ts             Shared hover/diagnostic Markdown formatting and type headers
shared/document.ts           Shared document path resolution
shared/languages.ts          Shared language catalog (ids, extensions, display names)
shared/pause.ts              Shared per-file start/stop overrides and global stop switch
bin/easylog-toggle           Shell CLI for the four start/stop tasks (Zed tasks call it)
examples/                    Small demo files (JS, TS, imports)
vscode/extension.ts          VS Code adapter: server lifecycle, document sync, commands, copy action
vscode/view.ts               VS Code diagnostics, inline previews, hover, copy support
vscode/lsp-client.ts         Minimal LSP stdio client (no runtime dependencies)
vscode/test/                 VS Code integration tests and isolated-profile runner
server/scripts/build.ts      esbuild bundling for server, runner, extension, and tests
server/src/main.ts           Composition root: process entry, default language registry
server/src/instrument.ts     Babel instrumentation (console wrapping, value probes)
server/src/runner.ts         JS/TS VM runner: timers/fetch tracking, module loading, ESM fallback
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

`examples/` contains small files you can open to see EasyLog in action: `demo.ts` (declarations, logs, timers), `demo.js` (plain JS), `imports.ts` + `math.ts` (local TypeScript imports).

## Publishing EasyLog

This section is a complete walkthrough for shipping EasyLog to the **VS Code Marketplace** and the **Zed Extension Registry**. Publishing is free on both stores. The extension is already structured for both: `package.json` has `"publisher": "mohamedtharwat000"` and `"repository"`, the VSIX packaging script works, `extension.toml`/`Cargo.toml` define the Zed extension, and the project is MIT-licensed.

### Before you publish

1. **Publish the source on GitHub as a public repository.** Both stores need a public repository URL that matches the manifests. If you have not pushed the repository yet, create `https://github.com/mohamedtharwat000/easylog` (public, empty — no README or license files) on GitHub, then push:

   ```sh
   cd /path/to/easylog
   git remote add origin https://github.com/mohamedtharwat000/easylog.git   # if no remote exists yet
   git push -u origin main
   ```

   If you choose a different repository name or owner, update `repository.url` in `package.json` and `repository` in `extension.toml` to match.

2. **Keep the version in sync everywhere.** All manifests currently say `0.1.0`. When releasing, update the same version in:

   - `package.json` (`"version"`) — used by VS Code;
   - `extension.toml` (`version = "0.1.0"`) — used by Zed;
   - `Cargo.toml` (`version = "0.1.0"`) and `Cargo.lock` after building;
   - the `extensions.toml` entry in the Zed registry PR.

3. **Run the checks and build everything:**

   ```sh
   npm --prefix server ci
   npm run typecheck
   npm test                 # 78 server unit + LSP integration tests
   npm run test:vscode      # 10 VS Code integration tests (needs local VS Code)
   npm run build
   cargo build --release --target wasm32-wasip2
   cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
   npm run package          # produces easylog-0.1.0.vsix
   ```

4. **Check store metadata.**
   - `README.md` is the VS Code Marketplace listing content and the main documentation for both editors. Zed's registry listing uses the metadata in `extension.toml` (`name`, `description`, `authors`, `repository`), so keep those fields current.
   - `LICENSE` (MIT) is at the repository root (required by Zed's registry and recommended by VS Code). Keep the `LICENSE` filename.
   - Optional for VS Code: a PNG `icon` (at least 128×128, no SVG), `galleryBanner`, `"pricing": "Free"` (the default is Free when omitted), `CHANGELOG.md`, and `SUPPORT.md`. Add a `CHANGELOG.md` as the project grows so Marketplace shows release notes.
   - VS Code README rules: image URLs must be `https`, and SVGs in README/badges are only allowed from trusted badge providers. Keep the keyword count under 30.
   - Zed requires all user-facing text to be in English and all user-facing strings to avoid anything other than the extension's purpose.

5. **Commit, tag, and push the release commit** so it is reachable from a branch (Zed requires the submitted submodule commit to be on a branch, not a detached commit):

   ```sh
   git add -A
   git commit -m "Release 0.1.0"
   git tag v0.1.0
   git push origin main --tags
   ```

### Publish to the VS Code Marketplace

The Marketplace is operated through Azure DevOps. You need a **publisher** whose ID matches `"publisher": "mohamedtharwat000"` in `package.json` and a way to authenticate `vsce`.

#### Step 1 — Create the publisher

1. Sign in at the [Visual Studio Marketplace publisher management page](https://marketplace.visualstudio.com/manage) with your Microsoft account.
2. Click **Create publisher**.
3. Set **ID** to `mohamedtharwat000` (this must match `package.json`; the ID cannot be changed later). Set **Name** to whatever display name you want (for example `Mohamed Tharwat`).
4. Save.

If `mohamedtharwat000` is taken by someone else or you prefer another ID, use your own ID and change `"publisher"` in `package.json` before packaging.

#### Step 2 — Choose how to authenticate

**Option A — Trusted Publishing from GitHub Actions (recommended).** No long-lived token is stored. This is the durable path because Azure DevOps is retiring global Personal Access Tokens on **January 27, 2027**.

1. On the Marketplace publisher page, open your publisher → **Trusted Publishing** → **Create**, and fill in:
   - **Policy name:** `Release workflow`
   - **Repository owner:** `mohamedtharwat000`
   - **Repository:** `easylog`
   - **Workflow:** `publish-vscode.yml` (the filename under `.github/workflows`)
   - **Environment:** leave empty unless your workflow uses a GitHub environment
2. Commit this workflow as `.github/workflows/publish-vscode.yml`:

   ```yaml
   name: Publish VS Code extension

   on:
     workflow_dispatch:
     release:
       types: [published]

   permissions:
     contents: read
     id-token: write

   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with:
             node-version: 22
         - run: npm --prefix server ci
         - run: npm run typecheck
         - run: npm test
         - run: npx --yes @vscode/vsce@latest publish --oidc
   ```

   `vsce publish` runs the `vscode:prepublish` script (`npm run build`) automatically before packaging. Trusted Publishing requires `@vscode/vsce` 4.0.0 or later and Node.js 22 or later (hence `@latest` and `node-version: 22`). If your repository is private, run the workflow within 48 hours of creating the policy so the first token exchange activates it.
3. Run the workflow from the Actions tab (or let it run on a GitHub Release). Adjust the policy fields if you rename the workflow file or repository.

**Option B — Local publish with a Personal Access Token (quick start; PATs retire January 27, 2027).**

1. Sign in to [Azure DevOps](https://dev.azure.com) with the same Microsoft account you used for the Marketplace publisher (create a free organization if you do not have one).
2. Open **User settings → Personal access tokens → New Token**:
   - **Organization:** **All accessible organizations** (not a single organization — this is the most common cause of `401`/`403`);
   - **Scopes:** Custom defined → **Marketplace → Manage**;
   - copy the token.
3. Log in once (paste the token when prompted):

   ```sh
   npx --yes @vscode/vsce login mohamedtharwat000
   ```

   Verify with `npx --yes @vscode/vsce ls-publishers` if needed.
4. Install server dependencies and publish:

   ```sh
   npm --prefix server ci
   npx --yes @vscode/vsce publish
   ```

   - `vsce publish` packages the extension, runs `vscode:prepublish` (which runs `npm run build`), and uploads it. This creates the listing on first publish and updates it afterwards.
   - To bump the version at the same time, use `npx --yes @vscode/vsce publish patch` (or `minor`, `major`, or an explicit version such as `0.2.0`). This edits `package.json`; remember to sync `extension.toml` and `Cargo.toml` too. In a git repository, version bumps also create a version commit and tag.
   - If you do not want a login prompt, pass the token with `--pat <token>` (or set `VSCE_PAT` in CI environments); avoid committing tokens.

**Option C — Manual upload (no token, no CLI auth).**

```sh
npm --prefix server ci
npm run package   # creates easylog-0.1.0.vsix
```

Then go to the Marketplace manage page, open your publisher, click **New extension** (or **Add extension** for an existing listing), and upload `easylog-0.1.0.vsix`.

#### Step 3 — Verify

- Listing URL: `https://marketplace.visualstudio.com/items?itemName=mohamedtharwat000.easylog`
- Install it like a user:

  ```sh
  code --install-extension mohamedtharwat000.easylog
  ```

- Open a `.ts` and a `.py` file and verify inline output, hover, errors, and the **Copy full output** action.

#### Common VS Code publishing errors

| Error | Fix |
| --- | --- |
| `401 Unauthorized` / `403 Forbidden` | Recreate the PAT with **All accessible organizations** and **Marketplace → Manage** scope; confirm the publisher ID matches `package.json`. |
| `The extension 'easylog' already exists` | Names and display names are unique across the Marketplace. If the listing is yours, use `vsce publish`/upload under that publisher; otherwise choose another `name`. |
| SVG image error | Replace SVG icons/screenshots; README badges/images must be HTTPS, and non-trusted SVGs are rejected. |
| The published page shows stale README | Republish with a new version; Marketplace caches listings briefly. |

### Publish to the Zed Extension Registry

Zed extensions are distributed through the [`zed-industries/extensions`](https://github.com/zed-industries/extensions) repository. You do **not** upload a `.wasm` to a store. Instead, you open a pull request that adds your public GitHub repository as a git submodule. After the PR is merged, Zed CI builds the extension and publishes it to the registry, where it appears in **`zed: extensions`**.

#### Step 0 — Check Zed's publishing prerequisites (important)

Read the official prerequisites before preparing the PR: [Publishing Prerequisites](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/prerequisites.md), [Publishing Guide](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/publishing-guide.md), and [License Requirements](https://github.com/zed-industries/zed/blob/main/docs/src/extensions/publishing/license-requirements.md).

- **License:** MIT is on Zed's accepted license list. The `LICENSE` file must be at the extension root (it is) and the repository must be public. Missing/mismatched licenses fail CI.
- **ID and version:** the extension ID must be unique, kebab-case, must not contain `zed` or `extension`, and must indicate what the extension provides. `easylog` passes the naming rules; verify it is still free in `extensions.toml` before submitting. The version must match `extension.toml` at the submitted commit.
- **PR rules:** every PR must add or update **exactly one** extension; you may have at most **3 open PRs** at a time; respond to maintainer feedback within **3 weeks** or the PR is closed. Forking under your personal GitHub account (not an organization) is recommended.
- **Test at the submitted commit:** install the extension in Zed from the exact commit you are submitting and verify it works.
- **Language-server policy gap to resolve first:** Zed's prerequisites for language-server extensions say to identify the extension with a suffix such as `-lsp` or `-language-server` and **"Do not bundle a language server with the extension. Download it or check for it in the user's environment."** EasyLog currently embeds `easylog-server.cjs` and `easylog-runner.cjs` inside the WASM via `include_bytes!` so it works without downloading anything at runtime. Before opening the registry PR, you should either:
  1. **Refactor the Zed adapter** to fetch the server/runner bundles from GitHub Releases (or another HTTPS host) into the extension work directory on first launch, and rename the registry ID (for example `easylog-lsp`) if maintainers require the suffix; or
  2. **Ask maintainers first** in a discussion/issue or draft PR whether the embedded-bundle approach can be accepted as a documented exception. Maintenance decisions are at their discretion.

  Local dev installation (`zed: install dev extension`) is unaffected either way. Address this before investing in a registry PR, because it can otherwise be closed during review.

#### Step 1 — Prepare the extension repository

1. Bump the version in `extension.toml` and `Cargo.toml` (both currently `0.1.0`).
2. Rebuild and test locally:

   ```sh
   npm --prefix server ci
   npm run build
   cargo build --release --target wasm32-wasip2
   cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
   ```

   Install it in Zed as a dev extension and confirm logs, hover, errors, start/stop, and Python all work.
3. Commit and push the release commit to your public repository on a branch (for example `main`), and tag it:

   ```sh
   git add -A
   git commit -m "Release 0.1.0"
   git tag v0.1.0
   git push origin main --tags
   ```

   The commit must be present on a branch (not only a detached commit). The submodule URL must be HTTPS.

#### Step 2 — Fork and clone the extensions registry

Fork [`zed-industries/extensions`](https://github.com/zed-industries/extensions) to your personal GitHub account (for example `https://github.com/mohamedtharwat000/extensions`), then:

```sh
git clone https://github.com/mohamedtharwat000/extensions.git
cd extensions
git submodule init
git submodule update
git checkout -b add-easylog
```

#### Step 3 — Add EasyLog as a submodule

```sh
git submodule add https://github.com/mohamedtharwat000/easylog extensions/easylog
git add extensions/easylog
```

The submodule must use an HTTPS URL (not `git@github.com:...`), and the repository must be public.

#### Step 4 — Register it in `extensions.toml`

Add this entry to the top-level `extensions.toml` in the `extensions` repository:

```toml
[easylog]
submodule = "extensions/easylog"
version = "0.1.0"
```

- `version` must equal `version` in `extension.toml` at the commit checked out in the submodule.
- If the extension lived in a subdirectory of the repository, add a `path = "..."` field pointing at the extension folder. EasyLog is at the repository root, so no `path` is needed.

#### Step 5 — Sort and run the registry checks

```sh
pnpm sort-extensions
```

This sorts `extensions.toml` and `.gitmodules`. If you do not have `pnpm`, install it first (`corepack enable` or `npm install -g pnpm`). Running the repository's test/lint scripts (see its README/CI) before pushing is recommended.

#### Step 6 — Commit, push, and open the PR

```sh
git add .gitmodules extensions.toml extensions/easylog
git commit -m "Add EasyLog extension"
git push -u origin add-easylog
```

Open a pull request from `mohamedtharwat000:add-easylog` to `zed-industries/extensions:main`. In the PR description, briefly explain what EasyLog does, confirm the MIT license, and mention the tested commit. If you have not resolved the bundling policy in Step 0, state your plan there before maintainers ask.

- Review timing: first feedback can take a few weeks and sometimes up to a month or two; respond to feedback within 3 weeks to keep the PR open.
- After the PR is merged, CI packages the extension and publishes it to the Zed extension registry. Users then find it in **`zed: extensions`** and install it with one click. The registry listing URL follows `https://zed.dev/extensions/easylog`.

#### Step 7 — Publish an update later

1. In the EasyLog repository, bump `version` in `extension.toml` and `Cargo.toml` (and `package.json` if also releasing on VS Code), rebuild, commit, push to `main`, and tag the release (`v0.2.0`).
2. In your fork of `zed-industries/extensions`:

   ```sh
   git checkout main
   git pull
   git checkout -b update-easylog-0.2.0
   cd extensions/easylog
   git fetch --tags
   git checkout v0.2.0
   cd ../..
   ```

3. Update the version in the top-level `extensions.toml`:

   ```toml
   [easylog]
   submodule = "extensions/easylog"
   version = "0.2.0"
   ```

4. Sort, commit, push, and open a new PR (again: one extension per PR):

   ```sh
   pnpm sort-extensions
   git add extensions/easylog extensions.toml
   git commit -m "Update EasyLog to 0.2.0"
   git push -u origin update-easylog-0.2.0
   ```

### Release checklist

Use this order when releasing to both stores:

1. Bump the version in `package.json`, `extension.toml`, `Cargo.toml`, and (if you keep one) `CHANGELOG.md`. Update `Cargo.lock` via `cargo build`.
2. Run `npm run typecheck`, `npm test`, `npm run test:vscode`, and test manually in both editors.
3. `npm run build`; rebuild the WASM (`cargo build --release --target wasm32-wasip2` and copy to `extension.wasm`); `npm run package` to produce the VSIX.
4. Commit, push `main`, and tag the release (`vX.Y.Z`).
5. VS Code: `npx --yes @vscode/vsce publish` (or run the Trusted Publishing workflow, or upload the VSIX manually). Verify the listing and install from the Marketplace.
6. Zed: update the submodule commit and `extensions.toml` version in your `extensions` fork, run `pnpm sort-extensions`, and open/update the PR.
7. Verify the live listings in both editors and close the milestone.

## Security and privacy

**This extension executes your code automatically as you open and edit files**, including top-level code and imported modules, similar to Quokka in VS Code. It also allows code to use `fetch`/network access and normal Node/Python APIs available in the runner.

- Only open and edit code you trust. Do not use this on untrusted repositories. In VS Code, only trust workspaces whose files you are willing to execute.
- The per-document runner context and timeouts are reliability features, **not a security sandbox**.
- Inline display is console-only by default: automatic value probes are off unless you set `showValues: true`, so only values you explicitly log (or probe) are rendered. Console output and error messages can still contain sensitive data — avoid logging secrets.
- EasyLog does not upload your code or logs anywhere; output stays in your editor and the local runner processes. Your own code can still make network requests.
- Prefer disabling the extension or server if you do not want automatic evaluation.

## Limitations

- EasyLog is a focused live-console scratchpad, not a full Quokka/Wallaby replacement: no coverage gutter, no inline timing/profiling reports, no debugger integration, no npm auto-install.
- **Inline vs. full output:** the inline preview is collapsed and capped at 240 characters (inspect depth 5, strings/arrays capped). Hover for the full dialog. The dialog pretty-prints complete values (JSON as `json`, other JS values as `js`, Python values as `python`), indented across multiple lines with no item/string cutoff, up to 50,000 characters per event and 60,000 per line; anything beyond is truncated with a notice.
- **Copying:** in Zed, inlay hint tooltips have no copy button because Zed's shared hover popup hides code-block copy controls; use the error popup's **Copy Diagnostic** or select the dialog text. In VS Code, hover the source line and use **Copy full output**; error diagnostics also appear in the Problems panel and offer **EasyLog: Copy full output** in the Quick Fix menu.
- **VS Code hover location:** VS Code does not dispatch hover events to virtual text drawn after a line, so hover the source line itself (not the inline preview) to open the full dialog.
- **Zed display settings:** value output appears through LSP inlay hints. Keep both `"inlay_hints": { "enabled": true }` and `"diagnostics": { "inline": { "enabled": true } }` enabled; with inlay hints off only errors are shown inline.
- **Event caps:** to keep the editor responsive, a run records at most 40 events per line and 5000 events overall; output beyond that is suppressed with a notice.
- **Async window:** async output is collected only until the run settles, capped by `timeoutMs` (default 5 s). Timers or requests still pending after that are cancelled.
- **JSX/TSX:** uses Babel's automatic JSX runtime (`react/jsx-runtime`), so `react` must be installed in the project for TSX/JSX files to run. Plain TS/JS without JSX is unaffected.
- **Line mapping:** syntax/runtime line mapping is approximate for unusual constructs (multiple statements per line, non-ASCII text, generated helpers). Output shown is from the most recent completed run, and stale output is cleared as you type.
- **Other language servers:** each editor's own TypeScript language server (`vtsls` in Zed, built-in TypeScript in VS Code) keeps running alongside EasyLog; both may contribute diagnostics.
- **Python:** runs in a persistent child process per file; `input()` is rejected because stdin is reserved for the runner protocol. Stub files (`.pyi`) and files under `__pycache__`, `site-packages`, or `dist-packages` are skipped. Python tracebacks include local project frames only; installed-package frames are omitted from the dialog. Python value probes cover assignments and expression statements except bare constants and direct `print()` calls.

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

- `npm run test:vscode` uses `/Applications/Visual Studio Code.app` on macOS, `code` from `PATH` on Linux, or `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe` on Windows. Set `VSCODE_BIN` to use another VS Code-compatible executable. The test profile and pause markers live in a temporary directory, so your real editors and `~/.easylog` are untouched.
- Server tests spawn `server/dist/easylog-server.cjs`; rebuild bundles before running them (the test scripts do this for you).

Rebuild the Zed extension WASM after changing anything under `server/` or `shared/`:

```sh
npm run build
rustup target add wasm32-wasip2   # first time only
cargo build --target wasm32-wasip2 --release
cp target/wasm32-wasip2/release/easylog.wasm extension.wasm
```

Project structure and architecture are described in [Architecture and project structure](#architecture-and-project-structure). Publishing steps are in [Publishing EasyLog](#publishing-easylog).

## FAQ

**Does EasyLog replace a debugger?**
No. It complements one: EasyLog is for fast, low-ceremony exploration of live values without breakpoints or launch configs. When you need stepping, call stacks, or conditional breakpoints, use your editor's debugger.

**Do I need to install Node.js?**
For VS Code, no — the extension uses VS Code's built-in runtime. For Zed, Zed's managed Node runtime is preferred, with `node` from `PATH` as fallback; install Node.js 20+ if Zed cannot find it.

**Why do I see nothing for `const x = 5;`?**
EasyLog is console-only by default. Add `console.log(x)` or set `showValues: true`.

**Why does `console.error("x")` not show a red error?**
It is console output with an `[error] ` prefix. Only thrown errors (`throw` in JavaScript, `raise` in Python) and syntax errors become red error diagnostics.

**Why are my values not in the VS Code Problems panel?**
Value previews are deliberately not published as VS Code diagnostics, because VS Code would render each value twice (its native marker hover plus the EasyLog dialog). Use the inline preview and hover dialog; errors still appear in the Problems panel.

**Can I use EasyLog on untrusted code?**
No. It executes the open file and its imports automatically. Only use it on code you trust and only in trusted VS Code workspaces.

**Can I add another language?**
Yes. See [Adding a new language](#adding-a-new-language): implement a `LanguageAdapter` and `RunnerTransport`, register it at the composition root, and declare the language in the editor manifests.

**Is it really free?**
Yes. EasyLog is MIT-licensed. Every feature is included in the open-source extension, with no paid tier or feature gates.

## License

MIT — see [LICENSE](LICENSE).
