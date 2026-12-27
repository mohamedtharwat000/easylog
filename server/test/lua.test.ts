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
} from "./helpers";
import type { LspDiagnostic } from "./helpers";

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

/**
 * A stand-in system Lua that satisfies `lua -v` and speaks the runner
 * protocol, so the native Lua path can be exercised without installing Lua.
 */
function makeFakeLua(t: TestContext, options: { version?: string; behavior?: "run" | "invalid" | "hang" } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-fake-lua-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scriptPath = path.join(dir, "fake-lua.js");
  const behavior = options.behavior || "run";
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "-v") {
  console.log(${JSON.stringify(options.version || "Lua 5.4.6  Copyright (C) Lua.org")});
  process.exit(0);
}
if (${JSON.stringify(behavior)} === "hang") {
  setTimeout(() => {}, 60000);
  return;
}
const id = Number(args[2]);
const code = require("node:fs").readFileSync(args[1], "utf8");
const hasProbes = code.includes("__easylog_probe");
const emit = (message) => process.stdout.write("\\x1e" + JSON.stringify(message) + "\\n");
console.log("plain lua stdout");
emit({
  type: "events",
  id,
  events: [
    ...(hasProbes
      ? [{ kind: "value", line: 2, column: 0, name: "x", preview: "x = 5", text: "5", textLanguage: "lua", dataType: "number" }]
      : []),
    { kind: "log", line: 1, column: 0, method: "log", preview: "probes=" + (hasProbes ? "yes" : "no"), text: "probes=" + (hasProbes ? "yes" : "no"), textLanguage: "text", dataType: "string" },
  ],
});
emit({ type: "topLevelSettled", id });
emit({ type: "settled", id });
`;
  fs.writeFileSync(scriptPath, script, "utf8");
  const wrapperPath = path.join(dir, "lua");
  fs.writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
    { mode: 0o755 },
  );
  return wrapperPath;
}

test("runs Lua through a system interpreter and reports events", { skip: process.platform === "win32" }, async (t) => {
  const lua = makeFakeLua(t);
  const { client, project } = await withClient(t, {
    env: { EASYLOG_LUA: lua },
    initializationOptions: { timeoutMs: 5000 },
  });
  const file = path.join(project, "demo.lua");
  const uri = client.didOpen(file, ["local x = 5", 'print("hello", x)', ""].join("\n"));

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "probes=yes"),
    { timeoutMs: 8000 },
  );
  assert.equal(preview(requireDiagnostic(snapshot, 0)), "plain lua stdout");
  assert.equal(preview(requireDiagnostic(snapshot, 1)), "probes=yes");
  assert.equal(preview(requireDiagnostic(snapshot, 2)), "x = 5");
  assert.equal(snapshot.diagnostics.some((diag) => diag.severity === 1), false);
});

test("console-only Lua runs still report logs without probes", { skip: process.platform === "win32" }, async (t) => {
  const lua = makeFakeLua(t);
  const { client, project } = await withClient(t, {
    env: { EASYLOG_LUA: lua },
    initializationOptions: { showValues: false, timeoutMs: 5000 },
  });
  const file = path.join(project, "console.lua");
  const uri = client.didOpen(file, 'print("visible")\n');

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "probes=no"),
    { timeoutMs: 8000 },
  );
  assert.equal(preview(requireDiagnostic(snapshot, 0)), "plain lua stdout");
  assert.equal(findDiagnostic(snapshot, 2), undefined, "no probes are emitted without showValues");
});

test("reports a broken EASYLOG_LUA override instead of using the fallback", { skip: process.platform === "win32" }, async (t) => {
  const lua = makeFakeLua(t, { version: "Lua 5.1.5" });
  const { client, project } = await withClient(t, {
    env: { EASYLOG_LUA: lua },
  });
  const file = path.join(project, "old.lua");
  const uri = client.didOpen(file, 'print("hi")\n');

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "Lua override error diagnostic is present");
  assert.equal(preview(error), "EasyLog runner stopped unexpectedly");
  assert.match(error.message, /EASYLOG_LUA/);
  assert.match(error.message, /not a working Lua 5\.2\+ interpreter/);
});

test("stops a blocking native Lua script after timeoutMs", { skip: process.platform === "win32" }, async (t) => {
  const lua = makeFakeLua(t, { behavior: "hang" });
  const { client, project } = await withClient(t, {
    env: { EASYLOG_LUA: lua },
    initializationOptions: { timeoutMs: 300, syncTimeoutMs: 3000 },
  });
  const file = path.join(project, "hang.lua");
  const uri = client.didOpen(file, ["local started = 1", "while true do end", ""].join("\n"));

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1),
    { timeoutMs: 8000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.match(preview(error), /Execution timed out after 300ms/);
  assert.match(error.message, /top-level code did not finish|Lua script did not finish/);
});
