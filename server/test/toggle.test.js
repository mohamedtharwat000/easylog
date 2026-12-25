"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCRIPT = path.join(__dirname, "..", "..", "bin", "easylog-toggle");

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-toggle-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const pauseDir = path.join(root, "paused");
  fs.mkdirSync(project, { recursive: true });
  return { root, project, pauseDir };
}

function runToggle(pauseDir, args) {
  const env = { ...process.env, EASYLOG_PAUSE_DIR: pauseDir };
  return spawnSync("/bin/sh", [SCRIPT, ...args], { env, encoding: "utf8" });
}

function marker(pauseDir, canonicalPath) {
  const key = crypto.createHash("sha256").update(canonicalPath, "utf8").digest("hex").slice(0, 32);
  return path.join(pauseDir, key);
}

test("easylog-toggle creates and removes a pause marker for a file", (t) => {
  const { project, pauseDir } = setup(t);
  const file = path.join(project, "demo.ts");
  fs.writeFileSync(file, "const x = 1;\n", "utf8");
  const canonical = fs.realpathSync(file);

  const paused = runToggle(pauseDir, [file]);
  assert.equal(paused.status, 0, paused.stderr);
  assert.match(paused.stdout, /paused/i);
  const fileMarker = marker(pauseDir, canonical);
  assert.ok(fs.existsSync(fileMarker));
  assert.equal(fs.readFileSync(fileMarker, "utf8"), `${file}\n`);

  const resumed = runToggle(pauseDir, [file]);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /resumed/i);
  assert.ok(!fs.existsSync(fileMarker));
});

test("easylog-toggle canonicalizes symlinked folders so both paths share a marker", (t) => {
  const { project, pauseDir } = setup(t);
  const realDir = path.join(project, "real");
  fs.mkdirSync(realDir, { recursive: true });
  const realFile = path.join(realDir, "shared.js");
  fs.writeFileSync(realFile, "console.log(1);\n", "utf8");
  const linkDir = path.join(project, "link");
  fs.symlinkSync(realDir, linkDir, "dir");

  runToggle(pauseDir, [path.join(linkDir, "shared.js")]);
  const canonical = path.join(fs.realpathSync(realDir), "shared.js");
  assert.ok(fs.existsSync(marker(pauseDir, canonical)));

  // Toggling through the other path resumes the same file.
  runToggle(pauseDir, [realFile]);
  assert.ok(!fs.existsSync(marker(pauseDir, canonical)));
});

test("easylog-toggle works for a file not yet saved to disk", (t) => {
  const { project, pauseDir } = setup(t);
  const file = path.join(project, "untitled.js");
  const result = runToggle(pauseDir, [file]);
  assert.equal(result.status, 0, result.stderr);
  const canonical = path.join(fs.realpathSync(project), "untitled.js");
  assert.ok(fs.existsSync(marker(pauseDir, canonical)));
});

test("easylog-toggle rejects a missing file argument", (t) => {
  const { pauseDir } = setup(t);
  const result = runToggle(pauseDir, []);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /usage/);
});

test("easylog-toggle script is executable", () => {
  assert.ok(fs.statSync(SCRIPT).mode & 0o111, "bin/easylog-toggle should have an executable bit");
  const env = { ...process.env, EASYLOG_PAUSE_DIR: path.join(os.tmpdir(), "easylog-toggle-unused") };
  const result = spawnSync(SCRIPT, [], { env, encoding: "utf8" });
  assert.match(result.stderr, /usage/);
});
