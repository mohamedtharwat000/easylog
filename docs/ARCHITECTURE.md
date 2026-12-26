# Architecture and project structure

[← Back to README](../README.md)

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
