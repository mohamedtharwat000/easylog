import test from "node:test";
import assert from "node:assert/strict";

import { goEvents, hasMain } from "../src/go-output";
import { javaEvents } from "../src/java-output";
import { rustEvents } from "../src/rust-output";
import { swiftEvents, swiftTrapEvents } from "../src/swift-output";
import type { RunnerEvent } from "../src/event-limiter";

function summary(events: RunnerEvent[]): Array<[string, number, string]> {
  return events.map((event) => [event.kind, event.line, event.preview]);
}

test("Java: stdout logs, javac diagnostics, runtime traps, and TeaVM errors become events", () => {
  assert.deepEqual(
    summary(javaEvents({ ok: true, exitCode: 0, stdout: "sum = 15\ncount = 3\n", stderr: "", diagnostics: [] })),
    [
      ["log", 0, "sum = 15"],
      ["log", 0, "count = 3"],
    ],
  );

  const compile = javaEvents({
    ok: false,
    exitCode: 1,
    stdout: "",
    stderr: "Main.java:3: illegal start of expression",
    diagnostics: [
      {
        severity: "error",
        fileName: "Main.java",
        lineNumber: 3,
        message: "illegal start of expression",
      },
    ],
  });
  assert.deepEqual(summary(compile), [["error", 2, "error: illegal start of expression"]]);

  const runtime = javaEvents({
    ok: false,
    exitCode: 1,
    stdout: "before\n",
    stderr: "array element access out of bounds",
    diagnostics: [],
  });
  assert.deepEqual(summary(runtime), [
    ["log", 0, "before"],
    ["error", 0, "array element access out of bounds"],
  ]);
  assert.match(runtime[1].text, /exit code 1/);
  assert.ok(runtime[1].endColumn && runtime[1].endColumn > 1, "errors underline their line");

  const trapped = javaEvents({
    ok: false,
    exitCode: 1,
    error: "divide by zero\nRuntimeError: divide by zero\n    at wasm://wasm/014d3c3e:wasm-function[4671]",
  });
  assert.deepEqual(summary(trapped), [["error", 0, "divide by zero"]]);
  assert.equal(trapped[0].text, "divide by zero", "internal TeaVM/JS stack is dropped");
});

test("Go: compile errors, panics, os.Exit, stderr, and missing main", () => {
  assert.deepEqual(summary(goEvents({ stdout: "hello\n", stderr: "", exitCode: 0 })), [
    ["log", 0, "hello"],
  ]);

  const compile = goEvents({
    stderr: "run: /w/main.go:3:28: expected operand, found '}'\n",
    exitCode: 1,
  });
  assert.deepEqual(summary(compile), [["error", 2, "expected operand, found '}'"]]);
  assert.equal(compile[0].column, 27);
  assert.match(compile[0].text, /main\.go:3:28/);

  const panic = goEvents({
    stdout: "before\n",
    stderr: [
      "/w/main.go:6:2: panic: main.main(...)",
      "run: boom",
      "goroutine 1 [running]:",
      "runtime/debug.Stack()",
      "\tgithub.com/traefik/yaegi/interp.(*Interpreter).Execute.func1()",
    ].join("\n"),
    exitCode: 1,
  });
  assert.deepEqual(summary(panic), [
    ["log", 0, "before"],
    ["error", 5, "panic: boom"],
  ]);
  assert.equal(panic[1].column, 1);
  assert.doesNotMatch(panic[1].text, /goroutine|yaegi/, "interpreter stack is dropped");

  const osExit = goEvents({
    stderr: ["/w/main.go:3:15: panic: main.main(...)", "run: os.Exit(3)", "goroutine 1 [running]:"].join("\n"),
    exitCode: 1,
  });
  assert.deepEqual(summary(osExit), [["error", 2, "Program exited with code 3"]]);

  assert.deepEqual(
    goEvents({
      stderr: ["/w/main.go:3:15: panic: main.main(...)", "run: os.Exit(0)", "goroutine 1 [running]:"].join("\n"),
      exitCode: 1,
    }),
    [],
    "os.Exit(0) is a clean exit",
  );

  const generic = goEvents({ stderr: "run: unsupported import: unsafe\n", exitCode: 1 });
  assert.deepEqual(summary(generic), [["error", 0, "unsupported import: unsafe"]]);

  const noMain = goEvents({ stdout: "", stderr: "", exitCode: 0, source: "package main\nfunc greet() {}\n" });
  assert.deepEqual(summary(noMain), [["error", 0, "function main is undeclared in the main package"]]);
  assert.equal(hasMain("package main\nfunc main() {}\n"), true);
  assert.equal(hasMain("package main\nfunc greet() {}\n"), false);
});

