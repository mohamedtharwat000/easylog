import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { TestContext } from "node:test";

import { LspClient, makeProject, runtimeCached } from "./helpers";
import type { LspDiagnostic } from "./helpers";

const canRunBash = runtimeCached("bash");
const canRunPhp = runtimeCached("php");
const canRunJava = runtimeCached("java");
const canRunKotlin = runtimeCached("kotlin");
const canRunGo = runtimeCached("go");
const canRunSwift = runtimeCached("swift");
const canRunRust = runtimeCached("rust");

async function withClient(t: TestContext) {
  const project = makeProject();
  const client = new LspClient({
    cwd: project,
    env: {
      EASYLOG_PAUSE_DIR: path.join(project, ".easylog-paused"),
      EASYLOG_PAUSE_POLL_MS: "20",
    },
  });
  t.after(async () => {
    await client.stop();
    fs.rmSync(project, { recursive: true, force: true });
  });
  await client.initialize({ showValues: false, debounceMs: 25, timeoutMs: 5000 });
  return { client, project };
}

function preview(diag: LspDiagnostic): string {
  return String(diag.message).split("\n")[0];
}

function hasOutput(diags: LspDiagnostic[], text: string): boolean {
  return diags.some((diag) => diag.severity === 4 && preview(diag).includes(text));
}

/** True when a log preview sits on its own source line (0-based). */
function hasOutputAt(diags: LspDiagnostic[], line: number, text: string): boolean {
  return diags.some(
    (diag) => diag.severity === 4 && diag.range.start.line === line && preview(diag).includes(text),
  );
}

/** True when a line carries an error diagnostic, even if logs share the line. */
function hasText(diags: LspDiagnostic[], text: string): boolean {
  return diags.some((diag) => String(diag.message).includes(text));
}

function errors(diags: LspDiagnostic[]): LspDiagnostic[] {
  return diags.filter((diag) => diag.severity === 1);
}

test("runs Java: console output, javac diagnostics, and runtime failures", { skip: !canRunJava }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "Main.java");
  const uri = client.didOpen(
    file,
    [
      "public class Main {",
      "    public static void main(String[] args) {",
      "        int total = 0;",
      "        for (int i = 1; i <= 4; i++) total += i;",
      '        System.out.println("sum = " + total);',
      "    }",
      "}",
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 10"), {
    timeoutMs: 30_000,
  });
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 4, "sum = 10"), "Java log sits on its print line");

  client.didChange(
    uri,
    [
      "public class Main {",
      "    public static void main(String[] args) {",
      "        int x = ;",
      "        System.out.println(x);",
      "    }",
      "}",
      "",
    ].join("\n"),
    2,
  );
  const compileError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => diag.range.start.line === 2),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 30_000 },
  );
  const compileDiag = errors(compileError.diagnostics)[0];
  assert.match(preview(compileDiag), /^error: /);

  client.didChange(
    uri,
    [
      "public class Main {",
      "    public static void main(String[] args) {",
      '        System.out.println("before");',
      "        int[] values = new int[2];",
      "        System.out.println(values[5]);",
      "    }",
      "}",
      "",
    ].join("\n"),
    3,
  );
  const runtimeError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /out of bounds/.test(diag.message)),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 30_000 },
  );
  const runtimeDiag = errors(runtimeError.diagnostics)[0];
  assert.equal(runtimeDiag.range.start.line, 0);
  assert.ok(hasOutputAt(runtimeError.diagnostics, 2, "before"), "log stays on its own line");
  assert.doesNotMatch(runtimeDiag.message, /before/, "runtime error does not swallow stdout");
});

