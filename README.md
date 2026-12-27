<div align="center">

# EasyLog

**A free, open-source live scratchpad for [Zed](https://zed.dev) and [VS Code](https://code.visualstudio.com).**
Write code, see runtime values appear inline as you type, and hover any value for a rich, scrollable inspector.

![status](https://img.shields.io/badge/status-experimental-orange)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![editors](https://img.shields.io/badge/editors-Zed%20%7C%20VS%20Code-007ACC)
![languages](https://img.shields.io/badge/languages-JS%20%C2%B7%20TS%20%C2%B7%20Python%20%C2%B7%20Lua%20%C2%B7%20Bash%20%C2%B7%20PHP%20%C2%B7%20C%2FC%2B%2B%20%C2%B7%20Java%20%C2%B7%20Kotlin%20%C2%B7%20Go%20%C2%B7%20Swift%20%C2%B7%20Rust-3c873a)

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
- **A fast feedback loop for learning** — edit one thing and immediately see what the runtime does, in JavaScript, TypeScript, Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, or Rust.
- **Free, with no paid tier** — MIT-licensed, every feature is in the open-source extension, with no accounts, trials, or locked features.
- **Built to grow across languages** — the server talks to dependency-inverted language adapters, so new runtimes plug in without rewriting the editors or UI.

## Features

- **Live re-run as you type** — files rerun after a short debounce (default 300 ms) in a per-file runner process; output appears on the call-site lines.
- **Console-only by default** — shows only what you log with `console.*`, Python `print()`, Lua `print()`/`io.write`, or stdout/stderr (Bash, PHP, C/C++, Java, Kotlin, Go, Swift, Rust). Errors are always shown.
- **Opt-in value probes** — set `showValues: true` to also show runtime values for declarations, assignments, and expression statements in JavaScript/TypeScript, Python, Lua, and C/C++ (Bash, PHP, Java, Kotlin, Go, Swift, and Rust are console-only).
- **Rich hover dialog** — full value pretty-printed with syntax highlighting and, where available, a type header (bare JS type names like `Number`, `Array`, `Object`; Python types like `int`, `dict`; Lua types like `table`, `number`). No item or depth cutoff for JS and Python.
- **Errors where they happen** — runtime errors are underlined on the throwing line with the full JS stack, Python traceback, or Lua traceback; Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust compile errors point at your original source line and failed runs show stderr and exit status.
- **Real project imports** — relative TS/JS/JSON modules, dynamic imports, `tsconfig.json`/`jsconfig.json` aliases, `node_modules` packages (including extensionless ESM subpaths), and local Python modules.
- **Async-aware** — timers, promises, `fetch`, and top-level `await` are tracked while a run is active, with a watchdog for blocking code.
- **Deterministic, package-only runtimes** — Python (Pyodide), Lua (wasmoon), Bash (bashkit), PHP (php-wasm), C/C++ (Clang WASM), Java (java-wasm), Kotlin (kotlin-wasm), Go (Yaegi), Swift (swift-wasm), and Rust (Miri) run from pinned npm/WebAssembly packages, so behavior is the same on every machine without relying on system interpreters or compilers.
- **Explicit start / stop** — four idempotent actions, stored outside the editors and shared between Zed and VS Code.

## Supported languages

| Language | Extensions | Runtime | Language IDs |
| --- | --- | --- | --- |
| JavaScript / JSX | `.js`, `.jsx`, `.mjs`, `.cjs` | Node.js VM runner (built in) | `javascript`, `javascriptreact` |
| TypeScript / TSX | `.ts`, `.tsx`, `.mts`, `.cts` | Node.js VM runner (built in) | `typescript`, `typescriptreact` |
| Python | `.py`, `.pyw` | Pyodide (`pyodide@314.0.8`) | `python` |
| Lua | `.lua` | wasmoon (`wasmoon@1.16.0`, Lua 5.4) | `lua` |
| Bash | `.sh`, `.bash` | Bash WASM (`@everruns/bashkit-wasm@0.25.0`) | `shellscript` |
| PHP | `.php` | PHP WASM (`php-wasm@0.2.0`, PHP 8.4) | `php` |
| C | `.c`, `.h` | Clang WASM (`@live-codes/clang-wasm@0.3.0`) | `c` |
| C++ | `.cpp`, `.cc`, `.cxx`, `.c++`, `.hpp`, `.hh`, `.hxx`, `.h++`, `.ipp`, `.tpp` | Clang WASM (`@live-codes/clang-wasm@0.3.0`) | `cpp` |
| Java | `.java` | Java WASM (`@live-codes/java-wasm@0.1.0`, javac + TeaVM) | `java` |
| Kotlin | `.kt` | Kotlin WASM (`@live-codes/kotlin-wasm@0.4.1`) | `kotlin` |
| Go | `.go` | Yaegi (`@browserrun/go@0.1.0`, Go interpreter) | `go` |
| Swift | `.swift` | Swift WASM (`@live-codes/swift-wasm@0.1.0`) | `swift` |
| Rust | `.rs` | Miri (`@live-codes/wasm-rustc@0.2.0`) | `rust` |

Bash, PHP, Java, Kotlin, Go, Swift, and Rust are **console-only** runtimes: `showValues` value probes are not available. Each print statement's output is attributed to that statement's own source line: before running, EasyLog inserts lightweight line markers around print statements (a DEBUG trap for Bash, ticks for PHP, helper wrappers for Java/Go/Kotlin, wrapper closures for Swift, wrapper blocks for Rust), then strips the marker records while parsing stdout. Output from loops repeats under the print line inside the loop. Compile errors still map to their original source line, panics/traps and runtime failures become errors, and diagnostics that carry a source line (Bash `line N` errors and parse errors, PHP warnings/fatals, Kotlin compile errors) are placed on that line. Runtime failures that carry no source location (Java, Kotlin, Go, and Swift traps, PHP stderr) are still reported at line 0.

- Skipped: `*.d.ts`/`*.d.mts`/`*.d.cts`, `node_modules`, `.pyi` stubs, `__pycache__`, `site-packages`, `dist-packages`.
- TypeScript types, interfaces, enums, classes, generics, and JSX are transformed on the fly by Babel — no build step or project config. JSX uses Babel's automatic runtime, so `react` must be installed.
- Zed registers `JavaScript`, `TypeScript`, `TSX`, `Python`, `Lua`, `Shell Script`, `PHP`, `C`, `C++`, `Java`, `Kotlin`, `Go`, `Swift`, and `Rust` (JSX files are handled as JavaScript). VS Code activates on the language IDs above; users also need the matching language extension installed for non-JS languages. VS Code does not bundle Kotlin syntax, so `.kt` files show as plain text until a Kotlin extension (e.g. `mathiasfrohlich.kotlin`) is installed.

### Runtimes

EasyLog does not depend on a system Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, or Rust toolchain. JavaScript and TypeScript use the built-in Node.js VM runner; every other language runs from pinned npm/WebAssembly packages:

- **Python — Pyodide (`pyodide@314.0.8`):** CPython compiled to WebAssembly, with its standard library. The document folder and workspace are mounted read-write into Pyodide's virtual filesystem, so local module imports and relative file reads work. Top-level `await` and `asyncio` tasks run on Pyodide's event loop with `timeoutMs`; blocking code is stopped by `syncTimeoutMs`. Threads, subprocesses, `input()`, and third-party C-extension wheels are not available.
- **Lua — wasmoon (`wasmoon@1.16.0`):** a real Lua 5.4 VM in WebAssembly. Each edit runs in a fresh Lua state.
- **Bash — Bash WASM (`@everruns/bashkit-wasm@0.25.0`):** a sandboxed Bash interpreter compiled to WebAssembly. Each edit runs in a fresh in-memory virtual filesystem under `/home/user` with bashkit's built-in utilities (`grep`, `sed`, `awk`, `jq`, `find`, ...); arrays, functions, loops, pipelines, heredocs, and `[[ ]]` work. There is no host filesystem, network, subprocess, or stdin access, and commands outside the built-in set are reported as `command not found`.
- **PHP — PHP WASM (`php-wasm@0.2.0`, PHP 8.4):** PHP 8.4 compiled to WebAssembly. Snippets run with or without an opening `<?php` tag, and each edit resets request state. Inline warnings, notices, parse errors, and fatal errors map to their reported line; `echo`/`print` goes to stdout and `php://stderr`/`error_log` to stderr. `exit()`/`die()` status codes are not surfaced (the package reports status 0), STDIN is not available, and the bundled build provides the standard extensions included with the package.
- **C/C++ — Clang WASM (`@live-codes/clang-wasm@0.3.0`):** Clang 22 compiled to WebAssembly with its bundled sysroot. Each edit compiles the instrumented source and runs the program. Extra include/link flags, third-party libraries, and project build systems are not supported.
- **Java — Java WASM (`@live-codes/java-wasm@0.1.0`):** real `javac` plus the TeaVM AOT compiler compiled to WebAssembly, running on the WasmGC subset. Source is always compiled as `Main.java`, so a `public class` must be named `Main`; the class library is TeaVM's Java 21 subset (not a full JDK) and only console programs are supported. `System.exit` and reflection-heavy code are not available.
- **Kotlin — Kotlin WASM (`@live-codes/kotlin-wasm@0.4.1`):** the K2 compiler compiled to WebAssembly with a WasmGC runtime. Each file is compiled as `Main.kt`, so it needs a top-level `fun main()`; compile errors map to source line and column, and runtime exceptions keep earlier stdout. It is single-file and standard-library only: there is no Gradle, `java.*` packages are unavailable, and JVM conveniences (`System`, `Math`, formatting, `Arrays`, `Collections`, simplified threads) are provided by compatibility shims. The compiler needs a host running Node.js 24+ (or Node.js 22–23 with `--experimental-wasm-exnref`), so it may report an error on older editors.
- **Go — Yaegi (`@browserrun/go@0.1.0` + `@bjorn3/browser_wasi_shim@0.4.2`):** the Yaegi Go interpreter compiled to WebAssembly with a WASI runner written in-house. It is an interpreter, not the Go toolchain: no cgo or `unsafe`, restricted standard library/reflection coverage, and no modules or build tags. Each file needs `package main` and `func main()`.
- **Swift — Swift WASM (`@live-codes/swift-wasm@0.1.0`):** a Swift 6.3.3 compiler and `wasm-ld` compiled to WebAssembly with a core sysroot. Compile diagnostics map to source lines; `fatalError`, failed preconditions, force-unwrapped nil, and out-of-bounds traps are reported as runtime errors. Foundation/AppKit are not included and output is console-only.
- **Rust — Miri (`@live-codes/wasm-rustc@0.2.0` + `@bjorn3/browser_wasi_shim@0.4.2`):** Miri compiled to WebAssembly, run by an in-house WASI runner. It supports pure Rust plus `std` and snippets without `fn main` (wrapped automatically); there is no Cargo, dependency resolution, build scripts, proc macros, or FFI. Panics are reported with their message and source location, without Miri's internal unwind noise.

- **Downloaded on first use, never bundled:** each npm tarball is pinned to a version and SHA-512 integrity hash, unpacked into `~/.easylog/runtimes/<id>/<version>/`, and reused by both editors. `EASYLOG_RUNTIME_DIR` overrides the cache location. Download progress and errors are logged in the **EasyLog** output channel; downloads and compilation do not count against `timeoutMs` or `syncTimeoutMs`.
- **Process isolation:** package runtimes execute in a forked worker process (`server/dist/easylog-worker.cjs`), so a blocking WebAssembly loop can always be killed. While the worker is loading or compiling, the server answers heartbeats on its behalf; once user code is running, the normal `syncTimeoutMs` watchdog applies. A stuck run is stopped with a timeout error and the next edit starts a fresh worker. Kotlin compiles and runs in one package call, so its run phase is covered by the package's own `timeoutMs`-based program timeout instead of the synchronous watchdog.
- **No runtime overrides:** legacy `EASYLOG_PYTHON`, `EASYLOG_LUA`, `EASYLOG_CC`, and `EASYLOG_CXX` variables are ignored.
- **Not supported yet:** C#, Dart, and Ruby. C# (Blazor/WebAssembly) and Dart packages currently require a browser DOM or Web Workers, so they are deferred rather than wired into the Node worker; Ruby has a WASI build but has not been evaluated or wired. See **[docs/RUNTIME-AUDIT.md](docs/RUNTIME-AUDIT.md)** for the audit, package comparisons, and reasons.

## Quick start

### Requirements

- **Editor:** Zed 1.33.0+ (extension API `0.7.0`) **or** VS Code 1.90.0+.
- **Node.js 20+** for Zed (Zed's managed runtime is preferred; otherwise `node` on `PATH`). VS Code uses its own built-in runtime.
- **No Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, or Rust toolchain required:** the pinned package runtime for a language is downloaded once on first use into `~/.easylog/runtimes/` (network access is required for that first run; afterwards it works offline).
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

If nothing appears, check the **EasyLog** output channel in VS Code, Zed's `diagnostics.inline.enabled` and `inlay_hints.enabled`, workspace trust, and that `node` (for Zed) is available. The output channel also shows package runtime downloads and errors.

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
- Lua captures `print()` and `io.write()`.
- Bash captures command stdout/stderr (`echo`, `printf`, command output) and attributes output to the line of the command that printed it; `bash: line N:` messages and parse errors become errors on that line. PHP captures `echo`/`print` and `php://stderr`/`error_log`; output is attributed to the statement that printed it, and PHP's inline warnings, parse errors, and fatal errors become errors on the line PHP reports.
- Java, Kotlin, Go, Swift, and Rust capture program stdout/stderr and attribute each print statement's output to its own source line (source-line markers; see the note above). Their runtime failures and compile diagnostics carry their own lines as described under [Errors where they happen](#4-errors-where-they-happen).
- C/C++ capture program stdout and stderr. Plain output is attributed to the last executed statement (EasyLog instruments each statement with a line marker); the same mapping applies to Clang WASM compile and runtime diagnostics.
- A single string argument that looks like a JSON object or array is parsed and pretty-printed automatically. Multiple arguments are formatted like Node's `console.log`, Python's `print()`, or Lua's `print()`.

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
- **Lua:** `local` declarations, assignments (including table fields), and expression statements. Tables are pretty-printed and cycles are shown as `<cycle>`.
- **C/C++:** initialized declarations, assignments (including `+=`, `-=`, …), and `++`/`--`. Arrays print as lists (`[1, 2, 3]`; `char[]` as text), pointers print their address, and in C++ streamable values (numbers, strings, `std::vector` elements, …) print normally. Structs/classes without a stream operator, macros, and lambda parameters show `<value>` or are skipped.
- **Console-only languages:** Bash, PHP, Java, Kotlin, Go, Swift, and Rust ignore `showValues`; use `echo`, `println`, `printf`, or `console`-style output instead.
- Probes run in the same run as your code, so they reflect real runtime values, and the setting applies live without a restart.
- Leave it `false` when you want only deliberate logs.

### 3. The full log dialog

Hovering shows the complete output, not the compact preview:

- **Zed:** hover the displayed inline hint after the line.
- **VS Code:** hover the source line (not the preview text).

The dialog contains:

1. **A type header.** For JS/TS it is the bare type from `Object.prototype.toString.call(value)` — e.g. `Number`, `String`, `Array`, `Object`, `Map`, or a custom `Symbol.toStringTag`; multiple arguments are joined with ` · ` (e.g. `String · Array`). For Python it is the Python type name (`int`, `str`, `list`, `dict`, …), and for Lua the Lua type name (`number`, `string`, `table`, …). C/C++ values show no type header.
2. **The full detail**, pretty-printed with syntax highlighting (`json`, `js`, `python`, `lua`, `c`, `cpp`, or `text`) and no depth limit or item/string cutoff.
3. **Copy.** In VS Code the title has a **Copy full output** link. In Zed, error popups have **Copy Diagnostic**; inlay tooltips are selectable text.

![EasyLog hover dialog in VS Code showing an array of objects pretty-printed with syntax highlighting](docs/screenshots/dialog.png)

*The hover dialog is scrollable and shows the full value, not the compact preview.*

**Inline preview rules:** multiple events on one line are joined with `  │  `, identical previews are deduplicated, and the preview is collapsed to one line and capped at 240 characters. At most 5 items are previewed inline (the rest show as `… (+N more)`), while the dialog still lists everything. Hard caps: 40 events per line and 5000 events per run.

### 4. Errors where they happen

Errors are always reported, even in console-only mode.

- **Runtime errors** get a red range on the line that threw or raised, with the cleaned JS stack, Python traceback, or Lua traceback in the hover. For C/C++, non-empty stderr and non-zero exit codes are underlined at the last executed statement; a crash signal or compile failure is reported too. Bash runtime errors (`bash: line N: …`) and parse errors, PHP warnings/fatals, Kotlin compile errors, Go panics, and Rust panics are placed on their source line. Non-zero exits without a line, PHP stderr, and Java, Kotlin, Swift, and Go runtime failures without a source location are reported at line 0; runtime failures keep earlier stdout visible on the print lines that produced it.
- **Syntax and compile errors** show a code frame pointing at the offending token or line. C/C++ compiler diagnostics are mapped back to your original source lines (EasyLog removes its injected instrumentation from the quoted code snippets). Bash, PHP, Java (`javac`), Kotlin, Go (Yaegi), Swift, and Rust (rustc) diagnostics are mapped to the original source line too.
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

**Dead branches produce nothing.** EasyLog reports what actually runs — it does not evaluate untaken branches. A log or `showValues` probe inside `if (false) { … }`, an untaken `else`, or a condition that is false at runtime never fires, so no phantom output appears. For JS/TS, `showValues` also skips `for`-loop head declarations (`for (let i = 0; …)`) and single-statement bodies without braces; logs in single-statement loop bodies like `for (…) console.log(…)` still work. Python, Lua, and C/C++ probes inside loop and function bodies run on each execution.

**Imports and aliases.** Relative `import`/`require` and dynamic `import()` resolve `.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts/.json`; `tsconfig.json`/`jsconfig.json` `paths`, `baseUrl`, and `extends` work; `node_modules` packages load from the file's location, including ESM packages with extensionless subpath imports. Node built-ins work. Output logged while evaluating an imported module is not attributed to your document's lines; logs from functions it exports are attributed to the calling line in your file. Python resolves local modules from the document folder and project working directory.

**Async work.** `setTimeout`, `setInterval`, promises, `fetch`, and top-level `await` are collected while a run is active, up to `timeoutMs` (default 5000 ms). Python `asyncio` tasks and top-level `await` follow the same window. Blocking code (e.g. `while (true) {}`) is stopped by the `syncTimeoutMs` watchdog (default 3000 ms) and restarted on the next edit; this applies to every language, including Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust running in the package runtime worker. Bash scripts also stop at `timeoutMs` (including `sleep`), and Kotlin programs stop at the package's `timeoutMs` program limit. Interactive stdin is not supported: Python `input()` raises an error, and Bash, PHP, and the other package runtimes run without host stdin.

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
- **Zed:** the actions are **Zed tasks** (Zed 1.33 cannot register palette commands), added to `~/.config/zed/tasks.json`; they run `node /path/to/easylog/bin/easylog-toggle` and work on macOS, Windows, and Linux.
- **Terminal:** `node /path/to/easylog/bin/easylog-toggle start-file /path/to/file.ts` (also `stop-file`, `start-global`, `stop-global`; on macOS/Linux the script can also be run directly).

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
                  │ spawns Node with embedded server, runner, and worker bundles
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/main.ts → server.ts)
                                                   │ language adapter + runner transport
                                                   ├── Node VM runner (JavaScript/TypeScript)
                                                   └── Package runtime worker (server/src/worker.ts)
                                                        ├── Pyodide (Python)
                                                        ├── wasmoon (Lua)
                                                        ├── Bash WASM (Bash)
                                                        ├── PHP WASM (PHP)
                                                        ├── Clang WASM (C/C++)
                                                        ├── Java WASM (Java)
                                                        ├── Kotlin WASM (Kotlin)
                                                        ├── Yaegi via WASI shim (Go)
                                                        ├── Swift WASM (Swift)
                                                        └── Miri via WASI shim (Rust)
```

Both editors speak LSP to the same server. Language support is dependency-inverted behind a `LanguageAdapter` interface and injected at the composition root, so the server has no hard-coded JavaScript branches. JavaScript/TypeScript reuse the built-in Node VM runner, while every other supported language runs from one checksum-verified npm/WebAssembly package hosted by the worker. The VS Code adapter ships a minimal dependency-free LSP client; tests cover instrumentation, adapters, runtime cache, package runtimes, LSP, and DI.

The full request pipeline, project tree, adapter interfaces, and a step-by-step **Adding a new language** guide live in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Development

```sh
npm --prefix server ci
npm run typecheck
npm test                 # 112 server unit + LSP integration tests
npm run test:vscode      # 10 VS Code integration tests (needs local VS Code)
npm run build
npm run package          # produces easylog-0.1.0.vsix
```

Package runtime integration tests download nothing: they run when the runtime cache is already populated (for example `EASYLOG_RUNTIME_DIR=/path/to/easylog-runtimes npm test`); otherwise they are skipped cleanly. `npm run test:vscode` runs the VS Code integration suite.

For the Zed WASM bundle, run `npm run build` then `cargo build --release --target wasm32-wasip2` and copy `target/wasm32-wasip2/release/easylog.wasm` to `extension.wasm`. `examples/` contains small demo files (`demo.ts`, `demo.js`, `demo.py`, `demo.lua`, `demo.sh`, `demo.php`, `demo.c`, `demo.cpp`, `demo.java`, `demo.kt`, `demo.go`, `demo.swift`, `demo.rs`, `imports.ts` + `math.ts`).

## Publishing

Complete walkthroughs for the **VS Code Marketplace** (publisher setup, Trusted Publishing via GitHub Actions OIDC, PAT flow, manual VSIX upload, verification, common errors) and the **Zed Extension Registry** (prerequisites, submodule PR flow, updates) are in **[docs/PUBLISHING.md](docs/PUBLISHING.md)**.

Before the first release, run the full test suite and builds, then keep the version in sync in `package.json`, `extension.toml`, `Cargo.toml`, and the registry PR (`0.1.0` today). The repository is public at <https://github.com/mohamedtharwat000/easylog> and `LICENSE` (MIT) is at the root.

> **Zed policy note:** the registry's prerequisites say language-server extensions should not bundle the server and should use an ID suffix such as `-lsp` or `-language-server`. EasyLog currently embeds its server bundles in the WASM via `include_bytes!`; before opening a Zed registry PR, refactor to download release assets (and rename the ID if required) or ask maintainers for an exception. Local dev installs are unaffected. Details are in [docs/PUBLISHING.md](docs/PUBLISHING.md#step-0--check-zeds-publishing-prerequisites-important).

## Security and limitations

- EasyLog executes your open file locally with your user permissions — open only trusted code. It is disabled in VS Code Restricted Mode. EasyLog itself sends no telemetry and requires no account.
- Requires Node.js (bundled with VS Code, or Zed's runtime). Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust run from pinned npm/WebAssembly packages downloaded once into `~/.easylog/runtimes/` (network access required for that first run; the largest downloads are Swift at ~74 MB and Kotlin at ~70 MB, and PHP expands to ~95 MB). JSX requires `react` in the project.
- C/C++ scratchpads compile and run a single source file with the bundled Clang WASM sysroot; project build systems, extra link flags, and system C/C++ libraries are not supported yet. Python runs under Pyodide (standard library only, no threads/subprocesses); local modules are mounted from the document folder and workspace.
- Bash runs in bashkit's sandboxed in-memory shell (no host filesystem, network, subprocess, or stdin; only its built-in utilities are available). PHP runs PHP 8.4 in php-wasm without `exit()` status codes or STDIN. Java runs a single `Main.java` (public class `Main`) against TeaVM's Java 21 subset; Go runs on the Yaegi interpreter with a restricted standard library; Swift uses a core sysroot without Foundation; Rust runs on Miri (pure Rust + `std`, no Cargo/crates); Kotlin runs a single `Main.kt` with a top-level `fun main()` and the compiled standard library/compatibility shims (no Gradle, `java.*`, or JVM toolchain), and needs a Node.js 24+ host (or Node.js 22–23 with `--experimental-wasm-exnref`). These seven runtimes are console-only and do not support value probes.
- Experimental project; official support targets Zed 1.33+ and VS Code 1.90+ on macOS, Windows, and Linux. Syntax coverage beyond Babel/TypeScript, standard Python, Lua 5.4, Bash, PHP 8.4, C17/C++17, Java 25 source, Kotlin, Go, Swift 6, and Rust 2021 is intentionally minimal.

## FAQ

**Do logs inside loops work?**
Yes. Each iteration adds its output to the same line, joined with `  │  ` in the inline preview (first 5 items, then `… (+N more)`); the hover dialog shows all iterations, up to the 40-events-per-line cap (5000 per run).

**What about logs inside a dead `if` branch?**
Nothing is shown for code that does not execute. EasyLog does not statically evaluate branches, so logs and `showValues` probes inside `if (false) { … }`, untaken `else` blocks, or conditions that are false at runtime produce no output. `showValues` also skips `for`-loop head declarations and single-statement wrapper bodies in JS/TS.

**Why don't logged values appear in the VS Code Problems panel?**
Intentionally: value output is shown inline and in the hover dialog, and publishing it as a diagnostic would duplicate the hover message and clutter Problems. Only real errors appear there.

**How is this different from Quokka?**
EasyLog is an independent, unofficial project: free and MIT-licensed with no paid tier, open source, supports both Zed and VS Code, runs JavaScript/TypeScript, Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust, and is built around dependency-inverted language adapters.

**I don't have Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, or Rust installed — does EasyLog work?**
Yes. EasyLog is package-only for those languages: the first run downloads the pinned Pyodide, wasmoon, Bash WASM, PHP WASM, Clang WASM, Java WASM, Kotlin WASM, Yaegi/Go, Swift WASM, or Miri/Rust runtime into `~/.easylog/runtimes/` (logged in the **EasyLog** output channel) and later runs work offline from that cache. System interpreters, compilers, and `EASYLOG_PYTHON` / `EASYLOG_LUA` / `EASYLOG_CC` / `EASYLOG_CXX` overrides are not used. Kotlin's runtime needs a host running Node.js 24+ (or Node.js 22–23 with `--experimental-wasm-exnref`). See [docs/EDITOR-NOTES.md](docs/EDITOR-NOTES.md#configuration).

**Can I use EasyLog in a project with path aliases and `node_modules`?**
Yes. Open the file inside the project; relative imports, `tsconfig.json`/`jsconfig.json` `paths`/`baseUrl`/`extends`, and `node_modules` packages resolve from the file's location.

## License

[MIT](LICENSE) © 2026 Mohamed Tharwat
