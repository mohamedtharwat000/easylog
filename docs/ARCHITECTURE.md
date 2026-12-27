# Architecture and project structure

[← Back to README](../README.md)

## How it works

```
Zed ──LSP──▶ Rust WASM extension (src/lib.rs)
                  │ spawns Node with embedded server, runner, and worker bundles
                  ▼
VS Code ──LSP──▶ VS Code adapter (vscode/) ──▶ LSP server (server/src/main.ts → server.ts)
                                                   │ language adapter + runner transport
                                                   ├── Node VM runner (server/src/runner.ts)
                                                   ├── Python 3 runner (embedded script)
                                                   ├── Lua interpreter (embedded runner script)
                                                   ├── C/C++ compiler + compiled program
                                                   └── Fallback worker (server/src/worker.ts)
                                                        ├── Pyodide (Python fallback)
                                                        ├── wasmoon (Lua fallback)
                                                        └── Clang WASM (C/C++ fallback)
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
   - **Python:** an embedded runner script is written to a temp file and executed by the discovered Python 3 interpreter. It captures `print`/stdout/stderr, compiles the file with top-level `await`, instruments assignments and expression statements via the AST when `showValues` is on, tracks `asyncio` tasks, and reports tracebacks, syntax-error code frames, and typed values. When Python 3 is missing, the same runner script runs inside Pyodide in the fallback worker.
   - **Lua:** `server/src/lua-instrument.ts` inserts `__easylog_probe(...)` calls on the same line as declarations, assignments, and expression statements (or leaves the source untouched when `showValues` is off). The embedded Lua runner script captures `print`/`io.write` with source lines through `debug.getinfo`, formats tables with a cycle-safe printer, reports tracebacks and syntax-error code frames, and emits protocol messages prefixed with ASCII RS. Native runs execute it with the discovered `lua`; otherwise the same prelude runs inside wasmoon in the fallback worker.
   - **C/C++:** `server/src/c-instrument.ts` tokenizes the translation unit, skips preprocessor lines, comments, class/struct bodies, and lambda bodies, records `__easylog_line(N)` markers before statements, wraps single-statement control bodies in braces, and (when `showValues` is on) appends `__easylog_probe*` calls after initialized declarations and assignments/increments. A prelude (`server/src/c-runtime-script.ts`) defines the markers, probe macros, C `_Generic` array printer, and C++ stream printer; it ends with `#line 1` so compiler diagnostics keep original line numbers. The native transport compiles the instrumented file in a temp directory and runs the binary once; when no compiler is found the same instrumented source is compiled and executed by Clang WASM in the fallback worker. `server/src/c-output.ts` parses stdout sentinels, plain stdout/stderr, exit status, and compiler diagnostics into events.
5. Runners report events (logs, values, errors) back over the shared run protocol. Streaming native runners use newline-delimited JSON; Lua and C/C++ transports speak the same messages in-process after parsing one-shot process output; the fallback worker uses IPC messages (`run`, `ping`, `status`, `events`, `topLevelSettled`, `settled`). Each event carries its call-site line/column and a compact preview plus full formatted text.
6. The server turns events into line diagnostics/inlay hints, hover dialogs, copy details, and error diagnostics, and publishes them to the editor.
7. Blocking code trips the `syncTimeoutMs` watchdog; `RunnerClient` kills and replaces the runner on the next edit. Unused runners exit after 30 seconds of idleness.

**Language adapters.** Language support is dependency-inverted behind one interface (`server/src/languages/types.ts`):

- `LanguageAdapter` declares a runtime family's id, language ids, file extensions, skip rules, how to create a per-document runner wired to a transport, and how to build a run-protocol message.
- `LanguageRegistry` resolves documents by LSP language id first and file extension second; unknown documents are left alone. Duplicate language ids are rejected at construction.
- `EasyLogServer` receives the registry through its constructor; `server/src/main.ts` is the process composition root and injects `createDefaultLanguageRegistry()` (JavaScript/TypeScript, Python, Lua, C, C++). There are no hard-coded JavaScript branches in the server.
- `RunnerClient` depends only on `RunnerTransport`. It owns lifecycle, watchdog, cancellations/restarts, and idle exit without knowing which language is running. Built-in transports are `NodeForkTransport`, `PythonProcessTransport`, `LuaNativeTransport`, `CProcessTransport`, `WorkerTransport`, and `StartFailureTransport` (used when an explicit runtime override is broken).

**Runtimes and fallbacks.** Every language follows one rule: use the system runtime when it is found; otherwise use exactly one pinned npm/WebAssembly package. JS/TS use Node only. Python, Lua, and C/C++ resolve their system runtime through `server/src/runtimes/system.ts` (with explicit `EASYLOG_PYTHON`, `EASYLOG_LUA`, `EASYLOG_CC`, `EASYLOG_CXX` overrides validated before discovery). A broken override produces a `StartFailureTransport` error and never falls back silently.

