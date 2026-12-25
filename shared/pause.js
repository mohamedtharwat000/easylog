"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FILE_START = "start";
const FILE_STOP = "stop";

function envPath(env, name, fallback) {
  const raw = env[name];
  return raw && raw.trim() ? raw.trim() : fallback;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

/**
 * Explicit start/stop state shared by Zed, VS Code, and the terminal CLI.
 *
 * There is one global switch (stopped when `disabled` exists) and an optional
 * per-file override saved in `paused/<hash>`. The override wins over the
 * global switch, so "Start on Current File" also works while EasyLog is
 * stopped globally. Global actions clear every per-file override, which keeps
 * them idempotent and avoids stale markers acting like locks.
 */
function createPauseStore(env = process.env) {
  const pauseDir = envPath(env, "EASYLOG_PAUSE_DIR", path.join(os.homedir(), ".easylog", "paused"));
  const disabledFile = envPath(
    env,
    "EASYLOG_DISABLED_FILE",
    path.join(path.dirname(pauseDir), "disabled"),
  );
  const pollMs = positiveNumber(env.EASYLOG_PAUSE_POLL_MS, 150);

  function canonicalPath(filename) {
    const resolved = path.resolve(filename);
    try {
      // Matches bin/easylog-toggle: real parent folder + file name.
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch (error) {
      // Directory unavailable (e.g. unsaved file); keep the resolved path.
      return resolved;
    }
  }

  function markerPath(canonical) {
    const key = crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 32);
    return path.join(pauseDir, key);
  }

  // Canonical marker first (same as bin/easylog-toggle), then resolved fallback.
  function markerPaths(filename) {
    const resolved = path.resolve(filename);
    return Array.from(new Set([canonicalPath(resolved), resolved]), markerPath);
  }

  function ensurePauseDir() {
    try {
      fs.mkdirSync(pauseDir, { recursive: true });
    } catch (error) {
      return error;
    }
    return null;
  }

  function clearFileOverrides() {
    fs.rmSync(pauseDir, { recursive: true, force: true });
  }

  function fileOverride(filename) {
    for (const marker of markerPaths(filename)) {
      let contents;
      try {
        contents = fs.readFileSync(marker, "utf8");
      } catch (error) {
        continue;
      }
      const firstLine = contents.split(/\r?\n/, 1)[0].trim().toLowerCase();
      // Old toggle markers stored the file path; treat them as stopped.
      return firstLine === FILE_START ? FILE_START : FILE_STOP;
    }
    return null;
  }

  function isGloballyDisabled() {
    return fs.existsSync(disabledFile);
  }

  /** Effective state: an explicit file override wins over the global switch. */
  function isPaused(filename) {
    const override = fileOverride(filename);
    if (override === FILE_START) return false;
    if (override === FILE_STOP) return true;
    return isGloballyDisabled();
  }

  function setFileOverride(filename, state) {
    const markers = markerPaths(filename);
    fs.mkdirSync(pauseDir, { recursive: true });
    for (const marker of markers) fs.rmSync(marker, { force: true });
    fs.writeFileSync(markers[0], `${state}\n`);
  }

  function startFile(filename) {
    setFileOverride(filename, FILE_START);
    return "started";
  }

  function stopFile(filename) {
    setFileOverride(filename, FILE_STOP);
    return "stopped";
  }

  function startGlobal() {
    // Clear per-file overrides first so a polling server never sees a stale
    // "stop" marker after the global switch turns on.
    clearFileOverrides();
    fs.rmSync(disabledFile, { force: true });
    return "started";
  }

  function stopGlobal() {
    fs.mkdirSync(path.dirname(disabledFile), { recursive: true });
    fs.writeFileSync(disabledFile, "");
    clearFileOverrides();
    return "stopped";
  }

  return {
    pollMs,
    pauseDir,
    disabledFile,
    ensurePauseDir,
    fileOverride,
    isGloballyDisabled,
    isPaused,
    startFile,
    stopFile,
    startGlobal,
    stopGlobal,
  };
}

const store = createPauseStore();

module.exports = {
  createPauseStore,
  PAUSE_POLL_MS: store.pollMs,
  ensurePauseDir: store.ensurePauseDir,
  fileOverride: store.fileOverride,
  isGloballyDisabled: store.isGloballyDisabled,
  isPaused: store.isPaused,
  startFile: store.startFile,
  stopFile: store.stopFile,
  startGlobal: store.startGlobal,
  stopGlobal: store.stopGlobal,
};
