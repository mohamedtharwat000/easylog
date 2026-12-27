# Architecture and project structure

[← Back to README](../README.md)

## How it works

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

Both editors speak the same LSP protocol to the same language server. For every source line the server builds a compact preview and a fenced code block with the full, pretty-printed output. Error lines are always published as error diagnostics so they keep a red range and copy action; value-only lines are published according to the client:

- **Zed:** the extension starts the server in inlay-hint mode. Value-only lines are LSP **inlay hints** with the preview as the label and the full Markdown dialog as the tooltip. Error lines stay error diagnostics with **Copy Diagnostic**.
- **VS Code:** the adapter publishes only real diagnostics (errors, warnings, info) to the Problems panel and error underlines. Value-only hint diagnostics are kept for the inline after-line decorations, hover provider, and copy command, but are **not** added to the diagnostic collection, so VS Code's native marker hover never duplicates our dialog. Error lines use VS Code's native diagnostic hover (plus a Quick Fix **Copy full output** action), so they are not duplicated either.

**Run pipeline (per edit):**

1. The editor sends the document text over LSP (VS Code's adapter and the Zed server both use the same server lifecycle and debouncing).
2. The server waits `debounceMs`, looks up the document's language through the `LanguageRegistry`, and asks the matching `LanguageAdapter` to create (or reuse) a `RunnerClient`.
3. The adapter maps the run request onto its runner protocol and the injected `RunnerTransport` delivers it to a persistent per-document runner process.
4. The runner executes the file:
   - **JavaScript/TypeScript:** Babel transforms TS/JSX (and adds value probes when `showValues` is on) into code whose lines map back to the source. A fresh `vm` context provides a console recorder, a custom module loader for relative TS/JS/JSON modules, tsconfig aliases, packages, and an ESM resolution fallback, plus wrapped timers and `fetch` so pending async work can be tracked.
   - **Python:** an embedded runner script executes inside Pyodide in the runtime worker. The worker mounts the document folder and workspace into Pyodide's virtual filesystem with NODEFS, so local module imports and relative file reads work. The script captures `print`/stdout/stderr, compiles the file with top-level `await`, instruments assignments and expression statements via the AST when `showValues` is on, tracks `asyncio` tasks, enforces `timeoutMs` on the await loop, and reports tracebacks, syntax-error code frames, and typed values.
   - **Lua:** `server/src/lua-instrument.ts` inserts `__easylog_probe(...)` calls on the same line as declarations, assignments, and expression statements (or leaves the source untouched when `showValues` is off). The embedded Lua prelude runs in a fresh wasmoon Lua 5.4 engine per edit; it captures `print`/`io.write` with source lines through `debug.getinfo`, formats tables with a cycle-safe printer, reports tracebacks and syntax-error code frames, and emits protocol messages through the `__easylog_emit_raw` callback injected by the worker.
   - **Bash:** `server/src/worker/bash-backend.ts` initializes `@everruns/bashkit-wasm` once from the cached `bashkit_wasm_bg.wasm` bytes and runs each edit in a fresh `Bash` instance with a `timeoutMs` wall-clock deadline. `server/src/bash-output.ts` turns stdout into line-0 logs, maps `bash: line N:` stderr messages and thrown parser errors (`parse error at line L, column C:`) to source lines, and reports leftover stderr or non-zero exits as errors. Console-only; no value probes.
   - **PHP:** `server/src/worker/php-backend.ts` keeps one `PhpNode` (PHP 8.4) instance per worker, attaches `output` and `error` listeners, prepends `<?php ` when a snippet has no opening tag (without shifting line numbers), and calls `refresh()` after each run so functions, classes, and globals do not leak between edits. `server/src/php-output.ts` splits echoed text into logs and maps PHP's inline `Warning:`/`Notice:`/`Parse error:`/`Fatal error:` blocks to the line PHP reports. Console-only; no value probes; `exit()` status codes are not surfaced.
   - **C/C++:** `server/src/c-instrument.ts` tokenizes the translation unit, skips preprocessor lines, comments, class/struct bodies, and lambda bodies, records `__easylog_line(N)` markers before statements, wraps single-statement control bodies in braces, and (when `showValues` is on) appends `__easylog_probe*` calls after initialized declarations and assignments/increments. A prelude (`server/src/c-runtime-script.ts`) defines the markers, probe macros, C `_Generic` array printer, and C++ stream printer; it ends with `#line 1` so compiler diagnostics keep original line numbers. The worker compiles the instrumented source with `@live-codes/clang-wasm`'s low-level toolchain and executes it synchronously with the bundled sysroot. `server/src/c-output.ts` parses stdout sentinels, plain stdout/stderr, exit status, and compiler diagnostics into events.
   - **Java:** `server/src/worker/java-backend.ts` evaluates the browser worker script shipped by `@live-codes/java-wasm` in the worker process with a minimal `self` bridge and a local-file `fetch` shim, then drives its `init`/`run` protocol. Each edit is compiled as `Main.java` with real `javac` and executed through TeaVM. `server/src/java-output.ts` maps `javac` diagnostics to their source lines and folds plain stdout, stderr, and TeaVM error strings into events. Console-only; no value probes.
   - **Kotlin:** `server/src/worker/kotlin-backend.ts` creates one `@live-codes/kotlin-wasm` compiler (Node entry point) per worker and calls `run(code, input, { fileName: "Main.kt", timeoutMs })` per edit. Because the package compiles and runs in one call, the backend reports the `compiling` phase for the whole call: compile time is not cut off by `syncTimeoutMs`, and the package terminates runaway programs at `timeoutMs`. `server/src/kotlin-output.ts` maps `Main.kt:LINE:COL: error:` compile diagnostics to source lines/columns, reduces runtime exception stacks to their first line, and reports a missing `fun main()` instead of an empty success. Console-only; no value probes.
   - **Go:** `server/src/worker/go-backend.ts` loads `@browserrun/go`'s `yaegi.wasm` once and runs each edit in a fresh WASI instance from `@bjorn3/browser_wasi_shim`, with `main.go` preopened under `/w`. `server/src/go-output.ts` parses Yaegi's `/w/main.go:line:col:` compile errors, panics (dropping the interpreter stack), `os.Exit` pseudo-panics, and reports a missing `func main()` instead of exiting silently. Console-only; no value probes.
   - **Swift:** `server/src/worker/swift-backend.ts` evaluates `@live-codes/swift-wasm`'s browser worker IIFE with the same `self`/`fetch` bridge, initializes and warms up the toolchain during the loading phase, then runs each edit. Compile diagnostics keep their compiler code frames; a runtime trap arrives as a worker `error` message. `server/src/swift-output.ts` turns both into events. Console-only; no value probes.
   - **Rust:** `server/src/worker/rust-backend.ts` decompresses and compiles Miri from `@live-codes/wasm-rustc` plus its gzipped sysroot once, then runs each edit in a fresh WASI instance with `main.rs` at `/` and the sysroot at `/sysroot`. Snippets without `fn main` are wrapped in one (line numbers shifted back). `server/src/rust-output.ts` parses standard `rustc` diagnostics, extracts the user-facing panic block from Miri's unwind tail, and reports nonzero exits. Console-only; no value probes.
5. Runners report events (logs, values, errors) back over the shared run protocol. The JS runner and the package runtime worker both speak IPC messages (`run`, `events`, `topLevelSettled`, `settled`); the worker adds `ping`/`pong` heartbeats and `status` phase updates. Each event carries its call-site line/column and a compact preview plus full formatted text.
6. The server turns events into line diagnostics/inlay hints, hover dialogs, copy details, and error diagnostics, and publishes them to the editor.
7. Blocking code trips the `syncTimeoutMs` watchdog; `RunnerClient` kills and replaces the runner on the next edit. Unused runners exit after 30 seconds of idleness.

**Language adapters.** Language support is dependency-inverted behind one interface (`server/src/languages/types.ts`):

- `LanguageAdapter` declares a runtime family's id, language ids, file extensions, skip rules, how to create a per-document runner wired to a transport, and how to build a run-protocol message.
- `LanguageRegistry` resolves documents by LSP language id first and file extension second; unknown documents are left alone. Duplicate language ids are rejected at construction.
- `EasyLogServer` receives the registry through its constructor; `server/src/main.ts` is the process composition root and injects `createDefaultLanguageRegistry()` (JavaScript/TypeScript, Python, Lua, Bash, PHP, C, C++, Java, Kotlin, Go, Swift, Rust). There are no hard-coded JavaScript branches in the server.
- `RunnerClient` depends only on `RunnerTransport`. It owns lifecycle, watchdog, cancellations/restarts, and idle exit without knowing which language is running. Built-in transports are `NodeForkTransport` (JavaScript/TypeScript) and `WorkerTransport` (the pinned package runtimes).

**Runtimes.** JavaScript/TypeScript use the built-in Node VM runner only. Every other language runs from pinned npm/WebAssembly packages; no system interpreter or compiler discovery is performed, and legacy `EASYLOG_PYTHON`, `EASYLOG_LUA`, `EASYLOG_CC`, and `EASYLOG_CXX` variables are ignored. This keeps behavior deterministic across machines and editors.

- `server/src/runtimes/catalog.ts` pins package runtimes, versions, tarball URLs, and SHA-512 integrity values: `pyodide@314.0.8` (Python), `wasmoon@1.16.0` (Lua), `@everruns/bashkit-wasm@0.25.0` (Bash), `php-wasm@0.2.0` (PHP 8.4; Apache-2.0 elected), `@live-codes/clang-wasm@0.3.0` (C/C++, plus its pinned dependencies), `@live-codes/java-wasm@0.1.0` (Java), `@live-codes/kotlin-wasm@0.4.1` (Kotlin), `@browserrun/go@0.1.0` + `@bjorn3/browser_wasi_shim@0.4.2` (Go), `@live-codes/swift-wasm@0.1.0` (Swift), and `@live-codes/wasm-rustc@0.2.0` + `@bjorn3/browser_wasi_shim@0.4.2` (Rust).
- `server/src/runtimes/cache.ts` downloads on demand with a 10-minute per-package timeout (large toolchains: Swift ~74 MB, Kotlin ~70 MB, Rust ~59 MB, PHP ~23 MB), verifies the checksum, extracts the npm tarball into `~/.easylog/runtimes/<id>/<version>/node_modules` (or `EASYLOG_RUNTIME_DIR`), writes a `runtime.json` marker, and atomically renames the temp directory. Concurrent callers share one in-flight download, and later runs reuse the cache without network access.
- `WorkerTransport` forks `server/dist/easylog-worker.cjs` with an IPC channel and stamps its runtime id onto each `run` message. `server/src/worker.ts` processes one run at a time and dispatches to `worker/{pyodide,lua,bash,php,clang,java,kotlin,go,swift,rust}-backend.ts` and `file-fetch.ts` (the local-file `fetch` shim for Java and Swift). The parent auto-answers heartbeats while the worker reports `loading`/`compiling`; once it reports `running`, the worker itself must answer, so a blocking WASM loop trips `syncTimeoutMs` and the parent kills the worker with `SIGKILL`. A fresh worker starts on the next edit.
- `server/src/event-limiter.ts` mirrors the JS/Python runner caps (40 events per line, 5000 per run, 240-character previews, 50,000-character details) for backends that build events in TypeScript (C/C++ output parsing, the console-only language parsers in `server/src/{bash,php,java,kotlin,go,swift,rust}-output.ts`, and the worker's fatal-error event).

## Adding a new language

To add a runtime (for example Ruby or C#), implement the same seam:

1. **Describe the language in the shared catalog** (`shared/languages.ts`): add a `LanguageDescriptor` with a runtime family `id`, `displayName`, `languageIds` (LSP id → default extension), `extensions`, and `languageNames`. The VS Code adapter derives its supported language ids from this catalog; the server registry and the Zed manifest use the same ids.
2. **Implement a `LanguageAdapter`** in `server/src/languages/<language>.ts` (the transport class in this sketch is illustrative; step 3 implements it):

   ```ts
   import { RunnerClient } from "../runner-client";
   import type { RunnerDocument, RunnerHost } from "../runner-client";
   import { WorkerTransport } from "../runner-transport";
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
       return new RunnerClient(host, doc, () => new WorkerTransport("ruby"));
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

3. **Use the package runtime transport**: `WorkerTransport("<runtime>")` from `server/src/runner-transport.ts` forks the bundled worker and forwards events to handlers. A backend can embed a small runner script like `server/src/python-runner-script.ts` or `server/src/lua-runner-script.ts`, or compile and run code directly like Clang WASM. Add a new `RunnerTransport` only if a runtime needs a different process boundary.
4. **Add value probes and output parsing:** an instrumenter (`server/src/lua-instrument.ts`, `server/src/c-instrument.ts`, or Babel/AST based for JS/Python) adds `showValues` probes and line markers without changing line numbers; an output parser maps runtime stdout/stderr and diagnostics to events. Reuse `EventLimiter` from `server/src/event-limiter.ts` so caps match the other runners.
5. **Pin the package runtime:** add its package(s), version, tarball URL, and SHA-512 integrity to `server/src/runtimes/catalog.ts`, add a backend under `server/src/worker/` and dispatch it from `server/src/worker.ts`. Never add runtime packages to `package.json`; they live only in the on-demand cache (`EASYLOG_RUNTIME_DIR` overrides the root).
6. **Register it at the composition root** in `server/src/languages/index.ts`:

   ```ts
   export function createDefaultLanguageRegistry(): LanguageRegistry {
     return new LanguageRegistry([
       new JavaScriptLanguageAdapter(),
       new PythonLanguageAdapter(),
       new LuaLanguageAdapter(),
       new CLanguageAdapter("c"),
       new CLanguageAdapter("cpp"),
       new RubyLanguageAdapter(),
     ]);
   }
   ```

7. **Declare the language in the editor adapters:** add the language to `[language_servers.easylog]` in `extension.toml` (with a `"Display Name" = "<lsp-language-id>"` entry under `language_ids`) for Zed, and add its LSP language id to `activationEvents` in `package.json` for VS Code (users also need that language's own syntax extension installed). Add the fence language id to `shared/dialog.ts` and `server/src/diagnostics.ts` if values need syntax highlighting.
8. **Add tests** under `server/test/` (registry resolution, run message, instrumentation/output parsing, runner events, skip rules, package runtime dispatch) and document the new language in the README. Rebuild bundles and the WASM extension. Package runtime integration tests must skip cleanly when the runtime cache is empty so `npm test` never downloads packages.

The server, dialog formatting, hover UI, pause/start-stop system, and both editors stay unchanged.

## Project structure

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
bin/easylog-toggle           Node.js CLI for the four start/stop tasks (Zed tasks call it)
examples/                    Small demo files (JS, TS, Python, Lua, Bash, PHP, C, C++, Java, Kotlin, Go, Swift, Rust, imports)
vscode/extension.ts          VS Code adapter: server lifecycle, document sync, commands, copy action
vscode/view.ts               VS Code diagnostics, inline previews, hover, copy support
vscode/lsp-client.ts         Minimal LSP stdio client (no runtime dependencies)
vscode/test/                 VS Code integration tests and isolated-profile runner
server/scripts/build.ts      esbuild bundling for server, runner, worker, extension, and tests
server/src/main.ts           Composition root: process entry, default language registry
server/src/instrument.ts     Babel instrumentation (console wrapping, value probes)
server/src/runner.ts         JS/TS VM runner: timers/fetch tracking, module loading, ESM fallback
server/src/runner-client.ts  Runner lifecycle, watchdog, idle exit (language-agnostic)
server/src/runner-transport.ts Node fork and package-runtime worker transports
server/src/python-runner-script.ts Embedded Python runner source
server/src/lua-instrument.ts Lua source instrumentation (value probes)
server/src/lua-runner-script.ts Embedded Lua prelude executed by wasmoon
server/src/c-instrument.ts   C/C++ tokenizer, statement markers, and value probes
server/src/c-runtime-script.ts C/C++ prelude (markers, probe macros, array/value printers)
server/src/c-output.ts       C/C++ output sentinel parsing and compiler diagnostics
server/src/console-events.ts Shared marker-aware console event helpers for console-only runtimes
server/src/console-instrument.ts Shared source-edit and marker helpers for console instrumentation
server/src/bash-instrument.ts Bash DEBUG-trap prelude for line markers
server/src/php-instrument.ts PHP tick-function prelude for line markers
server/src/java-instrument.ts Java print-call rewriting and helper class
server/src/kotlin-instrument.ts Kotlin print-call rewriting and helper functions
server/src/go-instrument.ts  Go fmt print-call rewriting and helper functions
server/src/swift-instrument.ts Swift print-call wrapper closures
server/src/rust-instrument.ts Rust print-macro wrapper blocks
server/src/bash-output.ts    Bash WASM parser/runtime error parsing
server/src/php-output.ts     php-wasm output and inline diagnostic parsing
server/src/java-output.ts    Java javac/TeaVM output parsing
server/src/kotlin-output.ts  Kotlin WASM compile/runtime error parsing
server/src/go-output.ts      Yaegi/Go output parsing
server/src/swift-output.ts   Swift diagnostics and trap parsing
server/src/rust-output.ts    rustc diagnostics and Miri panic parsing
server/src/event-limiter.ts  Shared event caps for backends that build events in TypeScript
server/src/worker.ts         Package runtime worker entry (Pyodide, wasmoon, Bash, PHP, Clang, Java, Kotlin, Go, Swift, Rust)
server/src/worker/           Worker protocol types and per-runtime backends
server/src/runtimes/         Pinned package runtime catalog and verified asset cache
server/src/languages/        Language adapters (types.ts, registry.ts, javascript.ts, python.ts, lua.ts, bash.ts, php.ts, c.ts, java.ts, kotlin.ts, go.ts, swift.ts, rust.ts)
server/src/server.ts         LSP server: document lifecycle, runs, pause/reload
server/src/diagnostics.ts    Inline previews, inlay hints, full Markdown dialog rendering
server/src/format.ts         Value/console formatting helpers
server/src/logging.ts        stderr + optional EASYLOG_DEBUG_LOG logging
server/test/                 Node test suite (instrumentation, adapters, runtimes, package runtimes, LSP, DI)
dist/                        Built VS Code extension (dist/extension.js) and test bundles
```

`examples/` contains small files you can open to see EasyLog in action: `demo.ts` (declarations, logs, timers), `demo.js` (plain JS), `demo.py`, `demo.lua` (Lua tables and loops), `demo.sh`, `demo.php`, `demo.c` and `demo.cpp` (C/C++ programs), `demo.java`, `demo.kt`, `demo.go`, `demo.swift`, and `demo.rs` (console-only package runtimes), and `imports.ts` + `math.ts` (local TypeScript imports).
