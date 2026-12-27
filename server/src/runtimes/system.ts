/**
 * Resolution of optional system runtimes (Lua, C/C++ compilers). A system
 * runtime is always preferred when present; the JS/WASM fallback is used only
 * when no interpreter/compiler is found. An explicit override that points at
 * a broken executable is an error and never falls back silently.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type ToolResolution =
  | { ok: true; command: string }
  | { ok: false; error: string; configured: boolean };

export interface ResolveToolOptions {
  /** Environment variable that overrides discovery, e.g. EASYLOG_LUA. */
  envName: string;
  /** Executable names searched on PATH, in priority order. */
  names: readonly string[];
  /** Validate that a candidate really works (and is the expected runtime). */
  validate: (command: string) => boolean;
  /** Label used in override error messages, e.g. "Lua interpreter". */
  label: string;
  /** Actionable message when nothing is found. */
  missingMessage: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function searchDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const directories = String(env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);
  const extra =
    platform === "win32"
      ? []
      : ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const directory of [...directories, ...extra]) {
    if (seen.has(directory)) continue;
    seen.add(directory);
    result.push(directory);
  }
  return result;
}

/** Run a short probe command, ignoring output; true only on a clean exit. */
export function probeCommand(
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): { ok: boolean; output: string } {
  try {
    const result = spawnSync(command, [...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      windowsHide: true,
    });
    if (result.error) return { ok: false, output: "" };
    const output = `${result.stdout || ""}\n${result.stderr || ""}`;
    return { ok: result.status === 0, output };
  } catch {
    return { ok: false, output: "" };
  }
}

/**
 * Candidate file names for one PATH entry. Windows executables carry a
 * `.exe` suffix, so `clang` must also be tried as `clang.exe` (and an override
 * written as `C:\LLVM\bin\clang` as `clang.exe`).
 */
function executableCandidates(name: string, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [name];
  if (/\.(exe|cmd|bat|com)$/i.test(name)) return [name];
  return [`${name}.exe`, name];
}

export function resolveSystemTool(options: ResolveToolOptions): ToolResolution {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const configured = String(env[options.envName] || "").trim();
  if (configured) {
    let candidate = configured;
    if (fs.existsSync(configured)) {
      candidate = path.resolve(configured);
    } else if (platform === "win32") {
      const withExtension = executableCandidates(configured, platform).find((entry) =>
        fs.existsSync(entry),
      );
      if (withExtension) candidate = path.resolve(withExtension);
    }
    if (!isExecutableFile(candidate)) {
      return {
        ok: false,
        configured: true,
        error: `${options.envName} points to "${configured}", which is not an executable file.`,
      };
    }
    if (!options.validate(candidate)) {
      return {
        ok: false,
        configured: true,
        error: `${options.envName} points to "${configured}", which is not a working ${options.label}.`,
      };
    }
    return { ok: true, command: candidate };
  }

  for (const directory of searchDirectories(env, platform)) {
    for (const name of options.names) {
      for (const candidateName of executableCandidates(name, platform)) {
        const candidate = path.join(directory, candidateName);
        if (!isExecutableFile(candidate)) continue;
        if (options.validate(candidate)) return { ok: true, command: candidate };
      }
    }
  }
  return { ok: false, configured: false, error: options.missingMessage };
}