test("Swift: structured diagnostics with code frames, logs, trap messages", () => {
  assert.deepEqual(
    summary(swiftEvents({ ok: true, output: "sum = 15\ncount = 3\n", error: "", exitCode: 0, diagnostics: [] })),
    [
      ["log", 0, "sum = 15"],
      ["log", 0, "count = 3"],
    ],
  );

  const compile = swiftEvents({
    ok: false,
    output: "",
    error: [
      "/build/main.swift:1:18: error: cannot convert value of type 'String' to specified type 'Int'",
      'let value: Int = "not a number"',
      "                 ^~~~~~~~~~~~~~",
      "",
    ].join("\n"),
    exitCode: 1,
    diagnostics: [
      {
        file: "main.swift",
        line: 1,
        column: 18,
        severity: "error",
        message: "cannot convert value of type 'String' to specified type 'Int'",
      },
    ],
  });
  assert.deepEqual(summary(compile), [
    ["error", 0, "error: cannot convert value of type 'String' to specified type 'Int'"],
  ]);
  assert.equal(compile[0].column, 17);
  assert.match(compile[0].text, /\^~+/, "raw compiler code frame is included");

  assert.deepEqual(summary(swiftTrapEvents("unreachable")), [
    ["error", 0, "Swift runtime error: unreachable"],
  ]);

  const stderrExit = swiftEvents({ ok: false, output: "before\n", error: "boom", exitCode: 2 });
  assert.deepEqual(summary(stderrExit), [
    ["log", 0, "before"],
    ["error", 0, "boom"],
  ]);
  assert.match(stderrExit[1].text, /exit code 2/);
});

test("Rust: rustc diagnostics, panic extraction, wrapped snippets, and stderr exits", () => {
  assert.deepEqual(summary(rustEvents({ stdout: "sum = 15\n", stderr: "", exitCode: 0 })), [
    ["log", 0, "sum = 15"],
  ]);

  const compile = rustEvents({
    stderr: [
      "error[E0308]: mismatched types",
      " --> main.rs:2:18",
      "  |",
      '2 |     let x: i32 = "not a number";',
      "  |            ---   ^^^^^^^^^^^^^^ expected `i32`, found `&str`",
      "",
      "error[E0425]: cannot find function `nope` in this scope",
      " --> main.rs:4:20",
      "  |",
      "4 |     println!(\"{}\", nope());",
      "  |                    ^^^^ not found in this scope",
      "",
      "error: aborting due to 2 previous errors",
      "",
    ].join("\n"),
    exitCode: 1,
  });
  assert.deepEqual(summary(compile), [
    ["error", 1, "error[E0308]: mismatched types"],
    ["error", 3, "error[E0425]: cannot find function `nope` in this scope"],
  ]);
  assert.equal(compile[0].column, 17);
  assert.match(compile[0].text, /expected `i32`, found `&str`/);
  assert.equal(compile.some((event) => event.preview.includes("aborting due to")), false);

  const panic = rustEvents({
    stdout: "before\n",
    stderr: [
      "thread 'main' panicked at main.rs:4:21:",
      "index out of bounds: the len is 1 but the index is 5",
      "note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace",
      "thread 'main' panicked at /home/lyon/Dev/Rust/miri-wasm-rustc/library/panic_unwind/src/gcc.rs:72:12:",
      "unsupported Miri functionality: can't call foreign function `_Unwind_RaiseException` on OS `linux`",
      "stack backtrace:",
      "thread panicked while processing panic. aborting.",
      "error: abnormal termination: the program aborted execution",
      " --> /home/lyon/Dev/Rust/miri-wasm-rustc/library/std/src/sys/pal/unix/mod.rs:371:14",
      "",
    ].join("\n"),
    exitCode: 101,
    trap: "unreachable",
  });
  assert.deepEqual(summary(panic), [
    ["log", 0, "before"],
    ["error", 3, "panic: index out of bounds: the len is 1 but the index is 5"],
  ]);
  assert.equal(panic[1].column, 20);
  assert.doesNotMatch(panic[1].text, /Miri|Unwind|abnormal termination/, "interpreter tail is dropped");

  const wrappedCompile = rustEvents({
    stderr: ["error[E0425]: cannot find value `nope` in this scope", " --> main.rs:2:13", ""].join("\n"),
    exitCode: 1,
    wrapped: true,
  });
  assert.deepEqual(summary(wrappedCompile), [
    ["error", 0, "error[E0425]: cannot find value `nope` in this scope"],
  ]);

  const wrappedPanic = rustEvents({
    stderr: "thread 'main' panicked at main.rs:3:5:\nboom\nnote: run with `RUST_BACKTRACE=1`\n",
    exitCode: 101,
    wrapped: true,
  });
  assert.deepEqual(summary(wrappedPanic), [["error", 1, "panic: boom"]]);

  const exit = rustEvents({ stderr: "warn from rust\n", exitCode: 3 });
  assert.deepEqual(summary(exit), [["error", 0, "warn from rust"]]);
  assert.match(exit[0].text, /Program finished with exit code 3/);
});
