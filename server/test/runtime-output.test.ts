import test from "node:test";
import assert from "node:assert/strict";

import { bashEvents } from "../src/bash-output";
import { goEvents, hasMain } from "../src/go-output";
import { javaEvents } from "../src/java-output";
import { hasMain as kotlinHasMain, kotlinEvents } from "../src/kotlin-output";
import { phpEvents } from "../src/php-output";
import { rustEvents } from "../src/rust-output";
import { swiftEvents, swiftTrapEvents } from "../src/swift-output";
import { preparePhpSource } from "../src/worker/php-backend";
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

  const marked = javaEvents({
    ok: true,
    exitCode: 0,
    stdout: "\x1eL4\nsum = 15\n\x1eL6\ncount = 3\n",
    stderr: "",
    diagnostics: [],
  });
  assert.deepEqual(summary(marked), [
    ["log", 3, "sum = 15"],
    ["log", 5, "count = 3"],
  ]);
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

  const marked = goEvents({
    stdout: "\x1eL6\nsum = 15\n\x1eL8\ncount = 3\n",
    stderr: "",
    exitCode: 0,
  });
  assert.deepEqual(summary(marked), [
    ["log", 5, "sum = 15"],
    ["log", 7, "count = 3"],
  ]);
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

  const marked = swiftEvents({
    ok: true,
    output: "\x1eL3\nsum = 15\n\x1eL5\ncount = 3\n",
    error: "",
    exitCode: 0,
    diagnostics: [],
  });
  assert.deepEqual(summary(marked), [
    ["log", 2, "sum = 15"],
    ["log", 4, "count = 3"],
  ]);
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

  // Markers are produced by the instrumented source and already use the
  // user's own line numbers, so the wrapper offset must not be applied again.
  const marked = rustEvents({
    stdout: "\x1eL2\nsum = 15\n",
    stderr: "",
    exitCode: 0,
    wrapped: true,
  });
  assert.deepEqual(summary(marked), [["log", 1, "sum = 15"]]);
});

test("Bash: stdout logs, line-prefixed stderr errors, parse errors, and exit status", () => {
  assert.deepEqual(
    summary(bashEvents({ stdout: "hello Ada\n", stderr: "err\n", exitCode: 3, source: 'echo "hello $name"\necho "err" >&2\n' })),
    [
      ["log", 0, "hello Ada"],
      ["error", 0, "err"],
    ],
  );

  const unbound = bashEvents({
    stdout: "before\n",
    stderr: "bash: line 3: NOPE: unbound variable\n",
    exitCode: 1,
    source: 'set -u\necho "before"\necho $NOPE\n',
  });
  assert.deepEqual(summary(unbound), [
    ["log", 0, "before"],
    ["error", 2, "NOPE: unbound variable"],
  ]);
  assert.equal(unbound[1].text, "bash: line 3: NOPE: unbound variable");

  const grouped = bashEvents({
    stdout: "",
    stderr: "bash: line 4: syntax error near unexpected token `}'\nbash: line 4: `}'\n",
    exitCode: 2,
    source: "foo() {\n  echo hi\n}\n}\n",
  });
  assert.deepEqual(summary(grouped), [["error", 3, "syntax error near unexpected token `}'"]]);
  assert.match(grouped[0].text, /`}'/);

  const parse = bashEvents({
    stdout: "",
    stderr: "",
    exitCode: null,
    error: "parse error at line 3, column 6: syntax error near unexpected token `then'",
    source: "f() {\n  echo a\n  if then\n}\n",
  });
  assert.deepEqual(summary(parse), [["error", 2, "syntax error near unexpected token `then'"]]);
  assert.equal(parse[0].column, 5);
  assert.equal(parse[0].text, "parse error at line 3, column 6: syntax error near unexpected token `then'");

  const eof = bashEvents({
    error: "parse error at line 3, column 1: syntax error: unexpected end of file",
    source: "if true; then\n  echo hi\n",
  });
  assert.deepEqual(summary(eof), [["error", 1, "syntax error: unexpected end of file"]]);

  const setE = bashEvents({
    stdout: "before\n",
    stderr: "",
    exitCode: 1,
    source: "set -e\necho before\nfalse\necho after\n",
  });
  assert.deepEqual(summary(setE), [
    ["log", 0, "before"],
    ["error", 0, "Program exited with code 1"],
  ]);
  assert.match(setE[1].text, /exit code 1/);

  const limit = bashEvents({
    stdout: "",
    stderr: "",
    exitCode: null,
    error: "resource limit exceeded: execution timeout (500ms)",
    source: "sleep 10\n",
  });
  assert.deepEqual(summary(limit), [["error", 0, "resource limit exceeded: execution timeout (500ms)"]]);

  const marked = bashEvents({
    stdout: "\x1eL1\nready\n",
    stderr: "bash: line 6: MISSING: unbound variable\n",
    exitCode: 1,
    source: 'set -u\necho "ready"\necho "$MISSING"\n',
    lineOffset: 3,
  });
  assert.deepEqual(summary(marked), [
    ["log", 0, "ready"],
    ["error", 2, "MISSING: unbound variable"],
  ]);
  assert.equal(marked[1].text, "bash: line 3: MISSING: unbound variable");

  const markedParse = bashEvents({
    error: "parse error at line 6, column 4: syntax error near unexpected token `then'",
    exitCode: 2,
    source: "if true; then\n  echo hi\n",
    lineOffset: 3,
  });
  assert.deepEqual(summary(markedParse), [
    ["error", 1, "syntax error near unexpected token `then'"],
  ]);
  assert.equal(
    markedParse[0].text,
    "parse error at line 2, column 4: syntax error near unexpected token `then'",
  );
});