test("runs Go: output, Yaegi compile errors, panics, and missing main", { skip: !canRunGo }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "main.go");
  const uri = client.didOpen(
    file,
    [
      "package main",
      "",
      'import "fmt"',
      "",
      "func main() {",
      "\tnumbers := []int{3, 5, 7}",
      "\ttotal := 0",
      "\tfor _, n := range numbers {",
      "\t\ttotal += n",
      "\t}",
      '\tfmt.Println("sum =", total)',
      "}",
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 15"), {
    timeoutMs: 30_000,
  });
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 10, "sum = 15"), "Go log sits on its print line");

  client.didChange(
    uri,
    ["package main", "", 'import "fmt"', "", "func main() {", '\tfmt.Println("broken"', "}", ""].join("\n"),
    2,
  );
  const compileError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => diag.range.start.line === 5 && /missing ','/.test(preview(diag))),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 30_000 },
  );
  assert.match(errors(compileError.diagnostics)[0].message, /main\.go:6:\d+/);

  client.didChange(
    uri,
    [
      "package main",
      "",
      'import "fmt"',
      "",
      "func main() {",
      '\tfmt.Println("before")',
      '\tpanic("boom")',
      "}",
      "",
    ].join("\n"),
    3,
  );
  const panic = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /panic: boom/.test(String(diag.message))),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 30_000 },
  );
  const panicDiag = errors(panic.diagnostics)[0];
  assert.equal(panicDiag.range.start.line, 5);
  // Yaegi reports the panic at the first statement of main, which is also the
  // line of the preceding log; the log stays on that line in the dialog.
  assert.ok(hasText(panic.diagnostics, "before"));
  assert.doesNotMatch(panicDiag.message, /goroutine|yaegi/);

  client.didChange(
    uri,
    ["package main", "", 'import "fmt"', "", "func greet() {", '\tfmt.Println("hello")', "}", ""].join("\n"),
    4,
  );
  const noMain = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => preview(diag) === "function main is undeclared in the main package"),
    { minVersion: 4, afterSeq: panic.seq, timeoutMs: 30_000 },
  );
  assert.equal(errors(noMain.diagnostics)[0].range.start.line, 0);
});

test("runs Swift: output, structured compile diagnostics, and runtime traps", { skip: !canRunSwift }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "main.swift");
  const uri = client.didOpen(
    file,
    ["let numbers = [3, 5, 7]", "let total = numbers.reduce(0, +)", 'print("sum = \\(total)")', ""].join(
      "\n",
    ),
  );

  const ok = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 15"), {
    timeoutMs: 45_000,
  });
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 2, "sum = 15"), "Swift log sits on its print line");

  client.didChange(uri, ['let value: Int = "not a number"', "print(value)", ""].join("\n"), 2);
  const compileError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /^error: cannot convert/.test(preview(diag))),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 45_000 },
  );
  const compileDiag = errors(compileError.diagnostics)[0];
  assert.equal(compileDiag.range.start.line, 0);
  assert.match(compileDiag.message, /\^~+/, "compiler code frame is kept");

  client.didChange(uri, ['print("before")', 'fatalError("boom")', ""].join("\n"), 3);
  const trap = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /Swift runtime error/.test(preview(diag))),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 45_000 },
  );
  assert.equal(errors(trap.diagnostics)[0].range.start.line, 0);
});

test("runs Rust: output, rustc diagnostics, panic extraction, and snippets", { skip: !canRunRust }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "main.rs");
  const uri = client.didOpen(
    file,
    [
      "fn main() {",
      "    let numbers = vec![3, 5, 7];",
      "    let total: i32 = numbers.iter().sum();",
      '    println!("sum = {total}");',
      "}",
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 15"), {
    timeoutMs: 30_000,
  });
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 3, "sum = 15"), "Rust log sits on its print line");

  client.didChange(
    uri,
    [
      "fn main() {",
      '    let x: i32 = "not a number";',
      '    println!("{x}");',
      "}",
      "",
    ].join("\n"),
    2,
  );
  const compileError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => preview(diag) === "error[E0308]: mismatched types"),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 30_000 },
  );
  const compileDiag = errors(compileError.diagnostics)[0];
  assert.equal(compileDiag.range.start.line, 1);
  assert.match(compileDiag.message, /expected `i32`, found `&str`/);

  client.didChange(
    uri,
    [
      "fn main() {",
      '    println!("before");',
      "    let values = vec![1];",
      '    println!("{}", values[5]);',
      "}",
      "",
    ].join("\n"),
    3,
  );
  const panic = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /^panic: index out of bounds/.test(preview(diag))),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 30_000 },
  );
  const panicDiag = errors(panic.diagnostics)[0];
  assert.equal(panicDiag.range.start.line, 3);
  assert.doesNotMatch(panicDiag.message, /Miri|Unwind|abnormal termination/);
  assert.ok(hasOutputAt(panic.diagnostics, 1, "before"), "log stays on the earlier print line");

  client.didChange(
    uri,
    ["let sum: i32 = (1..=4).sum();", 'println!("sum = {sum}");', ""].join("\n"),
    4,
  );
  const snippet = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 10"), {
    minVersion: 4,
    afterSeq: panic.seq,
    timeoutMs: 30_000,
  });
  assert.equal(errors(snippet.diagnostics).length, 0);
  assert.ok(hasOutputAt(snippet.diagnostics, 1, "sum = 10"), "wrapped snippet log keeps its line");
});

