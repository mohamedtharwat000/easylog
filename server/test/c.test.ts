import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import { resolveCCompiler } from "../src/c-transport";
import {
  LspClient,
  findDiagnostic,
  makeProject,
  requireDiagnostic,
  sleep,
} from "./helpers";
import type { LspDiagnostic } from "./helpers";

const hasCCompiler = resolveCCompiler("c").ok;
const hasCppCompiler = resolveCCompiler("cpp").ok;

interface WithCClientOptions {
  files?: Record<string, string>;
  env?: Record<string, string | undefined>;
  useServerDefaults?: boolean;
  initializationOptions?: Record<string, unknown>;
}

async function withClient(t: TestContext, options: WithCClientOptions = {}) {
  const project = makeProject(options.files || {});
  const pauseDir = path.join(project, ".easylog-paused");
  const client = new LspClient({
    cwd: project,
    env: {
      EASYLOG_PAUSE_DIR: pauseDir,
      EASYLOG_PAUSE_POLL_MS: "20",
      ...(options.env || {}),
    },
  });
  t.after(async () => {
    await client.stop();
    fs.rmSync(project, { recursive: true, force: true });
  });
  const initializationOptions = options.useServerDefaults
    ? options.initializationOptions
    : { showValues: true, ...(options.initializationOptions || {}) };
  const initResult = await client.initialize(initializationOptions);
  return { client, project, initResult };
}

function preview(diag: LspDiagnostic): string {
  return String(diag.message).split("\n")[0];
}

test("runs C with value probes and console output on their source lines", { skip: !hasCCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "demo.c");
  const source = [
    "#include <stdio.h>",
    "int main(void) {",
    "  int x = 5;",
    '  const char *name = "Ada";',
    "  int arr[3] = {1, 2, 3};",
    '  printf("x=%d name=%s\\n", x, name);',
    "  x = x + 1;",
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "x = 6") && diags.some((diag) => preview(diag) === "x=5 name=Ada"),
    { timeoutMs: 15_000 },
  );

  assert.equal(preview(requireDiagnostic(snapshot, 2)), "x = 5");
  assert.equal(requireDiagnostic(snapshot, 2).data?.dataType, undefined);
  assert.equal(preview(requireDiagnostic(snapshot, 3)), "name = Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 4)), "arr = [1, 2, 3]");
  assert.equal(preview(requireDiagnostic(snapshot, 5)), "x=5 name=Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 6)), "x = 6");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});

test("defaults to console-only C output and opts into probes at runtime", { skip: !hasCCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    useServerDefaults: true,
    initializationOptions: { easylog: { showValues: false, debounceMs: 25 } },
  });
  const file = path.join(project, "console_only.c");
  const source = [
    "#include <stdio.h>",
    "int main(void) {",
    "  int secret = 7;",
    '  printf("visible %d\\n", secret);',
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const hidden = await client.waitForDiagnostics(uri, (diags) => diags.length === 1, {
    timeoutMs: 15_000,
  });
  assert.equal(preview(hidden.diagnostics[0]), "visible 7");
  assert.equal(findDiagnostic(hidden, 2), undefined, "no probe for the declaration by default");

  client.didChangeConfiguration({ easylog: { showValues: true, debounceMs: 25 } });
  const shown = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 2 && diags.some((diag) => preview(diag) === "secret = 7"),
    { afterSeq: hidden.seq, timeoutMs: 15_000 },
  );
  assert.equal(preview(requireDiagnostic(shown, 2)), "secret = 7");
  assert.equal(preview(requireDiagnostic(shown, 3)), "visible 7");

  client.didChangeConfiguration({ easylog: { showValues: false, debounceMs: 25 } });
  const hiddenAgain = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && preview(diags[0]) === "visible 7",
    { afterSeq: shown.seq, timeoutMs: 15_000 },
  );
  assert.equal(findDiagnostic(hiddenAgain, 2), undefined);
});

test("reports C compile errors at the original source line", { skip: !hasCCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "broken.c");
  const source = [
    "#include <stdio.h>",
    "int main(void) {",
    "  int x = 5",
    '  printf("%d\\n", x);',
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 15_000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "compile error diagnostic is present");
  assert.equal(error.range.start.line, 2);
  assert.match(preview(error), /^error: /);
  assert.doesNotMatch(error.message, /__easylog_/);
  assert.equal(findDiagnostic(snapshot, 3), undefined, "no code runs when compilation fails");
});

