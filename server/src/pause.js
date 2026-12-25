"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Pause markers and the global disable switch are small marker files created
// and removed by `bin/easylog-toggle` (run from a Zed task). State lives
// outside Zed so it survives editor restarts.
const PAUSE_DIR = envPath("EASYLOG_PAUSE_DIR", path.join(os.homedir(), ".easylog", "paused"));
const GLOBAL_DISABLE_FILE = envPath(
  "EASYLOG_DISABLED_FILE",
  path.join(path.dirname(PAUSE_DIR), "disabled"),
);

const PAUSE_POLL_MS = positiveNumber(process.env.EASYLOG_PAUSE_POLL_MS, 150);

function envPath(name, fallback) {
  const raw = process.env[name];
  return raw && raw.trim() ? raw.trim() : fallback;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function ensurePauseDir() {
  try {
    fs.mkdirSync(PAUSE_DIR, { recursive: true });
  } catch (error) {
    return error;
  }
  return null;
}

/** Marker files for a document path (resolved and canonical forms). */
function markerPaths(filename) {
  const resolved = path.resolve(filename);
  const candidates = new Set([resolved]);
  try {
    // Same canonical form as bin/easylog-toggle: real parent folder + name.
    candidates.add(path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved)));
  } catch (error) {
    // Directory unavailable (e.g. unsaved file); keep the resolved path.
  }

  return Array.from(candidates, (candidate) => {
    const key = crypto.createHash("sha256").update(candidate, "utf8").digest("hex").slice(0, 32);
    return path.join(PAUSE_DIR, key);
  });
}

function isPaused(filename) {
  return markerPaths(filename).some((marker) => fs.existsSync(marker));
}

function isGloballyDisabled() {
  return fs.existsSync(GLOBAL_DISABLE_FILE);
}

module.exports = { PAUSE_POLL_MS, ensurePauseDir, isGloballyDisabled, isPaused };