test("runs Bash: stdout, line-prefixed runtime errors, exit status, and parse errors", { skip: !canRunBash }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "demo.sh");
  const uri = client.didOpen(
    file,
    [
      "prices=(12 18 7)",
      "total=0",
      'for price in "${prices[@]}"; do',
      "  total=$((total + price))",
      "done",
      'echo "total = $total"',
      "greet() {",
      '  echo "hello, $1!"',
      "}",
      'greet "Ada"',
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(
    uri,
    (diags) => hasOutput(diags, "total = 37") && hasOutput(diags, "hello, Ada!"),
    { timeoutMs: 30_000 },
  );
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 5, "total = 37"), "loop print line owns its output");
  assert.ok(hasOutputAt(ok.diagnostics, 7, "hello, Ada!"), "function print line owns its output");

  client.didChange(
    uri,
    ["set -u", 'echo "before"', 'echo "value=$MISSING"', 'echo "after"', ""].join("\n"),
    2,
  );
  const unbound = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => diag.range.start.line === 2),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 30_000 },
  );
  assert.match(preview(errors(unbound.diagnostics)[0]), /MISSING: unbound variable/);
  assert.match(errors(unbound.diagnostics)[0].message, /bash: line 3: MISSING: unbound variable/);
  assert.ok(hasOutputAt(unbound.diagnostics, 1, "before"));
  assert.equal(hasOutput(unbound.diagnostics, "after"), false);

  client.didChange(uri, ["set -e", 'echo "before"', "false", 'echo "after"', ""].join("\n"), 3);
  const exit = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /Program exited with code 1/.test(diag.message)),
    { minVersion: 3, afterSeq: unbound.seq, timeoutMs: 30_000 },
  );
  assert.equal(errors(exit.diagnostics)[0].range.start.line, 0);
  assert.ok(hasOutputAt(exit.diagnostics, 1, "before"));
  assert.equal(hasOutput(exit.diagnostics, "after"), false);

  client.didChange(uri, ["if true; then", '  echo "oops"', ""].join("\n"), 4);
  const parse = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /unexpected end of file/.test(preview(diag))),
    { minVersion: 4, afterSeq: exit.seq, timeoutMs: 30_000 },
  );
  const parseDiag = errors(parse.diagnostics)[0];
  assert.equal(parseDiag.range.start.line, 1, "EOF error is clamped to the last source line");
  assert.match(parseDiag.message, /syntax error: unexpected end of file/);
  assert.doesNotMatch(parseDiag.message, /line 6/, "prelude offset is removed from diagnostics");
});

test("runs PHP: output, optional opening tag, inline diagnostics, stderr, and redeclaration reset", { skip: !canRunPhp }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "demo.php");
  const uri = client.didOpen(
    file,
    [
      "$prices = [12, 18, 7];",
      "$total = array_sum($prices);",
      'echo "prices: " . implode(", ", $prices) . "\\n";',
      'echo "total: $total\\n";',
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(
    uri,
    (diags) => hasOutput(diags, "prices: 12, 18, 7") && hasOutput(diags, "total: 37"),
    { timeoutMs: 30_000 },
  );
  assert.equal(errors(ok.diagnostics).length, 0, "snippets without <?php run as PHP");
  assert.ok(hasOutputAt(ok.diagnostics, 2, "prices: 12, 18, 7"));
  assert.ok(hasOutputAt(ok.diagnostics, 3, "total: 37"));

  client.didChange(
    uri,
    ["<?php", 'echo "one\\n";', "echo $missing;", 'echo "two\\n";', ""].join("\n"),
    2,
  );
  const warning = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /Warning: Undefined variable \$missing/.test(preview(diag))),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 30_000 },
  );
  const warningDiag = errors(warning.diagnostics)[0];
  assert.equal(warningDiag.range.start.line, 2);
  assert.ok(hasOutputAt(warning.diagnostics, 1, "one"));
  assert.ok(hasOutputAt(warning.diagnostics, 3, "two"));

  client.didChange(
    uri,
    ["<?php", 'echo "before\\n";', 'throw new RuntimeException("kaboom");', ""].join("\n"),
    3,
  );
  const fatal = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /^Fatal error: Uncaught RuntimeException: kaboom/.test(preview(diag))),
    { minVersion: 3, afterSeq: warning.seq, timeoutMs: 30_000 },
  );
  const fatalDiag = errors(fatal.diagnostics)[0];
  assert.equal(fatalDiag.range.start.line, 2);
  assert.match(fatalDiag.message, /#0 \{main\}/);
  assert.ok(hasOutputAt(fatal.diagnostics, 1, "before"));

  client.didChange(
    uri,
    ["<?php", 'echo "ok\\n";', "echo ;", ""].join("\n"),
    4,
  );
  const parse = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /^Parse error: syntax error/.test(preview(diag))),
    { minVersion: 4, afterSeq: fatal.seq, timeoutMs: 30_000 },
  );
  assert.equal(errors(parse.diagnostics)[0].range.start.line, 2);

  client.didChange(
    uri,
    [
      "<?php",
      "function greet() { return \"hi\"; }",
      'echo greet(), "\\n";',
      'file_put_contents("php://stderr", "note\\n");',
      "",
    ].join("\n"),
    5,
  );
  const stderr = await client.waitForDiagnostics(
    uri,
    (diags) => hasOutputAt(diags, 2, "hi") && errors(diags).some((diag) => preview(diag).startsWith("note")),
    { minVersion: 5, afterSeq: parse.seq, timeoutMs: 30_000 },
  );
  const stderrDiag = errors(stderr.diagnostics)[0];
  assert.equal(stderrDiag.range.start.line, 0);
  assert.ok(hasOutputAt(stderr.diagnostics, 2, "hi"));
  assert.doesNotMatch(stderrDiag.message, /hi/, "stderr error stays separate from stdout log");

  client.didChange(
    uri,
    [
      "<?php",
      "function greet() { return \"hello\"; }",
      'echo greet(), "\\n";',
      "",
    ].join("\n"),
    6,
  );
  const redeclared = await client.waitForDiagnostics(
    uri,
    (diags) => hasOutput(diags, "hello"),
    { minVersion: 6, afterSeq: stderr.seq, timeoutMs: 30_000 },
  );
  assert.equal(errors(redeclared.diagnostics).length, 0, "each run resets PHP request state");
  assert.ok(hasOutputAt(redeclared.diagnostics, 2, "hello"));
});

