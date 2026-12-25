/**
 * Run the VS Code integration tests in an isolated VS Code profile.
 * Usage: npm run test:vscode
 * Set VSCODE_BIN to override the editor executable.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..", "..");

function vscodeBinary(): string {
  if (process.env.VSCODE_BIN) return process.env.VSCODE_BIN;
  if (process.platform === "darwin") {
    return "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
  }
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || "", "Programs", "Microsoft VS Code", "Code.exe");
  }
  return "code";
}

async function main(): Promise<void> {
  const binary = vscodeBinary();
  if (path.isAbsolute(binary) && !fs.existsSync(binary)) {
    throw new Error(`VS Code executable not found: ${binary} (set VSCODE_BIN)`);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-vscode-"));
  const workspaceDir = path.join(tempRoot, "workspace");
  const pauseDir = path.join(tempRoot, "paused");
  fs.mkdirSync(workspaceDir, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EASYLOG_TEST_WORKSPACE: workspaceDir,
    EASYLOG_TEST_PAUSE_DIR: pauseDir,
    EASYLOG_PAUSE_DIR: pauseDir,
    EASYLOG_PAUSE_POLL_MS: "50",
  };

  const args = [
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${path.join(__dirname, "suite.js")}`,
    `--user-data-dir=${path.join(tempRoot, "data")}`,
    `--extensions-dir=${path.join(tempRoot, "extensions")}`,
    "--disable-extensions",
    "--disable-workspace-trust",
    "--disable-gpu",
    "--skip-welcome",
    "--skip-release-notes",
    workspaceDir,
  ];

  console.log(`Running VS Code integration tests in ${tempRoot}`);
  try {
    const exitCode = await runVSCode(binary, args, env);
    if (exitCode !== 0) {
      console.error(`VS Code integration tests failed (exit code ${exitCode})`);
      process.exitCode = exitCode;
    }
  } finally {
    if (process.env.EASYLOG_KEEP_TEST_TMP === "1") {
      console.log(`Kept test profile at ${tempRoot}`);
    } else {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

function runVSCode(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(binary, args, { env, stdio: "inherit" });
    let settled = false;
    let timedOut = false;
    let forceKill: NodeJS.Timeout | null = null;
    let hardStop: NodeJS.Timeout | null = null;

    function finish(error: Error | null, code?: number | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      if (hardStop) clearTimeout(hardStop);
      if (error) reject(error);
      else resolve(code ?? 1);
    }

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
      forceKill = setTimeout(() => child.kill("SIGKILL"), 5000);
      hardStop = setTimeout(
        () => finish(new Error("VS Code integration tests timed out after 120s")),
        6000,
      );
    }, 120000);

    child.on("error", (error) => finish(error));
    child.on("exit", (code, signal) => {
      if (timedOut) finish(new Error("VS Code integration tests timed out after 120s"));
      else if (signal) finish(new Error(`VS Code exited with signal ${signal}`));
      else finish(null, code);
    });
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
