# Language runtime audit: npm and WebAssembly

[← Back to README](../README.md)

**Audited:** 2026-12-26 (UTC), against the public npm registry and package tarballs. **Implemented:** 2026-12-27 for Python, Lua, C/C++, Java, Go, Swift, Rust, Bash, PHP, and Kotlin (see [Implementation status](#implementation-status-2026-12-27)). **Follow-up evaluations:** 2026-12-27 for C#, Dart, Swift, Java, Rust, and Go (see [Six-language follow-up](#six-language-follow-up-c-dart-swift-java-rust-go-2026-12-27)), and 2026-12-27 for Bash, PHP, Kotlin with a C#/Dart recheck (see [Bash, PHP, Kotlin, and C#/Dart recheck](#bash-php-kotlin-and-cdart-recheck-2026-12-27)).

**Environment:** Node.js 24.18.0 on macOS arm64. Java was checked in headless Google Chrome 159.0.8154.113 during the original audit; the follow-up ran all Node tests directly in Node with a local-file `fetch` shim where a package expects browser fetch. Sizes are npm `unpackedSize` (not the full installed tree with dependencies); download counts are npm weekly downloads at audit time. Timings are single runs on this machine, not benchmarks.

The question this audit answers: **can EasyLog support more languages by depending on npm packages that ship interpreters or compilers as WebAssembly, so the editor, UI, and runner logic is still written once?**

The answer is **yes, more than expected — including real C, C++, Java, and Rust toolchains in WebAssembly — but not as one uniform drop-in runtime per language.** Each language still needs a small adapter for invocation, error parsing, and line-aware output.

## Implementation status (2026-12-27)

EasyLog now ships **package-only runtimes** for every non-JavaScript language: **Python, Lua, Bash, PHP, C/C++, Java, Kotlin, Go, Swift, and Rust each run from pinned npm/WebAssembly packages**, with no system interpreter or compiler discovery. JavaScript and TypeScript keep the built-in Node.js VM runner. Runtime packages are downloaded on first use, verified with SHA-512 integrity, and cached under `~/.easylog/runtimes/` — never bundled in the extension. This keeps runtime behavior deterministic across machines and editors.

| Language | Runtime package | Value probes | Status |
| --- | --- | --- | --- |
| JavaScript / TypeScript | Node.js VM runner (built in) | yes | shipped earlier |
| Python | `pyodide@314.0.8` | yes | **implemented (package-only)** |
| Lua | `wasmoon@1.16.0` | yes | **implemented (package-only)** |
| Bash | `@everruns/bashkit-wasm@0.25.0` | — (console-only) | **implemented (package-only)** |
| PHP | `php-wasm@0.2.0` (PHP 8.4; Apache-2.0 elected) | — (console-only) | **implemented (package-only)** |
| C / C++ | `@live-codes/clang-wasm@0.3.0` | yes (C17/C++17 subset; see README) | **implemented (package-only)** |
| Java | `@live-codes/java-wasm@0.1.0` (javac + TeaVM) | — (console-only) | **implemented (package-only)** |
| Kotlin | `@live-codes/kotlin-wasm@0.4.1` (K2 + WasmGC) | — (console-only) | **implemented (package-only; needs Node 24+ host)** |
| Go | `@browserrun/go@0.1.0` + `@bjorn3/browser_wasi_shim@0.4.2` (Yaegi) | — (console-only) | **implemented (package-only)** |
| Swift | `@live-codes/swift-wasm@0.1.0` | — (console-only) | **implemented (package-only)** |
| Rust | `@live-codes/wasm-rustc@0.2.0` + `@bjorn3/browser_wasi_shim@0.4.2` (Miri) | — (console-only) | **implemented (package-only, pure Rust + std)** |
| C# | `@live-codes/blazor-wasm@0.1.1` (Blazor browser host) | — | deferred: browser-only (rechecked 2026-12-27) |
| Dart | `@live-codes/dart-wasm@0.7.0` (Web Worker + iframe) | — | deferred: browser-only (rechecked 2026-12-27) |
| Ruby | — | — | out of scope for now |

What is implemented:

- **Runtime cache** (`server/src/runtimes/`): pinned tarballs and SRI hashes in `catalog.ts`, single-flight download with checksum verification, tar.gz extraction, `runtime.json` completion marker, atomic rename, and `EASYLOG_RUNTIME_DIR` override.
- **Runtime worker** (`server/src/worker.ts`, `server/src/worker/`): a forked Node child process (not `worker_threads`) that hosts Pyodide, wasmoon, bashkit (Bash), php-wasm (PHP), Clang WASM, Java WASM, kotlin-wasm (Kotlin), Yaegi (Go), Swift WASM, and Miri (Rust). It answers `ping` during loading/compiling only, so a blocking WASM loop trips `syncTimeoutMs` and is killed with `SIGKILL` by the parent. The compile phase uses `@live-codes/clang-wasm`'s low-level toolchain so compilation stays separate from user-code execution.
- **Package runtimes**: Python runs the embedded runner script in Pyodide; the document folder and workspace are mounted read-write with NODEFS so local imports and relative reads work, top-level `await`/`asyncio` tasks are limited by `timeoutMs`, and blocking code by `syncTimeoutMs`. Lua runs the shared prelude in a fresh wasmoon Lua 5.4 engine per edit. Bash initializes bashkit from its cached Wasm bytes once and runs each edit in a fresh `Bash` instance with a `timeoutMs` deadline. PHP keeps one `PhpNode` (PHP 8.4) per worker, collects output from its `output`/`error` events, adds `<?php ` when a snippet has no opening tag, and calls `refresh()` after each run so functions/classes/globals do not leak. C/C++ compiles the instrumented source and runs it synchronously with Clang WASM and its bundled sysroot. Java evaluates the package's browser worker script behind a minimal `self` + local-file `fetch` shim, compiles each edit as `Main.java` with real `javac`, and runs it via TeaVM; Kotlin keeps one `createCompiler` instance per worker and calls `run(code, "", { fileName: "Main.kt", timeoutMs })` per edit; Go runs `yaegi.wasm` per edit in a fresh `@bjorn3/browser_wasi_shim` instance; Swift warms its toolchain during loading and keeps structured diagnostics and runtime traps; Rust decompresses Miri and its sysroot once and runs each edit in a fresh WASI instance (snippets without `fn main` are wrapped). Legacy `EASYLOG_PYTHON`, `EASYLOG_LUA`, `EASYLOG_CC`, and `EASYLOG_CXX` overrides are ignored, and there are no system-runtime transports.
- **Value probes in every supported language**: JS/TS (existing), Python (existing AST probes, now under Pyodide), Lua (`local`/assignment/expression probes rendered with a cycle-safe table printer), and C/C++ (initialized declarations, assignments, and `++`/`--`; arrays, char arrays, pointers, and streamable C++ values).
- **Line-aware C/C++ output**: the instrumenter adds line markers and probes on the same source line, the prelude ends with `#line 1` so compiler diagnostics keep original line numbers, and the output parser maps plain stdout/stderr and exit status to the last executed statement. Injected instrumentation is stripped from diagnostic code frames.
- **Console-only runtimes wired:** Bash, PHP, Java, Kotlin, Go, Swift, and Rust run from pinned packages in the existing worker and are console-only (no value probes). Each print statement's output is attributed to its own source line through lightweight source-line markers (`server/src/{bash,php,java,kotlin,go,swift,rust}-instrument.ts`), parsed by the shared marker-aware `markedLogEvents` in `server/src/console-events.ts` (PHP's tick markers come after their statement and are handled in `php-output.ts`; Bash subtracts its prelude line count from diagnostics). Diagnostics that carry a source location map to it: Bash `bash: line N:` messages and parse errors, PHP inline warnings/parse/fatal errors, Kotlin compile diagnostics, Go panics, and Rust panics. `server/src/{bash,php,java,kotlin,go,swift,rust}-output.ts` parse their diagnostics and runtime output, and `server/src/worker/file-fetch.ts` serves package assets to the Java and Swift worker scripts. C# and Dart packages still require a browser DOM (Blazor host; Web Worker plus iframe/document), so they remain deferred; Ruby remains out of scope.

The rest of this document preserves the original audit, with updates in the [Six-language follow-up](#six-language-follow-up-c-dart-swift-java-rust-go-2026-12-27), the [Bash, PHP, Kotlin, and C#/Dart recheck](#bash-php-kotlin-and-cdart-recheck-2026-12-27), and the verdict table below. Statements such as "console-only" describe what the packages offered at audit time, not the shipped feature set.

## Six-language follow-up: C#, Dart, Swift, Java, Rust, Go (2026-12-27)

**Criterion:** a package-only runtime must be an npm/WebAssembly package that runs deterministically inside the existing Node worker, with no system toolchain, no browser DOM, and no external service. All six were evaluated in throwaway scripts under Node 24.18.0 on macOS arm64; none was added to EasyLog's `package.json`.

| Language | Runtime evaluated | Package size / license | Runs in Node worker? | Observed timings | Diagnostics | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Java | `@live-codes/java-wasm@0.1.0` | 7.8 MB unpacked / Apache-2.0; bundles OpenJDK `javac` (GPLv2 + Classpath Exception) and TeaVM | **Yes**, via worker shim | Init 0.37 s; first compile+run 0.86 s (99 ms compile, 763 ms TeaVM generate, 0.8 ms run); syntax error 6 ms | Structured `javac` diagnostics in `diagnostics[]` plus plain `stderr` | **Viable — recommended first new adapter** |
| Go | `@browserrun/go@0.1.0` (Yaegi 0.16.1) + `@bjorn3/browser_wasi_shim@0.4.2` | 39.8 MB unpacked / Apache-2.0; shim MIT OR Apache-2.0 | **Yes**, with an in-house WASI runner | WASM compile once, then first run ~0.23-0.36 s; repeat runs ~50-95 ms | Syntax errors on `stderr` (exit 1); panics include `/w/main.go:line:col: panic:` plus interpreter stack | **Viable — cheap adapter, interpreter limits** |
| Swift | `@live-codes/swift-wasm@0.1.0` (Swift 6.3.3 toolchain) | 73.8 MB unpacked / MIT; toolchain Apache-2.0 with Swift Runtime Library Exception, LLVM Apache-2.0 with LLVM Exception | **Yes**, via worker shim + local `fetch`; no DOM | Warm-up 1.2-1.5 s; first compile+link+run 1.0-1.3 s; repeat runs ~0.25-0.33 s (compile 90-170 ms, link 145-220 ms, run 7-9 ms) | Structured `diagnostics[]` with file/line/column/severity/message, plus raw compiler text; runtime trap arrives as a worker `error` message | **Viable — largest download, good diagnostics** |
| Rust | `@live-codes/wasm-rustc@0.2.0` (Miri) + `@bjorn3/browser_wasi_shim@0.4.2`; in-house runner, not `@live-codes/rust-wasm` | 59.5 MB unpacked / MIT; shim MIT OR Apache-2.0 | **Yes**, with an in-house Miri/WASI runner | Compile+load ~0.7-0.9 s; first run ~0.6-0.8 s; repeat runs ~70-215 ms | Standard rustc compile errors with `--> main.rs:line:col`; panics are noisy Miri internals | **Viable with limits — pure Rust + Miri only** |
| C# | `@live-codes/blazor-wasm@0.1.1`; also inspected `csharp-wasm-runner@0.0.3-a` | 51.6 MB / MIT; 25.2 MB / MIT | **No** — both require browser DOM | n/a (browser-only) | Blazor returns structured errors in a browser | **Deferred — browser-only** |
| Dart | `@live-codes/dart-wasm@0.7.0` (DartPad SDK / DDC / analyzer) | 46.4 MB unpacked / MIT | **No** — compiler needs Web Worker + `MessageChannel`; runner needs iframe/document | n/a (browser-only) | Analyzer/DDC diagnostics in a browser | **Deferred — browser-only** |

### Java

- The `dist/worker-java.js` IIFE was evaluated in Node with `self = globalThis`, `self.location`, `self.postMessage`/`self.onmessage`, and a `fetch` wrapper that serves local files from `dist/teavm/`. Protocol: `{cmd: "init", baseUrl, persistFiles: false}` → `{type: "initialized", initMs}`, then `{cmd: "run", source, input, mainClass: "Main"}` → `{type: "result", ok, compileMs, generateMs, runMs, exitCode, stdout, stderr, diagnostics}`.
- **Measured:** init 372 ms; a `List.of` + loop program compiled in 99 ms, generated in 763 ms, ran in 0.8 ms and printed `sum=6`; a syntax error returned in 6 ms with `Main.java:3: illegal start of expression`; an out-of-bounds array access printed `before`, then returned `exitCode: 1` with `stderr: "array element access out of bounds"` after ~498 ms of generation.
- **Limits:** the worker always writes `Main.java`, so a `public class` must be named `Main`; the class library is TeaVM's Java 21 subset (not a full JDK); source level is Java 25; console-only. Runtime failures arrive as plain `stderr` strings without a line-numbered stack trace, so line attribution needs a custom `PrintStream` or best-effort placement.
- **Why first:** smallest download (7.8 MB), real `javac` diagnostics, sub-second first run, and no DOM dependency.

### Go

- `@browserrun/go@0.1.0` ships only `yaegi.wasm` (38 MB) and its license — no JavaScript wrapper. The runner is small and uses `@bjorn3/browser_wasi_shim`: compile `yaegi.wasm` once, then instantiate per run with `WASI(["yaegi", "run", "/w/main.go"], [], [stdin, stdout, stderr, PreopenDirectory("/w", { "main.go": ... })])`. `@browserrun/sandrun` contains a browser-oriented reference worker but is not required.
- **Measured:** the first run took ~0.23-0.36 s; later runs took ~50-95 ms. Verified imports (`fmt`, `sort`, `strings`, `strconv`), generics, structs, and `%+v` formatting. Example output: `{X:1 Y:2}` and `[1 2 3] HI 42`.
- **Diagnostics:** a syntax error exits 1 with `run: /w/main.go:3:28: expected operand, found '}'` on `stderr`. A runtime panic or index error exits non-zero with `/w/main.go:2:15: panic: main.main(...)` / `run: boom` followed by a long Yaegi interpreter stack trace; a program with no `main` exits 0 silently, which the adapter should detect or report.
- **Limits:** Yaegi is an interpreter (v0.16.1), so no cgo or `unsafe`, restricted stdlib and reflection coverage, and no guarantee for newer Go features or heavy goroutine/concurrency programs. It is fine for learning snippets and small algorithms, not for real modules or `go test`. Confirm the exact unsupported list before advertising Go.

### Swift

- `@live-codes/swift-wasm@0.1.0` ships two browser IIFEs (`dist/swift-wasm.iife.js` and `dist/swift-wasm.worker.iife.js`) plus the gzipped toolchain: `swift-frontend.wasm.gz` (37.2 MB), `swift-sysroot-core.tar.gz` (21.4 MB), and `wasm-ld.wasm.gz` (15.2 MB). The worker path does not need the DOM; it was evaluated in Node with `self = globalThis`, a `postMessage` bridge, and a local-file `fetch` shim.
- **Protocol exercised:** `{type: "init", baseUrl}` → `{type: "ready", capabilities: {swiftVersion: "6.3.3", toolchain: "tothambrus11/swift-toolchain-wasm", streamingCompile: true, ...}}`; `{type: "warm"}` → `{type: "warmed"}`; `{type: "run", id, files, input}` → progress messages and a final `{type: "result", result: {ok, output, error, exitCode, compileMs, linkMs, runMs, diagnostics}}`.
- **Measured:** warm-up 1.2-1.5 s; first compile+link+run 1.0-1.3 s (`compileMs` ~0.8-1.1 s, `linkMs` ~150-220 ms, `runMs` 7-8 ms); repeat runs 256-332 ms; type error 95 ms. Multi-file `files: [{filename, content}, ...]` worked (`main.swift` calling a function from `greeting.swift`), and `readLine()` consumed `input` correctly.
- **Diagnostics:** a type error produced `diagnostics: [{file: "main.swift", line: 1, column: 14, severity: "error", message: "cannot convert value of type 'String' to specified type 'Int'"}]` plus the raw compiler snippet in `error`. A runtime trap (`fatalError`) did not return a `result`: the worker sent `{type: "error", id, message: "unreachable", stack: "RuntimeError: unreachable ... wasm-function ..."}`, which the adapter must translate into a runtime error.
- **Limits:** largest download of the viable four (73.8 MB compressed, plus in-memory decompression). Tested programs use the Swift core sysroot; Foundation/AppKit are not available in this core toolchain. Console-only; no value probes are provided.

### Rust

- The previously unlicensed `@live-codes/rust-wasm@0.3.0` wrapper is not needed. The MIT `@live-codes/wasm-rustc@0.2.0` package ships `bin/miri.opt.1718474653.wasm.gz` and 27 gzipped sysroot `.rlib`/`.so` files. A ~100-line in-house runner (similar to the wrapper's Miri logic) decompresses them, calls `WebAssembly.compile` once, maps the sysroot into a WASI `PreopenDirectory`, and runs Miri with `--sysroot /sysroot main.rs --target x86_64-unknown-linux-gnu --edition 2021 ... --color=never`.
- **Measured:** compiling `miri.wasm` took ~250 ms and loading all 27 sysroot libraries ~0.70 s; the first run took ~0.6-0.8 s and later runs ~70-215 ms. Only `wasi_snapshot_preview1` is imported. Snippets without `fn main` are wrapped automatically and work (`println!("snippet {}", 1 + 2)` printed `snippet 3`); stdin works (`10\n20\n30\n` summed to `total = 60`).
- **Diagnostics:** compile errors are standard rustc output with `--> main.rs:line:col` (for example `error[E0308]: mismatched types`, `error[E0425]: cannot find function ...`), easy to parse.
- **Panic problem:** a panic prints the normal `thread 'main' panicked at main.rs:...` message and then Miri tries to unwind and emits ~48 lines containing internal build paths (`/home/lyon/Dev/Rust/...`) and `unsupported Miri functionality: can't call foreign function _Unwind_RaiseException`, ending with `exitCode: 101` and a WASM `unreachable` trap. The adapter should extract the user message and source location and drop the internal tail (or test a panic-abort configuration).
- **Limits:** Miri interprets pure Rust plus `std`; no Cargo dependency resolution, build scripts, proc macros, FFI/native libraries, or real crates. Unsafe/FFI-heavy and concurrency code is limited or rejected. It is suitable for learning and small algorithms, not full crates. Value probes are not realistic; console-only. Interactive line attribution would rely on standard output plus best-effort placement.

### C#

- `@live-codes/blazor-wasm@0.1.1` (51.6 MB unpacked, MIT) is a Blazor WebAssembly host with Roslyn and Razor. Its loader (`blazor-wasm.js`) expects a page container (`<div id="blazor-app">` or a supplied `root`), `document`, and the `_framework` runtime with `refs.zip`/`razor.zip`; console programs work, but only inside that Blazor host (C# ~0.2 s after initialization, Razor first compile 4-5 s; ~16.4 MB brotli on first run). No Node entry point or Node API is documented.
- The alternative `csharp-wasm-runner@0.0.3-a` (25.2 MB unpacked, MIT, npm metadata last modified 2025-07-27) ships ESM/UMD/CJS builds and a Mono WASM runtime with `Console.ReadLine()` support, but its source calls `window.config`, `window.location`, `document.querySelector`, `document.createElement('script')`, and `document.head.appendChild` to load the runtime scripts. It is browser-only and stale; it was inspected, not executed.
- **Verdict:** no Node-portable C# package found. Defer unless EasyLog adds a browser-based runner, which would break the current Node-worker architecture.

### Dart

- `@live-codes/dart-wasm@0.7.0` (46.4 MB unpacked, MIT) wraps the DartPad SDK (DDC compiler, analyzer, and a subset of `pub`) behind a promise API. It declares `engines.node >=20` for tooling, but the runtime is browser-based.
- Importing the package in Node succeeds, but calling `createCompiler()`, `createRunner()`, or `createDartpad()` immediately throws `ReferenceError: self is not defined`. Source inspection confirms why: the compiler half starts a Web Worker from a blob with `new Worker` and uses `MessageChannel`; the runner half creates an iframe with `document.createElement('iframe')` and injects `sandbox.js`; `loadRuntime()` throws `dart-wasm: loadRuntime needs a document` without a document. Only the compile half is DOM-free, and even that still requires a Web Worker environment.
- **Verdict:** browser-only today. Defer; revisit if the package gains a Node/worker-thread runner or a WASI Dart toolchain becomes available.

### Recommendation

1. **Java** — wire first: smallest download, real `javac` diagnostics, verified Node worker shim, sub-second run.
2. **Go** — wire second: 39.8 MB package, tiny in-house WASI runner, fast warm runs; document Yaegi's interpreter limits clearly.
3. **Swift** — wire third: structured diagnostics, multi-file, stdin, and warm runs around 0.3 s; 73.8 MB download makes it a lazy-download-only runtime.
4. **Rust** — wire fourth: MIT toolchain plus in-house runner is clean, but pure Rust/Miri limits, noisy panics, and a ~0.7-0.9 s cold load make it the most constrained of the four.
5. **C# and Dart** — deferred as browser-only; do not add browser or external-service dependencies to the Node-worker architecture for them.

## Bash, PHP, Kotlin, and C#/Dart recheck (2026-12-27)

**Criterion:** same as the six-language follow-up — a package-only runtime must be an npm/WebAssembly package that runs deterministically inside the existing Node worker, with no system toolchain, no browser DOM, and no external service. All probes were run in Node 24.18.0 on macOS arm64 from unpacked package tarballs; nothing was added to EasyLog's `package.json` for rejected candidates.

| Language | Runtime evaluated | Package size / license | Runs in Node worker? | Observed timings | Diagnostics | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Bash | `@everruns/bashkit-wasm@0.25.0` | 21.9 MB unpacked / ~21 MB cache; 8.7 MB tarball download; MIT; no deps | **Yes**, `initBashkit(wasmBytes)` once, fresh `new Bash({ timeoutMs })` per run | Init < 100 ms; first run ~70 ms; warm runs < 20 ms | Syntax errors thrown as `parse error at line L, column C: ...`; runtime `bash: line N: message` on stderr; `set -e` exits 1 with empty stderr | **Adopted — console-only Bash runtime** |
| PHP | `php-wasm@0.2.0` (`PhpNode`, PHP 8.4) | 94.7 MB unpacked / 23.0 MB tarball download; dual `(Apache-2.0 OR GPL-2.0-only)` — EasyLog elects **Apache-2.0**; no deps | **Yes**, one `PhpNode` per worker, `await binary` once, `refresh()` after every run | Init ~0.6 s; runs ~10–20 ms; `refresh()` ~10 ms | Inline `Warning:`/`Deprecated:`/`Parse error:`/`Fatal error:` text on the `output` listener, with `php-wasm run script on line N`; `php://stderr`/`error_log()` on the `error` listener; `run()` returns 2 for parse/fatal errors | **Adopted — console-only PHP runtime** |
| Kotlin | `@live-codes/kotlin-wasm@0.4.1` | 67.5 MB npm unpacked / ~71 MB server response; 70.3 MB tarball download; Apache-2.0; no deps | **Yes**, `createCompiler()` once per worker, `run()` returns structured result | Compiler create ~2.8 s; first run ~5 s; warm runs ~3.8–4.0 s; warm compile error ~250–300 ms | `errors[]` as `Main.kt:LINE:COL: error: message` (`exitCode: null`); runtime exceptions carry full Wasm stack, first line kept; own `timeoutMs` stops runaway programs | **Adopted — console-only Kotlin runtime (Node 24+ host)** |
| C# | `@live-codes/blazor-wasm@0.1.1` (recheck) | 51.6 MB unpacked; needs a Blazor document host | **No** | — | — | **Deferred — unchanged** |
| C# | `csharp-wasm-runner@0.0.3-a` (recheck) | small runner; expects a browser page | **No** — uses `window.config`/`window.location` and `document.createElement`/`head`/`querySelector` | — | — | **Rejected — browser-only** |
| Dart | `@live-codes/dart-wasm@0.7.0` (recheck) | 46.4 MB unpacked; MIT | **No** — `createCompiler` throws `ReferenceError: self is not defined`; compiler uses `new Worker(blobUrl)`/`MessageChannel`, runner needs `document` and an iframe | — | — | **Deferred — unchanged** |

**Notes and limits:**

- **Bash (`@everruns/bashkit-wasm`):** a real Bash interpreter in WebAssembly with an in-memory virtual filesystem mounted at `/home/user` and bashkit's built-in utilities (`grep`, `sed`, `awk`, `jq`, `find`, ...); there is no host filesystem, network, real subprocess, or stdin access. Arrays, functions, loops, pipelines, heredocs, `[[ ]]`, and parameter expansion work. `BashOptions.timeoutMs` is a cooperative wall-clock deadline for yielding commands (`sleep 10` with 500 ms fails with `resource limit exceeded: execution timeout (500ms)`); a CPU spin (`while true; do :; done`) hits the 10,000-command limit in ~64 ms with `resource limit exceeded: maximum command count exceeded (10000)`; blocking loops without a yield are covered by the parent `syncTimeoutMs` watchdog. Parse errors are thrown before execution; some parse errors surface on stderr at runtime with exit status 2. Rejected alternatives: `@capsule-run/bash-wasm@0.2.0` needs additional packages and setup, and `@ai-ecoverse/wasm-bash@5.3.0-30` is GPL-3.0-or-later (incompatible with EasyLog's MIT license).
- **PHP (`php-wasm`):** Apache-2.0 is elected from the dual `(Apache-2.0 OR GPL-2.0-only)` license; the package ships both `LICENSE` (Apache 2.0) and `LICENSE-GPL`. `PhpNode` emits output through `output` and `error` listeners; one instance is reused per worker and `refresh()` resets functions, classes, and globals between edits. Snippets without `<?php`/`<?=` get `<?php ` prepended without shifting line numbers (`<?= ... ?>` works as-is). `run()` returns a `pib_run` status rather than the script's `exit(N)` code: `exit(3)`, `die(...)`, `exit(0)`, and `return 7` all return 0, so exit codes are not surfaced (documented limitation). Fatal and parse errors return 2. `STDIN` is undefined and interactive stdin is unavailable. An infinite loop blocks synchronously and is stopped by the parent `syncTimeoutMs` watchdog. The earlier audit's `@php-wasm/node` verdict (GPL-2.0-or-later) is superseded by this dual-licensed package and the Apache-2.0 election.
- **Kotlin (`@live-codes/kotlin-wasm`):** compiles `Main.kt` with the K2 compiler to WasmGC and runs it in-process; `createCompiler()` is reused per worker. Compile errors are structured as `Main.kt:LINE:COL: error: message` (possibly several, with `exitCode: null` and empty `stderr`); runtime failures put the exception and Wasm stack in `errors[0]` and mirror it on `stderr` with `exitCode: 1`; `timeoutMs` failures report `Program did not finish within N s.` and preserve stdout. A file without `fun main()` otherwise compiles and exits 0 silently, so the parser reports `Kotlin programs need a fun main() entry point`. `kotlin.system.exitProcess` (and `kotlin.system.*`) is unavailable in this target, so exit codes are not supported; stdin is not offered. The compiler image requires WasmGC and Wasm exception handling: Node 24+ works out of the box; Node 22–23 needs `--experimental-wasm-exnref`. Because the package compiles and runs in a single call, the backend stays in the `compiling` heartbeat phase for the whole call and relies on the package's own `timeoutMs` program limit rather than the parent `syncTimeoutMs` watchdog. Console-only.
- **C# and Dart (recheck):** no new Node-portable package was found. C# remains on `@live-codes/blazor-wasm@0.1.1` (Blazor browser host); `csharp-wasm-runner@0.0.3-a` reads `window.config`/`window.location` and creates DOM elements, so it cannot run in the Node worker. Dart remains on `@live-codes/dart-wasm@0.7.0`, whose compiler spawns a Web Worker from a blob and whose runner needs a `document` iframe. Both stay deferred.

## Verdict at a glance

| Language | Verdict | Recommended runtime | npm unpacked size | Works in Node today? |
| --- | --- | --- | --- | --- |
| JavaScript / TypeScript | Already supported natively | Node.js VM runner | bundled | Yes |
| Python | **Strong** → adopted as the sole Python runtime | `pyodide` | 13.2 MB | **Yes, tested** |
| Lua | **Strong** → adopted as the sole Lua runtime | `wasmoon` | 0.4 MB | **Yes, tested** |
| Bash | **Good** → adopted for Bash, console-only, sandboxed in-memory VFS | `@everruns/bashkit-wasm` | 21.9 MB | **Yes, implemented** |
| PHP | **Good** → adopted for PHP, console-only, Apache-2.0 elected | `php-wasm` (PHP 8.4) | 94.7 MB | **Yes, implemented** |
| C / C++ | **Good** → adopted as the sole C/C++ runtime | `@live-codes/clang-wasm` | 28.6 MB (about 84 MB expanded) | **Yes, tested** |
| Java | **Good** → adopted for Java, console-only | `@live-codes/java-wasm` | 7.8 MB | **Yes, implemented** |
| Kotlin | **Good** → adopted for Kotlin, console-only, Node 24+ host | `@live-codes/kotlin-wasm` | 67.5 MB | **Yes, implemented** |
| Go | **Good for scratchpads** → adopted for Go, console-only, Yaegi interpreter limits | `@browserrun/go` + `@bjorn3/browser_wasi_shim` | 39.8 MB | **Yes, implemented** |
| Swift | **Good** → adopted for Swift, console-only | `@live-codes/swift-wasm` | 73.8 MB | **Yes, implemented** |
| Rust | **Experimental** → adopted for Rust, console-only, pure Rust + std | `@live-codes/wasm-rustc` + `@bjorn3/browser_wasi_shim` | 59.5 MB | **Yes, implemented** |
| C# | Browser-only today; no Node/WASI package found | `@live-codes/blazor-wasm` (or stale `csharp-wasm-runner`) | 51.6 MB (or 25.2 MB) | No — needs DOM/Blazor host |
| Dart | Browser-only today; compiler needs Web Worker, runner needs iframe | `@live-codes/dart-wasm` | 46.4 MB | No — needs Web Worker + DOM |
| Ruby | Possible later; very large download | `@ruby/wasm-wasi` + `@ruby/3.4-wasm-wasi` | 0.5 MB + 92.7 MB | Official WASI build; not tested here |
| PHP | Superseded → adopted for PHP, console-only | `php-wasm@0.2.0` (replaces `@php-wasm/node`, which was GPL-2.0-or-later) | 94.7 MB | **Yes, implemented** (Apache-2.0 elected) |

### Recommended rollout order

1. **Foundation** — done: package runtime worker transport, runtime catalog, and checksum-verified shared cache.
2. **Python via Pyodide** — done: the sole Python runtime, with local-module mounts, top-level `await`, `timeoutMs`, and value probes.
3. **Lua via wasmoon** — done: the sole Lua runtime, with value probes and line-aware output.
4. **C / C++ via `@live-codes/clang-wasm`** — done: the sole C/C++ runtime, with compile diagnostics and value probes.
5. **Java via `@live-codes/java-wasm`** — done: real Java source compiled by `javac` and run through TeaVM's WasmGC subset; console-only.
6. **Go via `@browserrun/go` + WASI shim** — done: Yaegi interpreter runner; console-only, interpreter limits apply.
7. **Swift via `@live-codes/swift-wasm`** — done: structured diagnostics and runtime traps; console-only, 73.8 MB lazy download.
8. **Rust via `@live-codes/wasm-rustc` + WASI shim** — done: MIT toolchain with in-house Miri runner; console-only, pure Rust + `std` only, panic tail cleaned.
9. **Bash via `@everruns/bashkit-wasm`** — done: MIT sandboxed interpreter; console-only, in-memory VFS, no host filesystem/network/stdin.
10. **PHP via `php-wasm@0.2.0`** — done: PHP 8.4 with Apache-2.0 elected from the dual license; console-only, no exit status/STDIN.
11. **Kotlin via `@live-codes/kotlin-wasm`** — done: K2 compiler + WasmGC runtime; console-only, requires `fun main()`, Node 24+ host.
12. **C# and Dart** — deferred: current packages are browser-only (Blazor host; Web Worker plus iframe/document), rechecked 2026-12-27.
13. **Ruby** — not planned for now: official WASI builds exist but were not evaluated or wired; system-runtime adapters were dropped when EasyLog moved to package-only runtimes.

## Full package scorecard (original audit)

> Rows below reflect the 2026-12-26 audit. For updated results on Java, Go, Swift, Rust, C#, and Dart, see the [Six-language follow-up](#six-language-follow-up-c-dart-swift-java-rust-go-2026-12-27); for Bash, PHP, Kotlin, and the C#/Dart recheck, see [Bash, PHP, Kotlin, and C#/Dart recheck](#bash-php-kotlin-and-cdart-recheck-2026-12-27).

| Package | Version | Published | License | Unpacked | Weekly downloads | Local check | Verdict |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `pyodide` | 314.0.8 | 2026-11-13 | MPL-2.0 | 13.2 MB | 1,221,034 | Node: ran, stdout captured | Adopt as the sole Python runtime |
| `wasmoon` | 1.16.0 | 2023-12-08 | MIT | 0.4 MB | 262,805 | Node: init 12 ms, run 4 ms | Adopt as the sole Lua runtime |
| `fengari` | 0.1.5 | 2025-12-26 | MIT | 1.6 MB | 3,040,180 | Node: ran, stdout captured | Alternative; not used |
| `@live-codes/clang-wasm` | 0.3.0 | 2026-09-23 | MIT | 28.6 MB | 2,612 | Node: init 424 ms, C run 829 ms, C++ 2.16 s, error 27 ms | **Adopt as the sole C/C++ runtime** |
| `@live-codes/java-wasm` | 0.1.0 | 2026-10-20 | Apache-2.0; bundles OpenJDK `javac` (GPLv2 + Classpath Exception) and TeaVM | 7.8 MB | 2,273 | Chrome: init 333 ms, first run 693 ms, second 429 ms, error 5 ms; Node: worker shim works | **Recommended next adapter** |
| `@project516/java-web` | 0.1.3 | — | AGPL-3.0-only | 143 MB unpacked | — | Node 24: compiled and ran a class in ~315 ms | Reject: AGPL and heavy; requires Node >=23.6 |
| `@browserrun/java` | 0.1.0 | 2026-10-28 | Apache-2.0 AND GPL-2.0-only WITH Classpath-exception-2.0 | 6.4 MB | 561 | Not tested | Raw compiler assets only; lower-level than `java-wasm` |
| `@tracecode/tracejvm` | 0.4.1 | 2026-08-10 | AGPL-3.0-only | 50.4 MB | 166 | Metadata inspected | Avoid: AGPL, heavy, browser-origin architecture |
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

## Test results (original audit)

Small programs with loops and captured stdout were used. Times are single-run observations, not benchmarks.

| Runtime | Init | Program run | Notes |
| --- | ---: | ---: | --- |
| `wasmoon` (Lua 5.4) | 12 ms | 4 ms | Recursive `fib` + loop; overrode global `print` and captured each call |
| `fengari` (Lua 5.3, pure JS) | — | — | `luaL_dostring` returned `LUA_OK`; printed output captured through Lua-side print wrapper |
| `pyodide` | 1,610 ms | 4 ms | Python function + loop + `print`; captured stdout with `setStdout({ batched })`; a later call returned a Python integer to JS |
| `@live-codes/clang-wasm` (C) | 424 ms | 829 ms | `compileMs` 820, `runMs` 8; loop with three `printf` lines; syntax error returned structured diagnostics in 27 ms |
| `@live-codes/clang-wasm` (C++) | — | 2,157 ms | Includes acquiring the C++ compiler; `std::vector` + iostream output correct |
| `@live-codes/java-wasm` (Chrome 159) | 333 ms | 693 ms | Java 25 source; `compileMs` 81, `generateMs` 602, `runMs` 0.7; syntax error 5 ms; second successful run 429 ms |
| `@live-codes/java-wasm` (Node shim) | 367 ms | 788 ms | Evaluated `dist/worker-java.js` with `self`/`document`/`Blob`/`Worker`/`fetch` shims; valid program printed `Hello 42`, syntax error took 6 ms with structured `javac` diagnostics |
| `@project516/java-web` (Node 24.18) | — | ~315 ms | Compiled `Hello.java` with bundled `javac`, then ran it with bundled JVM; 143 MB unpacked, AGPL-3.0-only, Node >=23.6 |
| `@live-codes/rust-wasm` | — | — | Not executed; package ships only a browser worker bundle with Cache Storage and a CDN toolchain fetch |

## Per-language notes

### Python — Pyodide runtime

- Real CPython compiled to WebAssembly; `loadPyodide()` worked directly from the npm package in Node and was fast to execute after startup.
- **Startup is the cost:** about 1.6 seconds here to initialize; keep a warm worker per document. A new worker after `syncTimeoutMs` will pay that cost again.
- The npm package is the core runtime (about 13 MB unpacked). Extra packages (NumPy, etc.) are separate Pyodide wheels, often fetched from the network, and C-extension packages are limited. A scratchpad can start with the standard library only.
- No threads or subprocesses, no `input()`; the existing runner already disallows stdin.
- **Why it fits:** EasyLog already owns Python instrumentation, formatting, and error handling. Pyodide replaced the process transport and stdout capture; the worker mounts the document folder and workspace through NODEFS and runs the same runner script. It is now the sole Python runtime.
- License: MPL-2.0 (file-level copyleft). Ship the unmodified package with its license and source link; this is not legal advice, so review notices before release.

### Lua — wasmoon

- `wasmoon` is a real Lua 5.4 VM in WASM with a tiny package and a clean API: `new LuaFactory().createEngine()`, `lua.global.set("print", fn)`, `lua.doString(...)`. It initialized in 12 ms in Node.
- It was last published in 2023, so maintenance is slow, but it is stable, widely used, and small. `fengari` was evaluated as an alternative, but it is a pure-JS Lua 5.3 VM with a lower-level C-like API; wasmoon is the sole Lua runtime.
- **Still language-specific glue:** capturing `print` is easy, and the shipped adapter attributes prints to their call site through `debug.getinfo`, rewrites source for `showValues` probes, and formats tables with a cycle-safe printer. (At audit time this was expected to start console-only.)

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
- **Node shim (verified later):** the package is a browser IIFE built around `document`, `Blob`, and a Web `Worker`. Evaluating `dist/worker-java.js` in Node with `self = globalThis`, `self.location`, `self.postMessage`, `self.onmessage`, and a `fetch` wrapper that serves local files works: init took 367 ms, a valid compile+run took 788 ms (`Hello 42`), and a syntax error took 6 ms with structured `javac` diagnostics. The worker expects `baseUrl` to point at `dist/teavm/`, sends `{cmd:"init", baseUrl, persistFiles:false}` then `{cmd:"run", source, input, mainClass}`, and always writes `Main.java`, so a `public class` must be named `Main`. It is now wired into EasyLog's package runtime worker (console-only).
- `@browserrun/java` contains the raw compiler assets from the same engine family with no runner; `@live-codes/java-wasm` is the better starting point. Later alternatives tested: `@project516/java-web@0.1.3` genuinely runs `javac` + a JVM under Node 24, but is AGPL-3.0-only, 143 MB unpacked, and requires Node >=23.6; `@tracecode/tracejvm@0.4.1` is AGPL-3.0-only, 52.9 MB unpacked, depends on `effect` and `tar-stream`, and expects a browser-style static origin. `doppiojvm` is from 2016 and too slow.
- **Console-only**, and stdout/stderr arrive as plain strings. Java error strings look like `Main.java:1: ';' expected` and can be parsed into diagnostics. For line attribution, a stack-trace-aware `PrintStream` or source preprocessor is needed; start with best-effort output placement.
- License: Apache-2.0 package, OpenJDK `javac` under GPLv2 with Classpath Exception, TeaVM under Apache-2.0. Third-party notices ship in the package.
- **Follow-up (2026-12-27):** the Node shim was re-verified (init 372 ms, first run 0.86 s, syntax error 6 ms). The `Main.java` naming limit and plain-string runtime errors are confirmed; see the Java section of the Six-language follow-up above for details.

### Rust — Miri in WebAssembly, experimental (original audit; superseded by follow-up)

- `@live-codes/rust-wasm` drives **Miri**, Rust's MIR interpreter, compiled to `wasm32-wasip1-threads` and run through `@bjorn3/browser_wasi_shim`. It accepts stdin, captures stdout/stderr/exit code, and wraps snippets without `fn main`, so simple `println!` scratchpads work.
- **Limits:** Miri interprets pure Rust + `std`; there is no Cargo dependency resolution, no build scripts, no proc macros, and no FFI/native libraries. That is fine for learning and small algorithms, not for "run my real crate".
- **Size:** the runtime package is 148 KB, but the toolchain package is big. `@live-codes/wasm-rustc@0.2.0` is 59.5 MB unpacked; the worker's default 0.1.0 toolchain is 215.8 MB unpacked and served as gzip files, with the project README describing about 55 MB downloaded on first use. Either way, it must be lazy-downloaded and cached, never shipped in the VSIX/WASM.
- **Node gap:** only a classic browser worker bundle is exported. The worker code is small and conceptually portable to Node `worker_threads`, with the own cache directory replacing Cache Storage. Expect a contained but real adapter.
- **License gap:** the `@live-codes/rust-wasm` package declares no license and its GitHub repository reports none; the toolchain `@live-codes/wasm-rustc` is MIT. Do not redistribute the wrapper until LiveCodes clarifies the license or replace it with an in-house wrapper around the MIT toolchain.
- Console-only; value probes are not realistic.
- **Follow-up (2026-12-27):** the MIT `@live-codes/wasm-rustc@0.2.0` toolchain now runs under an in-house Node Miri/WASI runner; the unlicensed wrapper is not needed. See the Rust section of the Six-language follow-up above for timings, panic behavior, and limits.

### Go — original audit: no drop-in runtime found (superseded by follow-up)

- No maintained npm/WASM package was found that compiles or interprets real Go in-process on Node. Guesses like `yaegi`, `tinygo`, `go-interpreter`, and `miri` are not npm runtime packages; some are native toolchains or unrelated names.
- `@live-codes/go2js` 0.5.3 is GopherJS: Go compiled to JavaScript and run with `eval` in the browser. It is 65 MB, last published in 2024, has browser globals baked into its usage, and is not a WASM or Node runtime. It is not recommended as an EasyLog runtime.
- **Practical answer at original audit time:** do not advertise Go support yet. System-runtime adapters were dropped when EasyLog moved to package-only runtimes.
- **Follow-up (2026-12-27):** `@browserrun/go@0.1.0` (Yaegi v0.16.1 compiled to `wasip1/wasm`) runs in Node through `@bjorn3/browser_wasi_shim` with a small in-house runner. See the Go section of the Six-language follow-up above for timings, diagnostics, and interpreter limits. It runs in EasyLog's package runtime worker.

### Ruby and PHP — possible, with tradeoffs (PHP superseded 2026-12-27)

- **Ruby:** the official `ruby.wasm` project publishes `@ruby/wasm-wasi` (WASI loader) and per-version builds such as `@ruby/3.4-wasm-wasi` (92.7 MB unpacked), both MIT and actively published in 2026. CRuby in WASI should run in Node's WASI support, but it was not verified in this audit. The download size makes it a lazy-download-only runtime. Pure-Ruby gems can be loaded if placed in the virtual filesystem; native C-extension gems are not available.
- **PHP:** `@php-wasm/node` is a maintained Node-targeted WASM PHP runtime, but it is **GPL-2.0-or-later**. Bundling or linking it into an MIT extension creates license obligations that need legal review. EasyLog's package-only model skips PHP for now. *(Superseded 2026-12-27: `php-wasm@0.2.0` is dual `(Apache-2.0 OR GPL-2.0-only)`; EasyLog elects Apache-2.0 and ships PHP as a console-only package runtime. See [Bash, PHP, Kotlin, and C#/Dart recheck](#bash-php-kotlin-and-cdart-recheck-2026-12-27).)*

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
- **Best-effort placement:** show the run's output at the first executable line or the top of the file until proper line attribution exists. Do not fake line numbers.

## Architecture implications

1. **Worker transport.** The implementation uses a forked Node child process with IPC rather than `worker_threads`: a synchronous WASM loop cannot be interrupted reliably by `worker.terminate()`, while the parent can always `SIGKILL` a child. The worker answers heartbeats while loading/compiling and falls silent during blocking user code, so the existing `syncTimeoutMs` watchdog applies uniformly. One worker process per document; idle workers exit after 30 seconds; `maxRunners` still applies.
2. **Capabilities on the adapter.** Add things like `runtime: "node-vm" | "wasm-worker"`, `valueProbes: boolean`, `compileStep: boolean`, `downloadBytes?: number`. Hide or explain disabled features instead of pretending they work.
3. **Lazy, shared asset cache.** Do not ship Pyodide, Clang, Java, or Rust toolchains in the VSIX or Zed WASM. Download pinned npm tarballs (or mirrored release assets) on first use into a cache shared by both editors, for example `~/.easylog/runtimes/<name>/<version>/`. Pin versions and verify SHA-256/SRI; use a single-flight lock and atomic rename; re-check before each run.
4. **Download UX and offline mode.** First use of a language should say what is being downloaded and how large it is (in the EasyLog output channel and, where possible, a notification). If the download fails, keep other languages working and show a clear error. A future setting can disable runtime downloads for offline or locked-down machines.
5. **New timeouts.** Compilation and asset download do not count against `timeoutMs` or `syncTimeoutMs`. `timeoutMs` is enforced inside Python's async loop; downloads use a 10-minute per-package limit, and blocking code in every package runtime trips `syncTimeoutMs`.
6. **Sandboxing.** WASM isolates memory, but the shipped Pyodide runtime mounts the document folder and workspace read-write via NODEFS so local Python imports work. That is intentional and means WASM isolation should not be treated as a file-access security boundary. JS/TS keep the Node VM with project access.
7. **Zed policy caveat unchanged.** Lazy-downloading runtime assets moves in the direction Zed's registry guidance prefers, but the current extension still embeds its server bundles in WASM via `include_bytes!`. That separate registry issue remains; see [docs/PUBLISHING.md](PUBLISHING.md#step-0--check-zeds-publishing-prerequisites-important).

## Acceptance criteria for package runtimes

- **Pyodide Python:** on a machine with no system Python, `.py` files show captured output, errors, top-level `await`, and value probes; local module imports and relative reads work through NODEFS; a missing/corrupt download shows an actionable message.
- **Lua (wasmoon):** loop and branch output matches Lua 5.4 semantics; syntax/runtime errors carry line numbers; a `print` in a loop merges on its call line and the dialog lists all iterations.
- **C / C++ (Clang WASM):** a compile error becomes a diagnostic with a useful range and message; valid programs show stdout/stderr; a stuck program is terminated by the watchdog; a cold first run reports download progress; nothing is downloaded until a C/C++ file is opened and enabled.
- **Java:** equivalent to C/C++ console output, with real `javac` diagnostics and TeaVM runtime errors; the worker shim runs with no browser globals.
- **All:** `showValues` is clearly supported or unavailable per runtime; new settings, runtime docs, and third-party license notices are included; tests run without network by using a pre-populated cache fixture and skip cleanly when it is absent.

## Reproducing the checks

The audit used throwaway scripts outside the repository. In outline:

```sh
# Node tests (from a scratch directory with the packages installed)
npm install --ignore-scripts wasmoon fengari pyodide @live-codes/clang-wasm
# then import each in Node 24, run a small program, and capture stdout

# Java: serve a page that loads dist/java-wasm.iife.js and calls JavaWasm.createRuntime(),
# then open it in Chrome (a worker requires http://, not file://);
# the Node shim test evaluates dist/worker-java.js with DOM/Worker/fetch globals instead
npm install --ignore-scripts @live-codes/java-wasm
# Alternative evaluated in Node 24.18 (requires Node >=23.6; AGPL-3.0-only):
npm install --ignore-scripts @project516/java-web
```

No audit dependencies were added to EasyLog's `package.json`. Before implementation, re-check the chosen package versions and licenses because this ecosystem changes quickly.