test("reports C runtime failures at the last executed line", { skip: !hasCCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "failure.c");
  const source = [
    "#include <stdio.h>",
    "int main(void) {",
    '  printf("before\\n");',
    '  fprintf(stderr, "boom from c\\n");',
    "  return 2;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1 && /finished with exit code 2/.test(diag.message)),
    { timeoutMs: 15_000 },
  );
  const errors = snapshot.diagnostics.filter((diag) => diag.severity === 1);
  assert.equal(errors.length, 1, "stderr and exit status on the same line merge into one diagnostic");
  assert.equal(errors[0].range.start.line, 4, "attributed to the last executed statement");
  assert.match(errors[0].message, /^boom from c/);
  assert.match(errors[0].message, /finished with exit code 2/);
  assert.equal(preview(requireDiagnostic(snapshot, 2)), "before");
});

test("stops a blocking C program after timeoutMs and recovers on edit", { skip: !hasCCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 400, syncTimeoutMs: 3000 },
  });
  const file = path.join(project, "loop.c");
  const source = [
    "#include <stdio.h>",
    "int main(void) {",
    '  printf("started\\n");',
    "  for (;;) {}",
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const timedOut = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.some(
        (diag) => diag.severity === 1 && diag.message.includes("Execution timed out after 400ms"),
      ),
    { timeoutMs: 15_000 },
  );
  const error = timedOut.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.equal(error.range.start.line, 0);
  assert.match(preview(error), /Execution timed out after 400ms/);
  assert.equal(preview(requireDiagnostic(timedOut, 2)), "started");

  client.didChange(
    uri,
    ['#include <stdio.h>', "int main(void) {", '  printf("after %d\\n", 42);', "  return 0;", "}", ""].join("\n"),
    2,
  );
  const recovered = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && diags[0].severity === 4 && preview(diags[0]) === "after 42",
    { minVersion: 2, afterSeq: timedOut.seq, timeoutMs: 15_000 },
  );
  assert.equal(recovered.version, 2);
  await sleep(100);
});

test("fails loudly when EASYLOG_CC points at a missing compiler instead of falling back", { skip: !hasCCompiler }, async (t) => {
  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-missing-cc-"));
  t.after(() => fs.rmSync(missingDir, { recursive: true, force: true }));
  const { client, project } = await withClient(t, {
    env: { EASYLOG_CC: path.join(missingDir, "missing-easylog-cc") },
    initializationOptions: { debounceMs: 20 },
  });
  const file = path.join(project, "missing.c");
  const uri = client.didOpen(file, ['#include <stdio.h>', "int main(void) {", '  printf("hi\\n");', "  return 0;", "}", ""].join("\n"));

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "compiler error diagnostic is present");
  assert.equal(preview(error), "EasyLog runner stopped unexpectedly");
  assert.match(error.message, /EASYLOG_CC/);
  assert.match(error.message, /not an executable file/);
});

test("runs C++ with value probes and console output", { skip: !hasCppCompiler }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 8000 },
  });
  const file = path.join(project, "demo.cpp");
  const source = [
    "#include <iostream>",
    "#include <string>",
    "int main() {",
    "  int x = 7;",
    '  std::string name = "Ada";',
    "  int arr[3] = {1, 2, 3};",
    '  std::cout << "hello " << name << " " << x << "\\n";',
    "  x *= 2;",
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "hello Ada 7") && diags.some((diag) => preview(diag) === "x = 14"),
    { timeoutMs: 20_000 },
  );

  assert.equal(preview(requireDiagnostic(snapshot, 3)), "x = 7");
  assert.equal(preview(requireDiagnostic(snapshot, 4)), "name = Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 5)), "arr = [1, 2, 3]");
  assert.equal(preview(requireDiagnostic(snapshot, 6)), "hello Ada 7");
  assert.equal(preview(requireDiagnostic(snapshot, 7)), "x = 14");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});

test("fails loudly when EASYLOG_CXX points at a missing compiler", { skip: !hasCppCompiler }, async (t) => {
  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-missing-cxx-"));
  t.after(() => fs.rmSync(missingDir, { recursive: true, force: true }));
  const { client, project } = await withClient(t, {
    env: { EASYLOG_CXX: path.join(missingDir, "missing-easylog-cxx") },
    initializationOptions: { debounceMs: 20 },
  });
  const file = path.join(project, "missing.cpp");
  const uri = client.didOpen(file, ['#include <iostream>', "int main() {", '  std::cout << "hi\\n";', "  return 0;", "}", ""].join("\n"));

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "compiler error diagnostic is present");
  assert.match(error.message, /EASYLOG_CXX/);
  assert.match(error.message, /not an executable file/);
});
