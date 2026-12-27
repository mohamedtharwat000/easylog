/**
 * System Lua runtime: a one-shot `lua` process per run. The embedded runner
 * script loads the prelude, executes the (already instrumented) source and
 * prints protocol messages prefixed with ASCII RS on stdout.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { formatDuration } from "./format";
import { LUA_NATIVE_RUNNER_SCRIPT } from "./lua-runner-script";
import { log } from "./logging";
import { resolveSystemTool, probeCommand } from "./runtimes/system";
import type { RunnerTransport, RunnerTransportHandlers, RunnerTransportStartOptions } from "./runner-transport";
import type { ToolResolution } from "./runtimes/system";

const LUA_NAMES =
  process.platform === "win32"
    ? ["lua.exe", "lua54.exe", "lua53.exe"]
    : ["lua", "lua5.4", "lua54", "lua5.3", "lua53"];

let cachedResolution: ToolResolution | null = null;

/** Locate a Lua 5.2+ interpreter; EASYLOG_LUA overrides discovery. */
export function resolveLuaInterpreter(): ToolResolution {
  const configured = String(process.env.EASYLOG_LUA || "").trim();
  if (configured) {
    return resolveSystemTool({
      envName: "EASYLOG_LUA",
      names: LUA_NAMES,
      label: "Lua 5.2+ interpreter",
      missingMessage: "",
      validate: isLuaInterpreter,
    });
  }
  if (cachedResolution?.ok) return cachedResolution;
  const resolution = resolveSystemTool({
    envName: "EASYLOG_LUA",
    names: LUA_NAMES,
    label: "Lua 5.2+ interpreter",
    missingMessage:
      "Lua was not found. Install Lua 5.2 or newer and make sure `lua` is on PATH, " +
      "or set EASYLOG_LUA to the interpreter path.",
    validate: isLuaInterpreter,
  });
  if (resolution.ok) cachedResolution = resolution;
  return resolution;
}

function isLuaInterpreter(command: string): boolean {
  const probe = probeCommand(command, ["-v"]);
  return probe.ok && /Lua 5\.[2-9]/i.test(probe.output);
}

const RS = "\x1e";

/** One-shot `lua` process transport for a single document. */
export class LuaNativeTransport implements RunnerTransport {
  command: string;
  child: ChildProcess | null;
  handlers: RunnerTransportHandlers | null;
  cwd: string;
  tempDir: string | null;
  stdoutBuffer: string;
  stderrText: string;
  runId: number | undefined;
  runnerSettled: boolean;
  timedOut: boolean;
  timeoutMs: number;
  timeoutTimer: NodeJS.Timeout | null;

  constructor(command: string) {
    this.command = command;
    this.child = null;
    this.handlers = null;
    this.cwd = process.cwd();
    this.tempDir = null;
    this.stdoutBuffer = "";
    this.stderrText = "";
    this.runId = undefined;
    this.runnerSettled = false;
    this.timedOut = false;
    this.timeoutMs = 5000;
    this.timeoutTimer = null;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(handlers: RunnerTransportHandlers, options: RunnerTransportStartOptions): void {
    this.handlers = handlers;
    this.cwd = options.cwd;
  }

  isAlive(): boolean {
    const child = this.child;
    return Boolean(child && child.exitCode === null && child.signalCode === null && !child.killed);
  }

  send(message: Record<string, unknown>): boolean {
    const type = message.type;
    if (type === "ping") {
      this.handlers?.onMessage({ type: "pong" });
      return true;
    }
    if (type === "cancel") {
      this.kill();
      return true;
    }
    if (type === "run") return this.startRun(message);
    return true;
  }

  startRun(message: Record<string, unknown>): boolean {
    if (this.child) return false;
    const id = Number.isFinite(Number(message.id)) ? Math.trunc(Number(message.id)) : 0;
    const code = typeof message.code === "string" ? message.code : "";
    const filename = typeof message.filename === "string" ? message.filename : "scratch.lua";
    const timeoutRaw = Number(message.timeoutMs);
    const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.max(50, timeoutRaw) : 5000;
    this.timeoutMs = timeoutMs;

    let tempDir: string;
    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-lua-"));
      const runnerPath = path.join(tempDir, "runner.lua");
      const codePath = path.join(tempDir, "main.lua");
      fs.writeFileSync(runnerPath, LUA_NATIVE_RUNNER_SCRIPT, "utf8");
      fs.writeFileSync(codePath, code, "utf8");
      this.tempDir = tempDir;

      const child = spawn(
        this.command,
        [runnerPath, codePath, String(id), filename],
        { cwd: this.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      );
      this.child = child;
      this.runId = id;
      this.stdoutBuffer = "";
      this.stderrText = "";
      this.runnerSettled = false;
      this.timedOut = false;

      child.stdout?.on("data", (chunk: Buffer) => {
        if (this.child === child) this.onStdout(chunk.toString("utf8"));
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (this.child === child) this.stderrText += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        if (this.child !== child) return;
        this.child = null;
        this.clearTimer();
        this.cleanup();
        const handlers = this.handlers;
        this.handlers = null;
        handlers?.onError(error);
      });
      child.on("close", (code, signal) => {
        if (this.child !== child) return;
        this.onClose(code, signal);
      });
      this.timeoutTimer = setTimeout(() => {
        if (this.child !== child) return;
        this.timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // The child may have exited in the meantime.
        }
      }, timeoutMs);
      return true;
    } catch (error) {
      this.cleanup();
      const reason = error instanceof Error ? error.message : String(error);
      log("failed to start Lua runner:", reason);
      return false;
    }
  }

  onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline === -1) return;
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      this.onLine(line);
    }
  }

  onLine(line: string): void {
    const handlers = this.handlers;
    if (!handlers) return;
    if (line.startsWith(RS)) {
      let message: unknown;
      try {
        message = JSON.parse(line.slice(1));
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      const record = message as Record<string, unknown>;
      if (record.type === "settled") {
        this.runnerSettled = true;
        return;
      }
      handlers.onMessage(record);
      return;
    }
    if (line.trim().length === 0) return;
    handlers.onMessage({
      type: "events",
      id: this.runId,
      events: [
        {
          kind: "log",
          line: 0,
          column: 0,
          method: "log",
          preview: line,
          text: line,
          textLanguage: "text",
        },
      ],
    });
  }

  emitTrailingOutput(handlers: RunnerTransportHandlers): void {
    const rest = this.stdoutBuffer.replace(/\r$/, "");
    this.stdoutBuffer = "";
    if (rest.trim().length > 0) this.onLine(rest);
    const stderr = this.stderrText.replace(/\s+$/, "");
    this.stderrText = "";
    if (stderr) {
      const firstLine = stderr.split(/\r?\n/).find((entry) => entry.trim()) ?? stderr;
      handlers.onMessage({
        type: "events",
        id: this.runId,
        events: [
          {
            kind: "error",
            line: 0,
            column: 0,
            endLine: 0,
            endColumn: 1_000_000,
            preview: firstLine.slice(0, 240),
            text: stderr,
          },
        ],
      });
    }
  }

  onClose(code: number | null, signal: NodeJS.Signals | null): void {
    const handlers = this.handlers;
    this.child = null;
    this.handlers = null;
    this.clearTimer();
    if (!handlers) {
      this.cleanup();
      return;
    }
    const id = this.runId;
    if (this.timedOut) {
      const duration = formatDuration(this.timeoutMs);
      handlers.onMessage({
        type: "events",
        id,
        events: [
          {
            kind: "error",
            line: 0,
            column: 0,
            endLine: 0,
            endColumn: 1_000_000,
            preview: `Execution timed out after ${duration} — top-level code did not finish`,
            text:
              `EasyLog stopped this run after ${duration} because the Lua script did not finish. ` +
              'Raise the limit with the "timeoutMs" setting if your code needs longer.',
          },
        ],
      });
      handlers.onMessage({ type: "topLevelSettled", id });
      handlers.onMessage({ type: "settled", id });
    } else if (this.runnerSettled) {
      this.emitTrailingOutput(handlers);
      handlers.onMessage({ type: "settled", id });
    } else {
      this.emitTrailingOutput(handlers);
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      handlers.onMessage({
        type: "events",
        id,
        events: [
          {
            kind: "error",
            line: 0,
            column: 0,
            endLine: 0,
            endColumn: 1_000_000,
            preview: "Lua runner stopped unexpectedly",
            text: `The Lua script could not be run (${reason}).`,
          },
        ],
      });
      handlers.onMessage({ type: "topLevelSettled", id });
      handlers.onMessage({ type: "settled", id });
    }
    this.cleanup();
  }

  clearTimer(): void {
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  cleanup(): void {
    const dir = this.tempDir;
    this.tempDir = null;
    if (!dir) return;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Temporary files are best-effort cleanup.
    }
  }

  kill(): void {
    const child = this.child;
    this.child = null;
    this.handlers = null;
    this.clearTimer();
    if (child) {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may already be gone.
      }
    }
    this.cleanup();
  }
}
