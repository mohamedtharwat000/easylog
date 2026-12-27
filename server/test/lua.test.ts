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
} from "./helpers";
import type { LspDiagnostic } from "./helpers";

const canRunLua = runtimeCached("wasmoon");

interface WithLuaClientOptions {
  env?: Record<string, string | undefined>;
  initializationOptions?: Record<string, unknown>;
}

async function withClient(t: TestContext, options: WithLuaClientOptions = {}) {
  const project = makeProject();
  const client = new LspClient({
    cwd: project,
    env: {
      EASYLOG_PAUSE_DIR: path.join(project, ".easylog-paused"),
      EASYLOG_PAUSE_POLL_MS: "20",
      ...(options.env || {}),
    },
  });
  t.after(async () => {
    await client.stop();
    fs.rmSync(project, { recursive: true, force: true });
  });
  await client.initialize({ showValues: true, debounceMs: 20, ...(options.initializationOptions || {}) });
  return { client, project };
}

function preview(diag: LspDiagnostic): string {
  return String(diag.message).split("\n")[0];
}

test("runs Lua with value probes, logs, and top-level errors", { skip: !canRunLua }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { timeoutMs: 5000 },
  });
  const file = path.join(project, "demo.lua");
  const source = [
    "local x = 5",
    'local items = { 1, 2, "three" }',
    'print("hi", x)',
    "for i = 1, 2 do",
    '  print("loop", i)',
    "end",
    "x = x + 1",
    "",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.some((diag) => preview(diag) === "x = 6") &&
      diags.some((diag) => diag.range.start.line === 4 && preview(diag).includes("loop  2")),
    { timeoutMs: 15_000 },
  );
  assert.equal(preview(requireDiagnostic(snapshot, 0)), "x = 5");
  assert.equal(preview(requireDiagnostic(snapshot, 1)), 'items = { 1, 2, "three" }');
  assert.equal(preview(requireDiagnostic(snapshot, 2)), "hi  5");
  assert.match(preview(requireDiagnostic(snapshot, 4)), /loop  1.*loop  2/);
  assert.equal(preview(requireDiagnostic(snapshot, 6)), "x = 6");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);

  client.didChange(
    uri,
    ['local ok = 1', 'error("lua boom")', 'print("unreachable")', ""].join("\n"),
    2,
  );
  const failing = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { minVersion: 2, afterSeq: snapshot.seq, timeoutMs: 15_000 },
  );
  const error = failing.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "runtime error event is emitted");
  assert.equal(error.range.start.line, 1);
  assert.match(preview(error), /lua boom/);
  assert.ok(!failing.diagnostics.some((diag) => preview(diag).includes("unreachable")));
});

test("console-only Lua runs without probes and ignores legacy EASYLOG_LUA overrides", { skip: !canRunLua }, async (t) => {
  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-missing-lua-"));
  t.after(() => fs.rmSync(missingDir, { recursive: true, force: true }));
  const { client, project } = await withClient(t, {
    env: { EASYLOG_LUA: path.join(missingDir, "missing-easylog-lua") },
    initializationOptions: { showValues: false, timeoutMs: 5000 },
  });
  const file = path.join(project, "console.lua");
  const uri = client.didOpen(file, 'local secret = 7\nprint("visible", secret)\n');

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "visible  7"),
    { timeoutMs: 15_000 },
  );
  assert.equal(preview(requireDiagnostic(snapshot, 1)), "visible  7");
  assert.equal(findDiagnostic(snapshot, 0), undefined, "no probes without showValues");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});

test("stops a blocking Lua script after syncTimeoutMs and recovers on edit", { skip: !canRunLua }, async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 2000, syncTimeoutMs: 350 },
  });
  const file = path.join(project, "hang.lua");
  const uri = client.didOpen(file, ["local started = 1", "while true do end", ""].join("\n"));

  const timedOut = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 15_000 },
  );
  const error = timedOut.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.match(preview(error), /Execution timed out after 350ms/);

  client.didChange(uri, 'print("after")\n', 2);
  const recovered = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.length === 1 && diags[0].severity === 4 && preview(diags[0]) === "after",
    { minVersion: 2, afterSeq: timedOut.seq, timeoutMs: 15_000 },
  );
  assert.equal(recovered.version, 2);
  assert.equal(recovered.diagnostics.length, 1);
});
