import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FILE_START = "start";
const FILE_STOP = "stop";

export type FileOverride = typeof FILE_START | typeof FILE_STOP | null;
export type StartStop = "started" | "stopped";

export interface PauseStore {
  pollMs: number;
  pauseDir: string;
  disabledFile: string;
  ensurePauseDir(): Error | null;
  fileOverride(filename: string): FileOverride;
  isGloballyDisabled(): boolean;
  isPaused(filename: string): boolean;
  startFile(filename: string): "started";
  stopFile(filename: string): "stopped";
  startGlobal(): "started";
  stopGlobal(): "stopped";
}

function envPath(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const raw = env[name];
  return raw && raw.trim() ? raw.trim() : fallback;
}

function positiveNumber(value: unknown, fallback: number): number {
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
export function createPauseStore(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): PauseStore {
  const pauseDir = envPath(env, "EASYLOG_PAUSE_DIR", path.join(os.homedir(), ".easylog", "paused"));
  const disabledFile = envPath(
    env,
    "EASYLOG_DISABLED_FILE",
    path.join(path.dirname(pauseDir), "disabled"),
  );
  const pollMs = positiveNumber(env.EASYLOG_PAUSE_POLL_MS, 150);

  function canonicalPath(filename: string): string {
    const resolved = path.resolve(filename);
    try {
      // Matches bin/easylog-toggle: real parent folder + file name.
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch (error) {
      // Directory unavailable (e.g. unsaved file); keep the resolved path.
      return resolved;
    }
  }

  function normalizeForHash(value: string): string {
    // Windows paths are case-insensitive; normalize so drive-letter and folder
    // casing differences between editors and the CLI share one marker.
    return platform === "win32" ? value.toLowerCase() : value;
  }

  function markerPath(canonical: string): string {
    const key = crypto
      .createHash("sha256")
      .update(normalizeForHash(canonical), "utf8")
      .digest("hex")
      .slice(0, 32);
    return path.join(pauseDir, key);
  }

  // Canonical marker first (same as bin/easylog-toggle), then resolved fallback.
  function markerPaths(filename: string): string[] {
    const resolved = path.resolve(filename);
    return Array.from(new Set([canonicalPath(resolved), resolved]), markerPath);
  }

  function ensurePauseDir(): Error | null {
    try {
      fs.mkdirSync(pauseDir, { recursive: true });
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
    return null;
  }

  function clearFileOverrides(): void {
    fs.rmSync(pauseDir, { recursive: true, force: true });
  }

  function fileOverride(filename: string): FileOverride {
    for (const marker of markerPaths(filename)) {
      let contents: string;
      try {
        contents = fs.readFileSync(marker, "utf8");
      } catch (error) {
        continue;
      }
      const firstLine = (contents.split(/\r?\n/, 1)[0] || "").trim().toLowerCase();
      // Old toggle markers stored the file path; treat them as stopped.
      return firstLine === FILE_START ? FILE_START : FILE_STOP;
    }
    return null;
  }

  function isGloballyDisabled(): boolean {
    return fs.existsSync(disabledFile);
  }

  /** Effective state: an explicit file override wins over the global switch. */
  function isPaused(filename: string): boolean {
    const override = fileOverride(filename);
    if (override === FILE_START) return false;
    if (override === FILE_STOP) return true;
    return isGloballyDisabled();
  }

  function setFileOverride(filename: string, state: typeof FILE_START | typeof FILE_STOP): void {
    const markers = markerPaths(filename);
    fs.mkdirSync(pauseDir, { recursive: true });
    for (const marker of markers) fs.rmSync(marker, { force: true });
    fs.writeFileSync(markers[0], `${state}\n`);
  }

  function startFile(filename: string): "started" {
    setFileOverride(filename, FILE_START);
    return "started";
  }

  function stopFile(filename: string): "stopped" {
    setFileOverride(filename, FILE_STOP);
    return "stopped";
  }

  function startGlobal(): "started" {
    // Clear per-file overrides first so a polling server never sees a stale
    // "stop" marker after the global switch turns on.
    clearFileOverrides();
    fs.rmSync(disabledFile, { force: true });
    return "started";
  }

  function stopGlobal(): "stopped" {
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

export const PAUSE_POLL_MS = store.pollMs;
export const ensurePauseDir = store.ensurePauseDir;
export const fileOverride = store.fileOverride;
export const isGloballyDisabled = store.isGloballyDisabled;
export const isPaused = store.isPaused;
export const startFile = store.startFile;
export const stopFile = store.stopFile;
export const startGlobal = store.startGlobal;
export const stopGlobal = store.stopGlobal;
