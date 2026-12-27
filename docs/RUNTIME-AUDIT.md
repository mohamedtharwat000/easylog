# Language runtime audit: npm and WebAssembly

[← Back to README](../README.md)

**Audited:** 2026-12-26 (UTC), against the public npm registry and package tarballs. **Implemented:** 2026-12-27 (see [Implementation status](#implementation-status-2026-12-27)).

**Environment:** Node.js 24.18.0 on macOS arm64. Java was checked in headless Google Chrome 159.0.8154.113 because its package is browser-only. Sizes are npm `unpackedSize` (not the full installed tree with dependencies); download counts are npm weekly downloads at audit time. Timings are single runs on this machine, not benchmarks.

The question this audit answers: **can EasyLog support more languages by depending on npm packages that ship interpreters or compilers as WebAssembly, so the editor, UI, and runner logic is still written once?**

The answer is **yes, more than expected — including real C, C++, Java, and Rust toolchains in WebAssembly — but not as one uniform drop-in runtime per language.** Each language still needs a small adapter for invocation, error parsing, and line-aware output.

## Implementation status (2026-12-27)

The audit's first four steps shipped, with one rule applied to every language: **system runtime first, exactly one pinned JS/WASM fallback when the system runtime is missing**. Fallback packages are downloaded on first use, verified with SHA-512 integrity, and cached under `~/.easylog/runtimes/` — never bundled in the extension.

| Language | System runtime (default) | Fallback | Value probes | Status |
| --- | --- | --- | --- | --- |
| JavaScript / TypeScript | Node.js VM runner (built in) | none | yes | shipped earlier |
| Python | system `python3` | `pyodide@314.0.8` | yes | **implemented** |
| Lua | system `lua` 5.2+ | `wasmoon@1.16.0` | yes | **implemented** |
| C / C++ | system Clang or GCC | `@live-codes/clang-wasm@0.3.0` | yes (C17/C++17 subset; see README) | **implemented** |
| Java | none | `@live-codes/java-wasm@0.1.0` (needs Node worker shim) | — | deferred |
| Rust, Go, Ruby, PHP, SQL | — | — | — | out of scope for now |

What is implemented:

- **Runtime cache** (`server/src/runtimes/`): pinned tarballs and SRI hashes in `catalog.ts`, single-flight download with checksum verification, tar.gz extraction, `runtime.json` completion marker, atomic rename, and `EASYLOG_RUNTIME_DIR` override.
- **Fallback worker** (`server/src/worker.ts`, `server/src/worker/`): a forked Node child process (not `worker_threads`) that hosts Pyodide, wasmoon, and Clang WASM. It answers `ping` during loading/compiling only, so a blocking WASM loop trips `syncTimeoutMs` and is killed with `SIGKILL` by the parent. The compile phase uses `@live-codes/clang-wasm`'s low-level toolchain so compile time stays separate from `timeoutMs`.
- **System runtimes**: Python 3 (existing runner), Lua 5.2+ (embedded runner script via `lua`), and C/C++ (compile with Clang/GCC in a temp dir, run the binary once). Native Lua and C/C++ runs are killed at `timeoutMs`; C/C++ compilation has its own fixed 30-second limit. Broken explicit overrides (`EASYLOG_PYTHON`, `EASYLOG_LUA`, `EASYLOG_CC`, `EASYLOG_CXX`) produce an error and never fall back silently.
- **Value probes in every supported language**: JS/TS (existing), Python (existing AST probes, now also under Pyodide), Lua (`local`/assignment/expression probes rendered with a cycle-safe table printer), and C/C++ (initialized declarations, assignments, and `++`/`--`; arrays, char arrays, pointers, and streamable C++ values).
- **Line-aware C/C++ output**: the instrumenter adds line markers and probes on the same source line, the prelude ends with `#line 1` so compiler diagnostics keep original line numbers, and the output parser maps plain stdout/stderr and exit status to the last executed statement. Injected instrumentation is stripped from diagnostic code frames.
- **Java remains deferred:** `@live-codes/java-wasm` still requires browser globals and a Node worker shim; Rust still has the license gap; Go/Ruby/PHP/SQL remain out of scope. Nothing changed in those parts of the audit below.

The rest of this document preserves the original audit. Statements such as "console-only" describe what the packages offered at audit time, not the shipped feature set.

## Verdict at a glance

| Language | Verdict | Recommended runtime | npm unpacked size | Works in Node today? |
| --- | --- | --- | --- | --- |
| JavaScript / TypeScript | Already supported natively | Node.js VM runner | bundled | Yes |
| Python | **Strong** → adopted: Pyodide fallback, system Python primary | `pyodide` | 13.2 MB | **Yes, tested** |
| Lua | **Strong** → adopted: system Lua primary, wasmoon fallback | `wasmoon` | 0.4 MB | **Yes, tested** |
| C / C++ | **Good** → adopted: system Clang/GCC primary, real Clang 22 fallback | `@live-codes/clang-wasm` | 28.6 MB (about 84 MB expanded) | **Yes, tested** |
| Java | **Good** — real `javac` + TeaVM, console-only | `@live-codes/java-wasm` | 7.8 MB | Browser tested; **needs a Node worker wrapper** |
| Rust | **Experimental** — real Miri interpreter, console-only | `@live-codes/rust-wasm` + `@live-codes/wasm-rustc` | 0.15 MB + 59.5 MB unpacked | Browser worker only; **license clarification needed** |
| Go | **No drop-in package found** | system `go run` only, for now | — | — |
| Ruby | Possible later; very large download | `@ruby/wasm-wasi` + `@ruby/3.4-wasm-wasi` | 0.5 MB + 92.7 MB | Official WASI build; not tested here |
| PHP | Do not bundle; use system PHP | `@php-wasm/node` | 29.5 MB | Node package exists, but **GPL-2.0-or-later** |
| SQL | Promising, but needs its own UX design | `@sqlite.org/sqlite-wasm` or `sql.js` | 2.4 MB / 30.2 MB | **Yes, tested** |

### Recommended rollout order

1. **Foundation** — done: fallback worker transport, runtime catalog, and checksum-verified shared cache.
2. **Python fallback via Pyodide** — done: system Python remains primary; the same runner script runs under Pyodide when `python3` is missing.
3. **Lua via wasmoon** — done: system `lua` 5.2+ when present, wasmoon otherwise; value probes and line-aware output implemented.
4. **C / C++ via `@live-codes/clang-wasm`** — done: system Clang/GCC when present, Clang WASM otherwise; compile diagnostics and value probes implemented.
5. **Java via `@live-codes/java-wasm`** — deferred: needs a Node worker adapter; real Java 25 source compiled by `javac` and run through TeaVM's WasmGC subset.
6. **Rust via Miri** — deferred: requires license clarification for the wrapper, a Node adaptation, and a large lazy download; pure Rust + `std` only.
7. **System-runtime adapters** for Go (and optionally Ruby/PHP): detect a native command and run through the existing process path. No bundled runtime.
8. **Decide separately** whether Ruby's 93 MB WASM build or SQL's statement/result UX is worth it.

## Full package scorecard

| Package | Version | Published | License | Unpacked | Weekly downloads | Local check | Verdict |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `pyodide` | 314.0.8 | 2026-11-13 | MPL-2.0 | 13.2 MB | 1,221,034 | Node: ran, stdout captured | Adopt as Python fallback |
| `wasmoon` | 1.16.0 | 2023-12-08 | MIT | 0.4 MB | 262,805 | Node: init 12 ms, run 4 ms | Adopt for Lua |
| `fengari` | 0.1.5 | 2025-12-26 | MIT | 1.6 MB | 3,040,180 | Node: ran, stdout captured | Lua fallback |
| `@sqlite.org/sqlite-wasm` | 3.55.0-build1 | 2026-12-09 | Apache-2.0 | 2.4 MB | 1,760,389 | Node: init 19 ms, run 24 ms | Preferred SQL engine for size |
| `sql.js` | 1.17.0 | 2026-11-19 | MIT | 30.2 MB | 6,635,723 | Node: init 9 ms, run 20 ms | Simpler SQL API, much larger |
| `@live-codes/clang-wasm` | 0.3.0 | 2026-09-23 | MIT | 28.6 MB | 2,612 | Node: init 424 ms, C run 829 ms, C++ 2.16 s, error 27 ms | **Adopt for C/C++** |
| `@live-codes/java-wasm` | 0.1.0 | 2026-10-20 | Apache-2.0; bundles OpenJDK `javac` (GPLv2 + Classpath Exception) and TeaVM | 7.8 MB | 2,273 | Chrome: init 333 ms, first run 693 ms, second 429 ms, error 5 ms | **Adopt after Node wrapper** |
| `@browserrun/java` | 0.1.0 | 2026-10-28 | Apache-2.0 AND GPL-2.0-only WITH Classpath-exception-2.0 | 6.4 MB | 561 | Not tested | Raw compiler assets only; lower-level than `java-wasm` |
| `@tracecode/tracejvm` | 0.4.1 | 2026-08-10 | AGPL-3.0-only | 50.4 MB | 166 | Not tested | Avoid: AGPL and heavy |
| `doppiojvm` | 0.5.0 | 2016-10-30 | MIT | not reported | 59 | Not tested | Reject: stale, slow |
| `@live-codes/rust-wasm` | 0.3.0 | 2026-09-10 | **none declared** | 0.15 MB | 100 | Source inspected | Needs license clarification |
| `@live-codes/wasm-rustc` | 0.2.0 | 2026-09-10 | MIT | 59.5 MB | 161 | Metadata only | Toolchain for Miri; 0.1.0 (the worker default) is 215.8 MB unpacked |
| `@live-codes/go2js` | 0.5.3 | 2024-08-30 | BSD-2-Clause | 65.1 MB | 199 | Metadata and README | Not recommended: GopherJS, browser `eval`, stale |
| `@ruby/wasm-wasi` | 2.10.1 | 2026-08-01 | MIT | 0.5 MB | 15,874 | Not tested | Loader for Ruby WASI |
| `@ruby/3.4-wasm-wasi` | 2.10.1 | 2026-08-01 | MIT | 92.7 MB | 5,113 | Not tested | CRuby 3.4 build; too large to ship eagerly |
| `@php-wasm/node` | 3.1.72 | 2026-12-21 | GPL-2.0-or-later | 29.5 MB | 415,802 | Not tested | Avoid bundling; system PHP instead |
| `php-wasm` | 0.2.0 | 2026-10-01 | Apache-2.0 OR GPL-2.0-only | 90.3 MB | 14,487 | Not tested | Not recommended |
| `tinyc-web` | 0.5.25 | 2026-12-17 | LGPL-2.1-or-later | 28.8 MB | 449 | Not tested | Real TCC, but LGPL and bigger than needed |
| `@tcc-engine/bindings-javascript` | 26.10.4 | 2026-10-25 | BUSL-1.1 | 0.5 MB | 32 | Not tested | Not open source; avoid |
| `JSCPP` | 2.0.9 | 2021-01-27 | MIT | 19.8 MB | 2,208 | Not tested | Learning subset, stale |
| `picoc-js` | 1.0.12 | 2021-02-26 | MIT | 1.6 MB | 1,036 | Not tested | Tiny C subset, stale |
| `skulpt` | 1.2.0 | 2021-03-25 | MIT | 25.3 MB | 14,205 | Not tested | Python 2-era subset; reject |

`@live-codes/clang-wasm` rows above use the latest download counts returned during the audit; all other counts are from the same audit window.

## Test results

Small programs with loops and captured stdout were used. Times are single-run observations, not benchmarks.

| Runtime | Init | Program run | Notes |
| --- | ---: | ---: | --- |
| `wasmoon` (Lua 5.4) | 12 ms | 4 ms | Recursive `fib` + loop; overrode global `print` and captured each call |
| `fengari` (Lua 5.3, pure JS) | — | — | `luaL_dostring` returned `LUA_OK`; printed output captured through Lua-side print wrapper |
| `pyodide` | 1,610 ms | 4 ms | Python function + loop + `print`; captured stdout with `setStdout({ batched })`; a later call returned a Python integer to JS |
| `sql.js` | 9 ms | 20 ms | Create table, insert, select; result returned as columns + values |
| `@sqlite.org/sqlite-wasm` | 19 ms | 24 ms | Same SQL; row callback captured rows; SQL trace output must be muted |
| `@live-codes/clang-wasm` (C) | 424 ms | 829 ms | `compileMs` 820, `runMs` 8; loop with three `printf` lines; syntax error returned structured diagnostics in 27 ms |
| `@live-codes/clang-wasm` (C++) | — | 2,157 ms | Includes acquiring the C++ compiler; `std::vector` + iostream output correct |
| `@live-codes/java-wasm` (Chrome 159) | 333 ms | 693 ms | Java 25 source; `compileMs` 81, `generateMs` 602, `runMs` 0.7; syntax error 5 ms; second successful run 429 ms |
| `@live-codes/java-wasm` (Node) | — | — | Import fails: `ReferenceError: document is not defined`; it expects a browser `Worker`, `Blob`, and `fetch` |
| `@live-codes/rust-wasm` | — | — | Not executed; package ships only a browser worker bundle with Cache Storage and a CDN toolchain fetch |

## Per-language notes

### Python — Pyodide fallback

- Real CPython compiled to WebAssembly; `loadPyodide()` worked directly from the npm package in Node and was fast to execute after startup.
- **Startup is the cost:** about 1.6 seconds here to initialize; keep a warm worker per document. A new worker after `syncTimeoutMs` will pay that cost again.
- The npm package is the core runtime (about 13 MB unpacked). Extra packages (NumPy, etc.) are separate Pyodide wheels, often fetched from the network, and C-extension packages are limited. A scratchpad can start with the standard library only.
- No threads or subprocesses, no `input()`; the existing runner already disallows stdin.
- **Why it is first:** EasyLog already owns Python instrumentation, formatting, and error handling. Pyodide only needs to replace the process transport and stdout capture, so it exercises the new worker and asset-cache layers without inventing new language semantics.
- License: MPL-2.0 (file-level copyleft). Ship the unmodified package with its license and source link; this is not legal advice, so review notices before release.

### Lua — wasmoon, with Fengari as fallback

- `wasmoon` is a real Lua 5.4 VM in WASM with a tiny package and a clean API: `new LuaFactory().createEngine()`, `lua.global.set("print", fn)`, `lua.doString(...)`. It initialized in 12 ms in Node.
- It was last published in 2023, so maintenance is slow, but it is stable, widely used, and small. `fengari` is active and widely downloaded, but is a pure-JS Lua 5.3 VM with a lower-level C-like API and a bigger codebase.
- **Still language-specific glue:** capturing `print` is easy, and the shipped adapter attributes prints to their call site through `debug.getinfo`, rewrites source for `showValues` probes, and formats tables with a cycle-safe printer. (At audit time this was expected to start console-only.)
- Lua makes a strong first new-language adapter because the runtime is fast and the language surface is small.

### C / C++ — Clang 22 compiled to WebAssembly

- `@live-codes/clang-wasm` is a genuine Clang 22 toolchain with a Node entry point (`engines.node >= 20`). It ships its assets in the package (about 29 MB packing to about 84 MB of clang, lld, memory filesystem, and sysroot) and bundles them into one API.
- API shape:
  ```js
  import { createCompiler } from "@live-codes/clang-wasm";
  const compiler = await createCompiler("cpp");
  const result = await compiler.run("int main(){ return 0; }");
  // { stdout, stderr, output, errors, exitCode, compileMs, runMs }
  ```
- Supports C (`gnu11`, `gnu17`, `gnu23`), C++ (`gnu++11` through `gnu++23`), Objective-C, and Objective-C++, plus stdin and extra compile flags.
- **Compile errors are structured:** `errors` is an array of diagnostic lines (`main.c:2:27: error: ...` plus the code frame), and `exitCode` is `null` when the program never ran. These can become real LSP diagnostics, which is valuable for EasyLog.
- **Costs:** roughly 0.4–2+ seconds per compile-and-run edit, about 84 MB resident, and success warnings are suppressed (`errors` is empty on success by design). Budget a separate compile timeout; do not charge compile time to the 5-second runtime `timeoutMs`.
- **Value probes and attribution (implemented):** the shipped adapter prepends a prelude with macros/stream helpers and inserts statement markers plus probe calls on the same source line; `#line 1` keeps diagnostics aligned, and a sentinel parser attributes `printf`/`std::cout` output to the last executed statement. (At audit time the package shipped no probes and output was expected to start console-only.)
- License: MIT package wrapping LLVM/Clang; third-party notices ship in the package. Preserve them.
- Alternatives are not close: `tinyc-web` is real TCC but LGPL and no C++; `JSCPP` and `picoc-js` are 2021 learning subsets; the BUSL-licensed TCC binding is not open source.

### Java — real `javac` + TeaVM in WebAssembly

- `@live-codes/java-wasm` bundles OpenJDK 25 `javac` and the TeaVM AOT compiler in one 7.8 MB package. It compiles source to class files, turns them into WasmGC with TeaVM, and runs the result in a worker. In headless Chrome, a first program initialized in 333 ms, compiled in 81 ms, generated in 602 ms, and ran in under 1 ms; the next run took 429 ms total, and a syntax error returned in 5 ms.
- This is a major change from the old picture: there is now a real, usable client-side Java toolchain with a small package. The class library is TeaVM's Java 21 subset (not a full JDK), and source level is Java 25. That is enough for scratchpads, collections, generics, and console programs, but not reflection-heavy or full-enterprise Java.
- **Node gap:** the package is a browser IIFE built around `document`, `Blob`, and a Web `Worker`. It imported in Node but failed on `document`. The worker file is small and only relies on `self.postMessage`, `self.onmessage`, `fetch`, and indexedDB (optional). Running it under `worker_threads` with a `self`/`postMessage` shim and a local asset URL is a contained adapter, or upstream could add a Node entry. Either way, budget this work before enabling Java.
- `@browserrun/java` contains the raw compiler assets from the same engine family with no runner. `@live-codes/java-wasm` is the better starting point. `tracejvm` is a full browser Java 23 VM but AGPL-3.0 and 50 MB; `doppiojvm` is from 2016 and too slow.
- **Console-only**, and stdout/stderr arrive as plain strings. Java error strings look like `Main.java:1: ';' expected` and can be parsed into diagnostics. For line attribution, a stack-trace-aware `PrintStream` or source preprocessor is needed; start with best-effort output placement.
- License: Apache-2.0 package, OpenJDK `javac` under GPLv2 with Classpath Exception, TeaVM under Apache-2.0. Third-party notices ship in the package.

### Rust — Miri in WebAssembly, experimental

- `@live-codes/rust-wasm` drives **Miri**, Rust's MIR interpreter, compiled to `wasm32-wasip1-threads` and run through `@bjorn3/browser_wasi_shim`. It accepts stdin, captures stdout/stderr/exit code, and wraps snippets without `fn main`, so simple `println!` scratchpads work.
- **Limits:** Miri interprets pure Rust + `std`; there is no Cargo dependency resolution, no build scripts, no proc macros, and no FFI/native libraries. That is fine for learning and small algorithms, not for "run my real crate".
- **Size:** the runtime package is 148 KB, but the toolchain package is big. `@live-codes/wasm-rustc@0.2.0` is 59.5 MB unpacked; the worker's default 0.1.0 toolchain is 215.8 MB unpacked and served as gzip files, with the project README describing about 55 MB downloaded on first use. Either way, it must be lazy-downloaded and cached, never shipped in the VSIX/WASM.
- **Node gap:** only a classic browser worker bundle is exported. The worker code is small and conceptually portable to Node `worker_threads`, with the own cache directory replacing Cache Storage. Expect a contained but real adapter.
- **License gap:** the `@live-codes/rust-wasm` package declares no license and its GitHub repository reports none; the toolchain `@live-codes/wasm-rustc` is MIT. Do not redistribute the wrapper until LiveCodes clarifies the license or replace it with an in-house wrapper around the MIT toolchain.
- Console-only; value probes are not realistic.

### Go — no drop-in runtime found

- No maintained npm/WASM package was found that compiles or interprets real Go in-process on Node. Guesses like `yaegi`, `tinygo`, `go-interpreter`, and `miri` are not npm runtime packages; some are native toolchains or unrelated names.
- `@live-codes/go2js` 0.5.3 is GopherJS: Go compiled to JavaScript and run with `eval` in the browser. It is 65 MB, last published in 2024, has browser globals baked into its usage, and is not a WASM or Node runtime. It is not recommended as an EasyLog runtime.
- **Practical answer:** add Go as a *system runtime* (`go run`, console-only) later, or wait for a maintained WASM Go compiler/interpreter with a Node-friendly API. Do not advertise bundled Go support yet.

### Ruby and PHP — possible, with tradeoffs

- **Ruby:** the official `ruby.wasm` project publishes `@ruby/wasm-wasi` (WASI loader) and per-version builds such as `@ruby/3.4-wasm-wasi` (92.7 MB unpacked), both MIT and actively published in 2026. CRuby in WASI should run in Node's WASI support, but it was not verified in this audit. The download size makes it a lazy-download-only runtime. Pure-Ruby gems can be loaded if placed in the virtual filesystem; native C-extension gems are not available.
- **PHP:** `@php-wasm/node` is a maintained Node-targeted WASM PHP runtime, but it is **GPL-2.0-or-later**. Bundling or linking it into an MIT extension creates license obligations that need legal review. Prefer detecting a system `php` binary, or skip PHP for now.

### SQL — good engines, different product problem

- Both SQLite options work in Node and are fast. `@sqlite.org/sqlite-wasm` is the official, tiny (2.4 MB) choice; `sql.js` is larger (30 MB) but has a simple synchronous API and broad adoption.
- The hard part is not execution: SQL files contain multiple statements and return tabular results, while EasyLog's current model is per-line log events. A SQL adapter needs statement splitting, mapping result tables to statement lines, and a table preview format. That is a separate UX design, not a drop-in adapter.

## Adjacent runtimes (not audited)

The same LiveCodes publisher has many more WASM compiler packages as of this audit: `@live-codes/kotlin-wasm` (0.4.1, Apache-2.0, 67.5 MB, advertises browser and Node, K2 compiler with WasmGC and JS targets), `scala-wasm`, `swift-wasm`, `dart-wasm`, `ocaml`, `nim-wasm`, `crystal-wasm`, `cobol-wasm`, `lfortran-wasm`, `fortran-wasm`, `dlang-wasm`, `pascal-wasm`, `ada-wasm`, `odin-wasm`, `janet-wasm`, `browser-haskell`, `browser-elixir`, `vb-wasm`, `blazor-wasm`, `fsharp-wasm`, `v-wasm`, and `grain-wasm`. They are not in the shortlist because they were not tested here and share the same browser-first, asset-download, and license checks; they do show that the long tail of languages is now reachable.

Also note there is no single cross-language runtime to adopt: each package has its own initialization, error shape, license, and asset model. EasyLog's adapter layer is what keeps that complexity out of the editor and UI.

## What stays shared, and what does not

**Shared by every language (written once):**

- LSP server, document sync, debounce, start/stop state, runner lifecycle, and timeouts
- Runtime download, checksum verification, caching, and worker transport
- Event schema and caps (40 events/line, 5,000 events/run)
- Preview formatting, Markdown dialog, syntax fences, copy actions, and editor adapters
- Diagnostics plumbing (red ranges, hover, Quick Fix/Copy Diagnostic)

**Per language (small adapter + runtime glue):**

- Which files it handles, skip rules, and language IDs
- How to invoke the runtime in a worker
- How to capture output, parse errors, and — where possible — attribute output to a source line
- Language-specific instrumentation and value-probe formatting (implemented for JS/TS, Python, Lua, and C/C++)
- Compile-step handling and extra settings if needed

**Compiled-language line attribution is the real glue.** External runtimes return stdout, not line-tagged events. Candidate approaches, to validate per adapter:

- **Java:** a custom `PrintStream` that records the caller line from the stack trace, if TeaVM preserves it.
- **Rust:** shadow `print!` / `println!` macros with wrappers that record `line!()` before calling the standard macro.
- **C / C++:** wrapper header/macros for `printf` and friends; `std::cout` may need a custom stream buffer or a fallback.
- **Fallback:** show the run's output at the first executable line or the top of the file until proper line attribution exists. Do not fake line numbers.

## Architecture implications

1. **Worker transport.** The implementation uses a forked Node child process with IPC rather than `worker_threads`: a synchronous WASM loop cannot be interrupted reliably by `worker.terminate()`, while the parent can always `SIGKILL` a child. The worker answers heartbeats while loading/compiling and falls silent during blocking user code, so the existing `syncTimeoutMs` watchdog applies uniformly. One worker process per document; idle workers exit after 30 seconds; `maxRunners` still applies.
2. **Capabilities on the adapter.** Add things like `runtime: "native" | "wasm-worker" | "system"`, `valueProbes: boolean`, `compileStep: boolean`, `downloadBytes?: number`. Hide or explain disabled features instead of pretending they work.
3. **Lazy, shared asset cache.** Do not ship Pyodide, Clang, Java, or Rust toolchains in the VSIX or Zed WASM. Download pinned npm tarballs (or mirrored release assets) on first use into a cache shared by both editors, for example `~/.easylog/runtimes/<name>/<version>/`. Pin versions and verify SHA-256/SRI; use a single-flight lock and atomic rename; re-check before each run.
4. **Download UX and offline mode.** First use of a language should say what is being downloaded and how large it is (in the EasyLog output channel and, where possible, a notification). If the download fails, keep other languages working and show a clear error. A future setting can disable runtime downloads for offline or locked-down machines.
5. **New timeouts.** Compilation and asset download do not count against `timeoutMs` or `syncTimeoutMs`. The shipped C/C++ transports use a fixed 30-second compile limit (separate from `timeoutMs`), and downloads use a 120-second per-package limit.
6. **Sandboxing.** WASM isolates memory, but WASI filesystem access is still capability-based. Give each WASM runtime a virtual filesystem containing only what the run needs (the source file and, if supported later, explicitly allowed project files), not the real home directory. Native system runtimes keep the current trust model.
7. **Zed policy caveat unchanged.** Lazy-downloading runtime assets moves in the direction Zed's registry guidance prefers, but the current extension still embeds its server bundles in WASM via `include_bytes!`. That separate registry issue remains; see [docs/PUBLISHING.md](PUBLISHING.md#step-0--check-zeds-publishing-prerequisites-important).

## Suggested acceptance criteria for the first new languages

- **Pyodide Python:** on a machine with no system Python, `.py` files still show captured output and errors; with system Python present, behavior is unchanged; a missing/corrupt download shows an actionable message.
- **Lua:** loop and branch output matches Lua 5.4 semantics; syntax/runtime errors carry line numbers; a `print` in a loop merges on its call line and the dialog lists all iterations.
- **C / C++:** a compile error becomes a diagnostic with a useful range and message; valid programs show stdout/stderr; a stuck program is terminated by the watchdog; a cold first run reports download progress; nothing is downloaded until a C/C++ file is opened and enabled.
- **Java:** equivalent to C/C++, with real `javac` diagnostics and TeaVM runtime errors; the Node worker adapter runs with no browser globals.
- **All:** `showValues` is visibly unavailable (or clearly console-only) for runtimes that cannot support probes; new settings, runtime docs, and third-party license notices are included; tests run without network by using a pre-populated cache fixture.

## Reproducing the checks

The audit used throwaway scripts outside the repository. In outline:

```sh
# Node tests (from a scratch directory with the packages installed)
npm install --ignore-scripts wasmoon fengari pyodide sql.js \
  @sqlite.org/sqlite-wasm @live-codes/clang-wasm
# then import each in Node 24, run a small program, and capture stdout

# Java: serve a page that loads dist/java-wasm.iife.js and calls JavaWasm.createRuntime(),
# then open it in Chrome (a worker requires http://, not file://)
npm install --ignore-scripts @live-codes/java-wasm
```

No audit dependencies were added to EasyLog's `package.json`. Before implementation, re-check the chosen package versions and licenses because this ecosystem changes quickly.
