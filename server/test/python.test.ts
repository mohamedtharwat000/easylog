import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import {
  LspClient,
  diagnosticText,
  findDiagnostic,
  makeProject,
  requireDiagnostic,
  runtimeCached,
  sleep,
} from "./helpers";
import type { LspDiagnostic } from "./helpers";

interface WithPythonClientOptions {
  files?: Record<string, string>;
  env?: Record<string, string | undefined>;
  useServerDefaults?: boolean;
  initializationOptions?: Record<string, unknown>;
}

async function withClient(t: TestContext, options: WithPythonClientOptions = {}) {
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

const canRunPython = runtimeCached("pyodide");

test("runs Python console output and value probes with JSON and Python fences", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "demo.py");
  const source = [
    'name = "Ada"',
    "items = [1, 2, 3]",
    'data = {"ok": True, "n": 2}',
    'print("items:", items)',
    "print(data)",
    'print("hello", name)',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 6 && diags.every((diag) => diag.severity === 4),
    { timeoutMs: 8000 },
  );

  const name = requireDiagnostic(snapshot, 0);
  assert.equal(preview(name), "name = 'Ada'");
  assert.equal(name.data?.dataType, "str");
  // The expanded detail ("name = 'Ada'") matches the compact preview, so no
  // redundant code fence is added for plain text values.
  assert.equal(name.message, "name = 'Ada'");

  const items = requireDiagnostic(snapshot, 1);
  assert.equal(preview(items), "items = [1, 2, 3]");
  assert.equal(items.data?.dataType, "list");
  assert.match(items.message, /```json\nitems = \[\n  1,\n  2,\n  3\n\]\n```/);

  const data = requireDiagnostic(snapshot, 2);
  assert.equal(preview(data), "data = {'ok': True, 'n': 2}");
  assert.equal(data.data?.dataType, "dict");
  assert.match(data.message, /```json\ndata = \{\n  "ok": true,\n  "n": 2\n\}\n```/);

  const printedItems = requireDiagnostic(snapshot, 3);
  assert.equal(preview(printedItems), "items: [1, 2, 3]");
  assert.equal(printedItems.data?.dataType, "str · list");
  assert.match(printedItems.message, /```python\nitems: \[1, 2, 3\]\n```/);

  const printedData = requireDiagnostic(snapshot, 4);
  assert.equal(preview(printedData), "{'ok': True, 'n': 2}");
  assert.equal(printedData.data?.dataType, "dict");
  assert.match(printedData.message, /```json\n\{\n  "ok": true,\n  "n": 2\n\}\n```/);

  const printedName = requireDiagnostic(snapshot, 5);
  assert.equal(preview(printedName), "hello Ada");
  assert.equal(printedName.data?.dataType, "str");
  assert.match(printedName.message, /```python\nhello Ada\n```/);
});

test("defaults to console-only Python output and can opt into probes at runtime", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    useServerDefaults: true,
    initializationOptions: { "easylog": { showValues: false, debounceMs: 25 } },
  });
  const file = path.join(project, "console_only.py");
  const uri = client.didOpen(file, 'secret = 7\nprint("visible", secret)\n');

  const hidden = await client.waitForDiagnostics(uri, (diags) => diags.length === 1, {
    timeoutMs: 8000,
  });
  assert.equal(preview(hidden.diagnostics[0]), "visible 7");
  assert.equal(findDiagnostic(hidden, 0), undefined, "no probe for the assignment by default");

  client.didChangeConfiguration({
    "easylog": { showValues: true, debounceMs: 25 },
  });
  const shown = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 2 && diags.some((diag) => preview(diag) === "secret = 7"),
    { afterSeq: hidden.seq, timeoutMs: 8000 },
  );
  assert.equal(preview(requireDiagnostic(shown, 0)), "secret = 7");
  assert.equal(preview(requireDiagnostic(shown, 1)), "visible 7");

  client.didChangeConfiguration({
    "easylog": { showValues: false, debounceMs: 25 },
  });
  const hiddenAgain = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && preview(diags[0]) === "visible 7",
    { afterSeq: shown.seq, timeoutMs: 8000 },
  );
  assert.equal(findDiagnostic(hiddenAgain, 0), undefined);
});

test("reports Python runtime errors with a range and traceback", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "boom.py");
  const source = [
    "first = 1",
    "def fail():",
    '    raise ValueError("bad value")',
    "fail()",
    'print("unreachable")',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.source, "EasyLog");
  assert.equal(error.range.start.line, 2, "points at the raise statement");
  assert.ok(
    error.range.end.line > error.range.start.line ||
      error.range.end.character > error.range.start.character,
    "error diagnostic has a non-empty range for the squiggle",
  );
  assert.match(preview(error), /^ValueError: bad value/);
  assert.match(error.message, /boom\.py/);
  assert.match(error.message, /in fail/);
  assert.equal(preview(requireDiagnostic(snapshot, 0)), "first = 1");
  assert.ok(!diagnosticText(snapshot).includes("unreachable"));
});