- `server/src/runtimes/catalog.ts` pins fallback packages, versions, tarball URLs, and SHA-512 integrity values: `pyodide@314.0.8`, `wasmoon@1.16.0`, and `@live-codes/clang-wasm@0.3.0` (plus its pinned dependencies).
- `server/src/runtimes/cache.ts` downloads on demand with a 120-second per-package timeout, verifies the checksum, extracts the npm tarball into `~/.easylog/runtimes/<id>/<version>/node_modules` (or `EASYLOG_RUNTIME_DIR`), writes a `runtime.json` marker, and atomically renames the temp directory. Concurrent callers share one in-flight download, and later runs reuse the cache without network access.
- `WorkerTransport` forks `server/dist/easylog-worker.cjs` with an IPC channel. `server/src/worker.ts` processes one run at a time, answers `ping` immediately, and dispatches to `worker/{pyodide,lua,clang}-backend.ts`. The parent auto-answers heartbeats while the worker reports `loading`/`compiling`; once it reports `running`, the worker itself must answer, so a blocking WASM loop trips `syncTimeoutMs` and the parent kills the worker with `SIGKILL`. A fresh worker starts on the next edit.
- `server/src/event-limiter.ts` mirrors the JS/Python runner caps (40 events per line, 5000 per run, 240-character previews, 50,000-character details) for backends that build events in TypeScript (C/C++ output parsing and the worker's fatal-error event).

## Adding a new language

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

3. **Add a `RunnerTransport`** for the process boundary (`server/src/runner-transport.ts`): spawn the runtime (or reuse `LuaNativeTransport`/`CProcessTransport` for one-shot processes, or `WorkerTransport` for a WASM fallback), forward events to handlers, and implement `send`, `kill`, `isAlive`, and `pid`. Scriptable languages embed a small runner script like `server/src/python-runner-script.ts` or `server/src/lua-runner-script.ts`.
4. **Add value probes and output parsing:** an instrumenter (`server/src/lua-instrument.ts`, `server/src/c-instrument.ts`, or Babel/AST based for JS/Python) adds `showValues` probes and line markers without changing line numbers; an output parser maps runtime stdout/stderr and diagnostics to events. Reuse `EventLimiter` from `server/src/event-limiter.ts` so caps match the other runners.
5. **System runtime plus at most one fallback:** resolve the system runtime with `resolveSystemTool` (`server/src/runtimes/system.ts`), return `StartFailureTransport` when an explicit override is broken, and otherwise use `WorkerTransport("<runtime>")`. Pin the fallback package(s) and SHA-512 integrity in `server/src/runtimes/catalog.ts`, add a backend under `server/src/worker/` and dispatch it from `server/src/worker.ts`. Never add fallback packages to `package.json`; they live only in the on-demand cache.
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
8. **Add tests** under `server/test/` (registry resolution, run message, instrumentation/output parsing, runner events, skip rules, system/fallback selection) and document the new language in the README. Rebuild bundles and the WASM extension. Fallback integration tests must skip cleanly when the runtime cache is empty so `npm test` never downloads packages.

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
examples/                    Small demo files (JS, TS, imports)
vscode/extension.ts          VS Code adapter: server lifecycle, document sync, commands, copy action
vscode/view.ts               VS Code diagnostics, inline previews, hover, copy support
vscode/lsp-client.ts         Minimal LSP stdio client (no runtime dependencies)
vscode/test/                 VS Code integration tests and isolated-profile runner
server/scripts/build.ts      esbuild bundling for server, runner, worker, extension, and tests
server/src/main.ts           Composition root: process entry, default language registry
server/src/instrument.ts     Babel instrumentation (console wrapping, value probes)
server/src/runner.ts         JS/TS VM runner: timers/fetch tracking, module loading, ESM fallback
server/src/runner-client.ts  Runner lifecycle, watchdog, idle exit (language-agnostic)
server/src/runner-transport.ts Node fork, Python, and fallback-worker transports + Python discovery
server/src/python-runner-script.ts Embedded Python runner source
server/src/lua-instrument.ts Lua source instrumentation (value probes)
server/src/lua-runner-script.ts Embedded Lua prelude and native runner script
server/src/lua-transport.ts  System `lua` discovery and one-shot process transport
server/src/c-instrument.ts   C/C++ tokenizer, statement markers, and value probes
server/src/c-runtime-script.ts C/C++ prelude (markers, probe macros, array/value printers)
server/src/c-output.ts       C/C++ output sentinel parsing and compiler diagnostics
server/src/c-transport.ts    System C/C++ compiler discovery, compile + run transport
server/src/event-limiter.ts  Shared event caps for backends that build events in TypeScript
server/src/worker.ts         Fallback worker entry (Pyodide, wasmoon, Clang WASM)
server/src/worker/           Worker protocol types and per-runtime backends
server/src/runtimes/         Pinned fallback catalog, verified asset cache, system tool resolver
server/src/languages/        Language adapters (types.ts, registry.ts, javascript.ts, python.ts, lua.ts, c.ts)
server/src/server.ts         LSP server: document lifecycle, runs, pause/reload
server/src/diagnostics.ts    Inline previews, inlay hints, full Markdown dialog rendering
server/src/format.ts         Value/console formatting helpers
server/src/logging.ts        stderr + optional EASYLOG_DEBUG_LOG logging
server/test/                 Node test suite (instrumentation, adapters, runtimes, fallbacks, LSP, DI)
dist/                        Built VS Code extension (dist/extension.js) and test bundles
```

`examples/` contains small files you can open to see EasyLog in action: `demo.ts` (declarations, logs, timers), `demo.js` (plain JS), `demo.lua` (Lua tables and loops), `demo.c` and `demo.cpp` (C/C++ programs), and `imports.ts` + `math.ts` (local TypeScript imports).
