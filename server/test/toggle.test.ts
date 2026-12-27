import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import { createPauseStore } from "../../shared/pause";

const SCRIPT = path.join(__dirname, "..", "..", "bin", "easylog-toggle");

function setup(t: TestContext): { root: string; project: string; pauseDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-toggle-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const pauseDir = path.join(root, "paused");
  fs.mkdirSync(project, { recursive: true });
  return { root, project, pauseDir };
}

function runToggle(pauseDir: string, args: string[]) {
  const env = { ...process.env, EASYLOG_PAUSE_DIR: pauseDir };
  // Node runs the CLI the same way on macOS, Linux, and Windows.
  return spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8" });
}

function marker(pauseDir: string, canonicalPath: string): string {
  const key = crypto.createHash("sha256").update(canonicalPath, "utf8").digest("hex").slice(0, 32);
  return path.join(pauseDir, key);
}

test("start-file and stop-file write explicit, idempotent per-file overrides", (t) => {
  const { project, pauseDir } = setup(t);
  const file = path.join(project, "demo.ts");
  fs.writeFileSync(file, "const x = 1;\n", "utf8");
  const canonical = fs.realpathSync(file);
  const fileMarker = marker(pauseDir, canonical);

  const stopped = runToggle(pauseDir, ["stop-file", file]);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.match(stopped.stdout, /stopped for/i);
  assert.equal(fs.readFileSync(fileMarker, "utf8"), "stop\n");

  // Repeating stop keeps the same stopped marker.
  const stoppedAgain = runToggle(pauseDir, ["stop-file", file]);
  assert.equal(stoppedAgain.status, 0, stoppedAgain.stderr);
  assert.equal(fs.readFileSync(fileMarker, "utf8"), "stop\n");

  const started = runToggle(pauseDir, ["start-file", file]);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /started for/i);
  assert.equal(fs.readFileSync(fileMarker, "utf8"), "start\n");

  const startedAgain = runToggle(pauseDir, ["start-file", file]);
  assert.equal(startedAgain.status, 0, startedAgain.stderr);
  assert.equal(fs.readFileSync(fileMarker, "utf8"), "start\n");
});

test("start-file and stop-file canonicalize symlinked folders to one marker", (t) => {
  const { project, pauseDir } = setup(t);
  const realDir = path.join(project, "real");
  fs.mkdirSync(realDir, { recursive: true });
  const realFile = path.join(realDir, "shared.js");
  fs.writeFileSync(realFile, "console.log(1);\n", "utf8");
  const linkDir = path.join(project, "link");
  fs.symlinkSync(realDir, linkDir, "dir");

  runToggle(pauseDir, ["stop-file", path.join(linkDir, "shared.js")]);
  const canonical = path.join(fs.realpathSync(realDir), "shared.js");
  assert.equal(fs.readFileSync(marker(pauseDir, canonical), "utf8"), "stop\n");

  // Starting through the other path updates the same marker.
  runToggle(pauseDir, ["start-file", realFile]);
  assert.equal(fs.readFileSync(marker(pauseDir, canonical), "utf8"), "start\n");
});

test("stop-file works for a file not yet saved to disk", (t) => {
  const { project, pauseDir } = setup(t);
  const file = path.join(project, "untitled.js");
  const result = runToggle(pauseDir, ["stop-file", file]);
  assert.equal(result.status, 0, result.stderr);
  const canonical = path.join(fs.realpathSync(project), "untitled.js");
  assert.equal(fs.readFileSync(marker(pauseDir, canonical), "utf8"), "stop\n");
});

test("stop-global and start-global are idempotent global switches", (t) => {
  const { root, pauseDir } = setup(t);
  const disabled = path.join(root, "disabled");

  const off = runToggle(pauseDir, ["stop-global"]);
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /stopped globally/i);
  assert.ok(fs.existsSync(disabled));

  const offAgain = runToggle(pauseDir, ["stop-global"]);
  assert.equal(offAgain.status, 0, offAgain.stderr);
  assert.ok(fs.existsSync(disabled));

  const on = runToggle(pauseDir, ["start-global"]);
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /started globally/i);
  assert.ok(!fs.existsSync(disabled));

  const onAgain = runToggle(pauseDir, ["start-global"]);
  assert.equal(onAgain.status, 0, onAgain.stderr);
  assert.ok(!fs.existsSync(disabled));
});