test("reports Python syntax errors with a code frame", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "syntax.py");
  const source = ["ok = 1", "broken =", "after = 2"].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1 && /^SyntaxError:/.test(preview(diag))),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "syntax error diagnostic is present");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /^SyntaxError:/);
  assert.match(error.message, /broken =/);
  assert.equal(findDiagnostic(snapshot, 0), undefined, "no code executes when parsing fails");
});

test("supports Python top-level await and background asyncio tasks", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 3000 },
  });
  const file = path.join(project, "async_tasks.py");
  const source = [
    "import asyncio",
    'start = "go"',
    "async def work():",
    "    await asyncio.sleep(0.05)",
    '    print("awaited", 42)',
    "    return 42",
    "task = asyncio.create_task(work())",
    "result = await task",
    'print("result", result)',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => {
      const line8 = diags.find((diag) => diag.range.start.line === 8);
      return Boolean(line8 && preview(line8) === "result 42");
    },
    { timeoutMs: 8000 },
  );
  assert.equal(preview(requireDiagnostic(snapshot, 1)), "start = 'go'");
  assert.match(preview(requireDiagnostic(snapshot, 6)), /^task = /);
  assert.equal(preview(requireDiagnostic(snapshot, 7)), "result = 42");
  assert.equal(requireDiagnostic(snapshot, 7).data?.dataType, "int");
  assert.ok(diagnosticText(snapshot).includes("awaited 42"));
  assert.equal(
    snapshot.diagnostics.some((diag) => diag.severity === 1),
    false,
    "async Python run completes without error",
  );

  await sleep(150);
  const final = client.diagnostics.get(uri);
  assert.ok(final);
  assert.ok(!diagnosticText(final).includes("timed out"));
  assert.ok(!diagnosticText(final).includes("stopped waiting"));
});

test("times out a never-resolving Python top-level await with timeoutMs", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 400, syncTimeoutMs: 2000 },
  });
  const file = path.join(project, "hang.py");
  const source = [
    "started = 1",
    "import asyncio",
    "await asyncio.sleep(30)",
    'print("never")',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.some(
        (diag) => diag.severity === 1 && diag.message.includes("top-level code did not finish"),
      ),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.equal(error.range.start.line, 0);
  assert.match(preview(error), /Execution timed out after 400ms/);
  assert.match(error.message, /started = 1/);
  assert.ok(!diagnosticText(snapshot).includes("never"));
});

test("kills stuck synchronous Python code after syncTimeoutMs and recovers on edit", { skip: !canRunPython }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, syncTimeoutMs: 350, timeoutMs: 2000 },
  });
  const file = path.join(project, "loop.py");
  const uri = client.didOpen(file, "before = 1\nwhile True:\n    pass\n");

  const timedOut = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.some(
        (diag) =>
          diag.severity === 1 && diag.message.includes("Execution timed out after 350ms"),
      ),
    { timeoutMs: 8000 },
  );
  const error = timedOut.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.match(preview(error), /Execution timed out after 350ms/);
  assert.match(error.message, /infinite loop|blocking/i);

  const previousSeq = timedOut.seq;
  client.didChange(uri, "after = 123\n", 2);
  const recovered = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.length === 1 &&
      diags[0].severity === 4 &&
      preview(diags[0]) === "after = 123",
    { minVersion: 2, afterSeq: previousSeq, timeoutMs: 15_000 },
  );
  assert.equal(recovered.version, 2);
  assert.equal(recovered.diagnostics.length, 1);
});

test("imports local Python modules from the document folder", { skip: !canRunPython }, async (t) => {
  const files = {
    "src/helper.py": [
      "VALUE = 41",
      "def double(n):",
      "    return n * 2",
    ].join("\n"),
    "src/app.py": [
      "import helper",
      'print("helper", helper.double(helper.VALUE))',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, {
    files,
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "src", "app.py");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "helper 82"),
    { timeoutMs: 8000 },
  );
  assert.equal(requireDiagnostic(snapshot, 1).severity, 4);
});

test("skips Python stub files and installed package directories", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
  });

  const stub = path.join(project, "types.pyi");
  const stubUri = client.didOpen(stub, "value = 1\n");
  const stubSnapshot = await client.waitForDiagnostics(
    stubUri,
    (diags) => diags.length === 0,
    { minVersion: 1 },
  );
  assert.equal(stubSnapshot.diagnostics.length, 0);

  const installed = path.join(project, "site-packages", "pkg", "mod.py");
  const installedUri = client.didOpen(installed, "value = 2\n");
  const installedSnapshot = await client.waitForDiagnostics(
    installedUri,
    (diags) => diags.length === 0,
    { minVersion: 1 },
  );
  assert.equal(installedSnapshot.diagnostics.length, 0);
});

test("ignores legacy EASYLOG_PYTHON overrides and uses Pyodide", { skip: !canRunPython }, async (t) => {
  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-missing-python-"));
  t.after(() => fs.rmSync(missingDir, { recursive: true, force: true }));
  const { client, project } = await withClient(t, {
    env: { EASYLOG_PYTHON: path.join(missingDir, "missing-easylog-python3") },
    initializationOptions: { debounceMs: 20 },
  });
  const file = path.join(project, "ignored.py");
  const uri = client.didOpen(file, 'print("hi")\n');

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "hi"),
    { timeoutMs: 15_000 },
  );
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});