test("PHP: inline diagnostics map to lines, fatal traces are grouped, and stderr is an error", () => {
  assert.deepEqual(summary(phpEvents({ output: "prices: 12, 18, 7\ntotal: 37\n", stderr: "", exitCode: 0 })), [
    ["log", 0, "prices: 12, 18, 7"],
    ["log", 0, "total: 37"],
  ]);

  const warning = phpEvents({
    output: "one\n\nWarning: Undefined variable $nope in php-wasm run script on line 3\ntwo\n",
    stderr: "",
    exitCode: 0,
  });
  assert.deepEqual(summary(warning), [
    ["log", 0, "one"],
    ["error", 2, "Warning: Undefined variable $nope in php-wasm run script on line 3"],
    ["log", 0, "two"],
  ]);

  const fatal = phpEvents({
    output: [
      "before",
      "",
      "Fatal error: Uncaught RuntimeException: kaboom in php-wasm run script:3",
      "Stack trace:",
      "#0 php-wasm run script(4): boom()",
      "#1 {main}",
      "  thrown in php-wasm run script on line 3",
      "",
    ].join("\n"),
    stderr: "",
    exitCode: 2,
  });
  assert.deepEqual(summary(fatal), [
    ["log", 0, "before"],
    ["error", 2, "Fatal error: Uncaught RuntimeException: kaboom in php-wasm run script:3"],
  ]);
  assert.match(fatal[1].text, /#0 php-wasm run script\(4\): boom\(\)/);
  assert.match(fatal[1].text, /thrown in php-wasm run script on line 3/);

  const parse = phpEvents({
    output: 'Parse error: syntax error, unexpected token ";" in php-wasm run script on line 3\n',
    stderr: "",
    exitCode: 2,
  });
  assert.deepEqual(summary(parse), [
    ["error", 2, 'Parse error: syntax error, unexpected token ";" in php-wasm run script on line 3'],
  ]);

  const userWarning = phpEvents({ output: "Warning: this is my own line\n", stderr: "", exitCode: 0 });
  assert.deepEqual(summary(userWarning), [["log", 0, "Warning: this is my own line"]]);

  const stderr = phpEvents({ output: "out\n", stderr: "err from php://stderr\n", exitCode: 0 });
  assert.deepEqual(summary(stderr), [
    ["log", 0, "out"],
    ["error", 0, "err from php://stderr"],
  ]);

  const statusOnly = phpEvents({ output: "", stderr: "", exitCode: 2 });
  assert.deepEqual(summary(statusOnly), [["error", 0, "Program exited with code 2"]]);

  const exitZero = phpEvents({ output: "bye\n", stderr: "", exitCode: 0 });
  assert.deepEqual(summary(exitZero), [["log", 0, "bye"]]);

  // Tick markers are emitted after their statement, so the text before a
  // marker belongs to that marker's line. Partial lines are split per marker.
  const ticked = phpEvents({
    output: "\x1eL1\nfirst\n\x1eL2\nsecond\x1eL3\nthird\n\x1eL4\n",
    stderr: "",
    exitCode: 0,
  });
  assert.deepEqual(summary(ticked), [
    ["log", 1, "first"],
    ["log", 2, "second"],
    ["log", 3, "third"],
  ]);

  const tickedWarning = phpEvents({
    output:
      "\x1eL1\none\n\x1eL2\nWarning: Undefined variable $nope in php-wasm run script on line 3\n\x1eL3\ntwo\n\x1eL4\n",
    stderr: "",
    exitCode: 0,
    source: "<?php\necho \"one\\n\";\necho $nope;\necho \"two\\n\";\n",
  });
  assert.deepEqual(summary(tickedWarning), [
    ["log", 1, "one"],
    ["error", 2, "Warning: Undefined variable $nope in php-wasm run script on line 3"],
    ["log", 3, "two"],
  ]);

  const tickedFatal = phpEvents({
    output:
      "\x1eL1\nbefore\n\x1eL2\nFatal error: Uncaught RuntimeException: kaboom in php-wasm run script:3\nStack trace:\n#0 {main}\n  thrown in php-wasm run script on line 3\n",
    stderr: "",
    exitCode: 2,
    source: "<?php\necho \"before\\n\";\nthrow new RuntimeException(\"kaboom\");\n",
  });
  assert.deepEqual(summary(tickedFatal), [
    ["log", 1, "before"],
    ["error", 2, "Fatal error: Uncaught RuntimeException: kaboom in php-wasm run script:3"],
  ]);

  const trailing = phpEvents({
    output: "\x1eL2\nunterminated",
    stderr: "",
    exitCode: 0,
  });
  assert.deepEqual(summary(trailing), [["log", 1, "unterminated"]]);
});

test("PHP: preparePhpSource adds an opening tag only when the snippet has none", () => {
  assert.equal(preparePhpSource("echo 1;"), "<?php echo 1;");
  assert.equal(preparePhpSource("<?php\necho 1;"), "<?php\necho 1;");
  assert.equal(preparePhpSource("<?= $x ?>"), "<?= $x ?>");
  assert.equal(preparePhpSource("\uFEFFecho 1;"), "<?php echo 1;");
  assert.equal(preparePhpSource("<h1>Hi</h1><?php echo 1;"), "<h1>Hi</h1><?php echo 1;");
});

test("Kotlin: compile diagnostics, runtime exception extraction, timeouts, and missing main", () => {
  assert.deepEqual(
    summary(kotlinEvents({ stdout: "sum = 26\n", stderr: "", errors: [], exitCode: 0 })),
    [["log", 0, "sum = 26"]],
  );

  const compile = kotlinEvents({
    stdout: "",
    stderr: "",
    exitCode: null,
    errors: [
      "Main.kt:2:16: error: Initializer type mismatch: expected 'Int', actual 'String'.",
      "Main.kt:4:13: error: Unresolved reference 'unknownName'.",
    ],
  });
  assert.deepEqual(summary(compile), [
    ["error", 1, "error: Initializer type mismatch: expected 'Int', actual 'String'."],
    ["error", 3, "error: Unresolved reference 'unknownName'."],
  ]);
  assert.equal(compile[0].column, 15);
  assert.equal(compile[0].text, "Main.kt:2:16: error: Initializer type mismatch: expected 'Int', actual 'String'.");

  const genericCompile = kotlinEvents({ errors: ["Compilation failed."], exitCode: null });
  assert.deepEqual(summary(genericCompile), [["error", 0, "Compilation failed."]]);

  const runtime = kotlinEvents({
    stdout: "before\n",
    stderr: [
      "kotlin.IndexOutOfBoundsException: index: 5, size: 1",
      "    at kotlin.createJsError (file:///tmp/kotlin-wasm-run-abc/main.import-object.mjs:40:50)",
      "    at <main>.main (wasm://wasm/<main>-0003b97e:wasm-function[268]:0x6e08)",
      "",
    ].join("\n"),
    errors: [
      [
        "kotlin.IndexOutOfBoundsException: index: 5, size: 1",
        "    at kotlin.createJsError (file:///tmp/kotlin-wasm-run-abc/main.import-object.mjs:40:50)",
        "    at <main>.main (wasm://wasm/<main>-0003b97e:wasm-function[268]:0x6e08)",
      ].join("\n"),
    ],
    exitCode: 1,
  });
  assert.deepEqual(summary(runtime), [
    ["log", 0, "before"],
    ["error", 0, "kotlin.IndexOutOfBoundsException: index: 5, size: 1"],
  ]);
  assert.equal(runtime[1].text, "kotlin.IndexOutOfBoundsException: index: 5, size: 1");
  assert.doesNotMatch(runtime[1].text, /wasm:\/\/|kotlin-wasm-run|createJsError/);

  const withStderr = kotlinEvents({
    stdout: "",
    stderr: "user-err\nkotlin.IllegalStateException: boom\n    at <main>.main (wasm://wasm/x)\n",
    errors: ["kotlin.IllegalStateException: boom\n    at <main>.main (wasm://wasm/x)"],
    exitCode: 1,
  });
  assert.deepEqual(summary(withStderr), [
    ["error", 0, "user-err"],
    ["error", 0, "kotlin.IllegalStateException: boom"],
  ]);

  const timeout = kotlinEvents({
    stdout: "start\n",
    stderr: "Program did not finish within 5 s.\n",
    errors: ["Program did not finish within 5 s."],
    exitCode: 1,
  });
  assert.deepEqual(summary(timeout), [
    ["log", 0, "start"],
    ["error", 0, "Program did not finish within 5 s."],
  ]);

  const noMain = kotlinEvents({ stdout: "", stderr: "", errors: [], exitCode: 0, source: 'fun greet() { println("hi") }\n' });
  assert.deepEqual(summary(noMain), [["error", 0, "Kotlin programs need a fun main() entry point"]]);
  assert.equal(kotlinHasMain("fun main() {}\n"), true);
  assert.equal(kotlinHasMain("fun main(args: Array<String>) {}\n"), true);
  assert.equal(kotlinHasMain("fun greet() {}\n"), false);

  const marked = kotlinEvents({
    stdout: "\x1eL4\nsum = 15\n\x1eL6\ncount = 3\n",
    stderr: "",
    errors: [],
    exitCode: 0,
  });
  assert.deepEqual(summary(marked), [
    ["log", 3, "sum = 15"],
    ["log", 5, "count = 3"],
  ]);
});