test("global actions clear per-file overrides; start-file overrides a global stop", (t) => {
  const { root, project, pauseDir } = setup(t);
  const file = path.join(project, "demo.js");
  fs.writeFileSync(file, "console.log(1);\n", "utf8");
  const disabled = path.join(root, "disabled");

  // A per-file start survives only while no global action resets it.
  runToggle(pauseDir, ["stop-global"]);
  const override = runToggle(pauseDir, ["start-file", file]);
  assert.equal(override.status, 0, override.stderr);
  assert.ok(fs.existsSync(disabled), "start-file keeps the global stop marker");
  assert.ok(fs.existsSync(pauseDir), "start-file wrote a per-file override");

  // stop-global clears every override.
  runToggle(pauseDir, ["stop-global"]);
  assert.ok(!fs.existsSync(pauseDir));
  assert.ok(fs.existsSync(disabled));

  // start-global clears the global marker and every old per-file stop.
  runToggle(pauseDir, ["stop-file", file]);
  const all = runToggle(pauseDir, ["start-global"]);
  assert.equal(all.status, 0, all.stderr);
  assert.ok(!fs.existsSync(disabled));
  assert.ok(!fs.existsSync(pauseDir), "start-global removes per-file overrides");
});

test("easylog-toggle respects EASYLOG_DISABLED_FILE", (t) => {
  const { root, pauseDir } = setup(t);
  const custom = path.join(root, "custom-off");
  const env = { ...process.env, EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_DISABLED_FILE: custom };
  const off = spawnSync(process.execPath, [SCRIPT, "stop-global"], { env, encoding: "utf8" });
  assert.equal(off.status, 0, off.stderr);
  assert.ok(fs.existsSync(custom));
});

test("the CLI and the server share the same marker hash", (t) => {
  const { project, pauseDir } = setup(t);
  // Use the real path so only the hash normalization differs.
  const file = path.join(fs.realpathSync(project), "shared.ts");
  fs.writeFileSync(file, "const x = 1;\n", "utf8");

  const started = runToggle(pauseDir, ["start-file", file]);
  assert.equal(started.status, 0, started.stderr);
  const store = createPauseStore({ EASYLOG_PAUSE_DIR: pauseDir });
  assert.equal(store.fileOverride(file), "start");
  assert.equal(store.isPaused(file), false);

  const stopped = runToggle(pauseDir, ["stop-file", file]);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(store.fileOverride(file), "stop");
  assert.equal(store.isPaused(file), true);
});

test("Windows marker hashes ignore drive-letter and folder casing", (t) => {
  const { project, pauseDir } = setup(t);
  const dir = fs.realpathSync(project);
  const file = path.join(dir, "MixedCase.ts");
  fs.writeFileSync(file, "const x = 1;\n", "utf8");
  const canonical = path.join(dir, "MixedCase.ts");
  const expected = crypto
    .createHash("sha256")
    .update(canonical.toLowerCase(), "utf8")
    .digest("hex")
    .slice(0, 32);

  const windowsStore = createPauseStore({ EASYLOG_PAUSE_DIR: pauseDir }, "win32");
  windowsStore.startFile(file);
  assert.equal(fs.readFileSync(path.join(pauseDir, expected), "utf8"), "start\n");
  // Lookups with different casing (e.g. the other editor) find the same marker.
  assert.equal(windowsStore.fileOverride(file.replace("MixedCase", "mixedcase")), "start");
  assert.equal(windowsStore.isPaused(file), false);
});

test("easylog-toggle rejects missing, extra, or legacy arguments", (t) => {
  const { pauseDir } = setup(t);
  for (const args of [
    [],
    ["start-file"],
    ["stop-file"],
    ["start-file", "a.js", "extra"],
    ["stop-file", "a.js", "extra"],
    ["start-global", "extra"],
    ["stop-global", "extra"],
    ["--global"],
    ["--resume-all"],
    ["a.js"],
  ]) {
    const result = runToggle(pauseDir, args);
    assert.notEqual(result.status, 0, `expected failure for ${JSON.stringify(args)}`);
    assert.match(result.stderr, /usage/);
  }
});

test("easylog-toggle is runnable directly on POSIX and through node everywhere", () => {
  const env = { ...process.env, EASYLOG_PAUSE_DIR: path.join(os.tmpdir(), "easylog-toggle-unused") };
  if (process.platform !== "win32") {
    assert.ok(fs.statSync(SCRIPT).mode & 0o111, "bin/easylog-toggle should have an executable bit");
    const direct = spawnSync(SCRIPT, [], { env, encoding: "utf8" });
    assert.match(direct.stderr, /usage/);
  }
  const viaNode = spawnSync(process.execPath, [SCRIPT], { env, encoding: "utf8" });
  assert.match(viaNode.stderr, /usage/);
});