test("runs Kotlin: output, compile diagnostics, runtime exceptions, and missing main", { skip: !canRunKotlin }, async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "Main.kt");
  const uri = client.didOpen(
    file,
    [
      "fun main() {",
      "    val numbers = listOf(3, 5, 7)",
      "    val total = numbers.sum()",
      '    println("sum = $total")',
      "}",
      "",
    ].join("\n"),
  );

  const ok = await client.waitForDiagnostics(uri, (diags) => hasOutput(diags, "sum = 15"), {
    timeoutMs: 60_000,
  });
  assert.equal(errors(ok.diagnostics).length, 0);
  assert.ok(hasOutputAt(ok.diagnostics, 3, "sum = 15"), "Kotlin log sits on its print line");

  client.didChange(
    uri,
    [
      "fun main() {",
      '    val value: Int = "not a number"',
      "    println(unknownName)",
      "}",
      "",
    ].join("\n"),
    2,
  );
  const compileError = await client.waitForDiagnostics(
    uri,
    (diags) =>
      errors(diags).some((diag) => diag.range.start.line === 1 && /^error: Initializer type mismatch/.test(preview(diag))) &&
      errors(diags).some((diag) => diag.range.start.line === 2 && /^error: Unresolved reference 'unknownName'/.test(preview(diag))),
    { minVersion: 2, afterSeq: ok.seq, timeoutMs: 60_000 },
  );
  for (const diag of errors(compileError.diagnostics)) {
    assert.match(diag.message, /Main\.kt:\d+:\d+: error: /);
  }

  client.didChange(
    uri,
    [
      "fun main() {",
      '    println("before")',
      "    val values = listOf(1)",
      "    println(values[5])",
      "}",
      "",
    ].join("\n"),
    3,
  );
  const runtimeError = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => /^kotlin\.IndexOutOfBoundsException: index: 5, size: 1\b/.test(preview(diag))),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 60_000 },
  );
  const runtimeDiag = errors(runtimeError.diagnostics)[0];
  assert.equal(runtimeDiag.range.start.line, 0);
  assert.ok(hasOutputAt(runtimeError.diagnostics, 1, "before"));
  assert.doesNotMatch(runtimeDiag.message, /wasm:\/\/|kotlin-wasm-run|createJsError/);

  client.didChange(uri, ['fun greet() = println("hi")', ""].join("\n"), 4);
  const noMain = await client.waitForDiagnostics(
    uri,
    (diags) => errors(diags).some((diag) => preview(diag) === "Kotlin programs need a fun main() entry point"),
    { minVersion: 4, afterSeq: runtimeError.seq, timeoutMs: 60_000 },
  );
  assert.equal(errors(noMain.diagnostics)[0].range.start.line, 0);
});
