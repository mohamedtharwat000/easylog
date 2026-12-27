import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import {
  LspClient,
  findDiagnostic,
  makeProject,
  requireDiagnostic,
  runtimeCached,
  sleep,
} from "./helpers";
import type { LspDiagnostic } from "./helpers";

const canRunC = runtimeCached("clang");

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

function missingPath(t: TestContext, prefix: string, name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

test("runs C with value probes and console output on their source lines", { skip: !canRunC }, async (t) => {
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
    { timeoutMs: 20_000 },
  );

  assert.equal(preview(requireDiagnostic(snapshot, 2)), "x = 5");
  assert.equal(requireDiagnostic(snapshot, 2).data?.dataType, undefined);
  assert.equal(preview(requireDiagnostic(snapshot, 3)), "name = Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 4)), "arr = [1, 2, 3]");
  assert.equal(preview(requireDiagnostic(snapshot, 5)), "x=5 name=Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 6)), "x = 6");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});

test("defaults to console-only C output, opts into probes, and ignores legacy EASYLOG_CC", { skip: !canRunC }, async (t) => {
  const { client, project } = await withClient(t, {
    env: { EASYLOG_CC: missingPath(t, "easylog-missing-cc-", "missing-easylog-cc") },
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
    timeoutMs: 20_000,
  });
  assert.equal(preview(hidden.diagnostics[0]), "visible 7");
  assert.equal(findDiagnostic(hidden, 2), undefined, "no probe for the declaration by default");

  client.didChangeConfiguration({ easylog: { showValues: true, debounceMs: 25 } });
  const shown = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 2 && diags.some((diag) => preview(diag) === "secret = 7"),
    { afterSeq: hidden.seq, timeoutMs: 20_000 },
  );
  assert.equal(preview(requireDiagnostic(shown, 2)), "secret = 7");
  assert.equal(preview(requireDiagnostic(shown, 3)), "visible 7");

  client.didChangeConfiguration({ easylog: { showValues: false, debounceMs: 25 } });
  const hiddenAgain = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && preview(diags[0]) === "visible 7",
    { afterSeq: shown.seq, timeoutMs: 20_000 },
  );
  assert.equal(findDiagnostic(hiddenAgain, 2), undefined);
});

test("reports C compile errors at the original source line", { skip: !canRunC }, async (t) => {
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
    { timeoutMs: 20_000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "compile error diagnostic is present");
  assert.equal(error.range.start.line, 2);
  assert.match(preview(error), /^error: /);
  assert.doesNotMatch(error.message, /__easylog_/);
  assert.equal(findDiagnostic(snapshot, 3), undefined, "no code runs when compilation fails");
});

test("reports C runtime failures at the last executed line", { skip: !canRunC }, async (t) => {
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
    { timeoutMs: 20_000 },
  );
  const errors = snapshot.diagnostics.filter((diag) => diag.severity === 1);
  assert.equal(errors.length, 1, "stderr and exit status on the same line merge into one diagnostic");
  assert.equal(errors[0].range.start.line, 4, "attributed to the last executed statement");
  assert.match(errors[0].message, /^boom from c/);
  assert.match(errors[0].message, /finished with exit code 2/);
  assert.equal(preview(requireDiagnostic(snapshot, 2)), "before");
});

test("stops a blocking C program after syncTimeoutMs and recovers on edit", { skip: !canRunC }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 2000, syncTimeoutMs: 350 },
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
        (diag) => diag.severity === 1 && diag.message.includes("Execution timed out after 350ms"),
      ),
    { timeoutMs: 20_000 },
  );
  const error = timedOut.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.equal(error.range.start.line, 0);
  assert.match(preview(error), /Execution timed out after 350ms/);
  assert.equal(findDiagnostic(timedOut, 2), undefined, "output buffered by the WASM runtime is discarded");

  client.didChange(
    uri,
    ['#include <stdio.h>', "int main(void) {", '  printf("after %d\\n", 42);', "  return 0;", "}", ""].join("\n"),
    2,
  );
  const recovered = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && diags[0].severity === 4 && preview(diags[0]) === "after 42",
    { minVersion: 2, afterSeq: timedOut.seq, timeoutMs: 20_000 },
  );
  assert.equal(recovered.version, 2);
  await sleep(100);
});

test("runs C++ with value probes, console output, and ignores legacy EASYLOG_CXX", { skip: !canRunC }, async (t) => {
  const { client, project } = await withClient(t, {
    env: { EASYLOG_CXX: missingPath(t, "easylog-missing-cxx-", "missing-easylog-cxx") },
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
    { timeoutMs: 30_000 },
  );

  assert.equal(preview(requireDiagnostic(snapshot, 3)), "x = 7");
  assert.equal(preview(requireDiagnostic(snapshot, 4)), "name = Ada");
  assert.equal(preview(requireDiagnostic(snapshot, 5)), "arr = [1, 2, 3]");
  assert.equal(preview(requireDiagnostic(snapshot, 6)), "hello Ada 7");
  assert.equal(preview(requireDiagnostic(snapshot, 7)), "x = 14");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});
