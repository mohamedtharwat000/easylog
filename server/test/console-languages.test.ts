import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { TestContext } from "node:test";

import { LspClient, makeProject, runtimeCached } from "./helpers";
import type { LspDiagnostic } from "./helpers";

const canRunJava = runtimeCached("java");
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
  assert.match(runtimeDiag.message, /before/);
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
  assert.match(errors(compileError.diagnostics)[0].message, /main\.go:6:22/);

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
    (diags) => errors(diags).some((diag) => preview(diag) === "panic: boom"),
    { minVersion: 3, afterSeq: compileError.seq, timeoutMs: 30_000 },
  );
  const panicDiag = errors(panic.diagnostics)[0];
  assert.equal(panicDiag.range.start.line, 5);
  assert.ok(hasOutput(panic.diagnostics, "before"));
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
  assert.ok(hasOutput(panic.diagnostics, "before"));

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
});
