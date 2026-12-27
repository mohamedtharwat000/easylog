/**
 * System C/C++ runtime: compile the instrumented source with the local
 * compiler into a temporary directory, then run the resulting binary once.
 *
 * The transport answers heartbeats itself while compilation and execution
 * run, and enforces the two time limits directly: a generous limit for the
 * compiler and the user's `timeoutMs` for the program. Blocking loops are
 * stopped with SIGKILL and reported as a timeout event.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { compileErrorEvents, programEvents } from "./c-output";
import type { CLanguage } from "./c-runtime-script";
import type { RunnerEvent } from "./event-limiter";
import { formatDuration } from "./format";
import { log } from "./logging";
import type {
  RunnerTransport,
  RunnerTransportHandlers,
  RunnerTransportStartOptions,
} from "./runner-transport";
import { probeCommand, resolveSystemTool } from "./runtimes/system";
import type { ToolResolution } from "./runtimes/system";

const COMPILE_TIMEOUT_MS = 30_000;
const MAX_CAPTURE_CHARS = 1_000_000;
const DEFAULT_TIMEOUT_MS = 5_000;

interface CompilerConfig {
  envName: string;
  names: readonly string[];
  label: string;
  standard: string;
  fileName: string;
}

const COMPILERS: Record<CLanguage, CompilerConfig> = {
  c: {
    envName: "EASYLOG_CC",
    names: ["clang", "gcc", "cc"],
    label: "C compiler",
    standard: "-std=gnu17",
    fileName: "main.c",
  },
  cpp: {
    envName: "EASYLOG_CXX",
    names: ["clang++", "g++", "c++"],
    label: "C++ compiler",
    standard: "-std=gnu++17",
    fileName: "main.cpp",
  },
};

const cachedCompilers: Partial<Record<CLanguage, ToolResolution>> = {};

/**
 * Locate a working C or C++ compiler. `EASYLOG_CC` / `EASYLOG_CXX` override
 * discovery; a broken override is reported and never falls back silently.
 */
export function resolveCCompiler(
  language: CLanguage,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ToolResolution {
  const config = COMPILERS[language];
  const configured = String(env[config.envName] || "").trim();
  if (configured) {
    return resolveSystemTool({
      env,
      platform,
      envName: config.envName,
      names: config.names,
      label: config.label,
      missingMessage: "",
      validate: isCompiler,
    });
  }
  const cached = cachedCompilers[language];
  if (cached?.ok) return cached;

  const resolution = resolveSystemTool({
    env,
    platform,
    envName: config.envName,
    names: config.names,
    label: config.label,
    missingMessage:
      `No ${config.label} was found. Install Clang or GCC and make sure it is on PATH, ` +
      `or set ${config.envName} to the compiler path.`,
    validate: isCompiler,
  });
  if (resolution.ok) cachedCompilers[language] = resolution;
  return resolution;
}

function isCompiler(command: string): boolean {
  const probe = probeCommand(command, ["--version"]);
  return probe.ok && probe.output.trim().length > 0;
}

/** Keep the user's file name for diagnostics, restricted to a safe base name. */
function sourceFileName(language: CLanguage, filename: unknown): string {
  const fallback = COMPILERS[language].fileName;
  const base = path.basename(String(filename || "")).replace(/[^A-Za-z0-9._-]/g, "_");
  const expected =
    language === "cpp"
      ? /\.(cpp|cc|cxx|c\+\+|hpp|hh|hxx|h\+\+|ipp|tpp)$/i
      : /\.(c|h)$/i;
  return base && expected.test(base) ? base : fallback;
}

function appendCapped(current: string, chunk: string): string {
  if (current.length >= MAX_CAPTURE_CHARS) return current;
  return (current + chunk).slice(0, MAX_CAPTURE_CHARS);
}

/** One-shot native compiler + program transport for C or C++. */
export class CProcessTransport implements RunnerTransport {
  language: CLanguage;
  command: string;
  child: ChildProcess | null;
  handlers: RunnerTransportHandlers | null;
  cwd: string;
  tempDir: string | null;
  phase: "idle" | "compiling" | "running";
  runId: number | undefined;
  timeoutMs: number;
  compileTimer: NodeJS.Timeout | null;
  runTimer: NodeJS.Timeout | null;
  stdoutText: string;
  stderrText: string;
  timedOut: boolean;

  constructor(language: CLanguage, command: string) {
    this.language = language;
    this.command = command;
    this.child = null;
    this.handlers = null;
    this.cwd = process.cwd();
    this.tempDir = null;
    this.phase = "idle";
    this.runId = undefined;
    this.timeoutMs = DEFAULT_TIMEOUT_MS;
    this.compileTimer = null;
    this.runTimer = null;
    this.stdoutText = "";
    this.stderrText = "";
    this.timedOut = false;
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
    const timeoutRaw = Number(message.timeoutMs);
    const timeoutMs =
      Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.max(50, timeoutRaw) : DEFAULT_TIMEOUT_MS;
    this.runId = id;
    this.timeoutMs = timeoutMs;
    this.stdoutText = "";
    this.stderrText = "";
    this.timedOut = false;

    try {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-c-"));
      this.tempDir = tempDir;
      const sourcePath = path.join(tempDir, sourceFileName(this.language, message.filename));
      const binaryPath = path.join(tempDir, process.platform === "win32" ? "program.exe" : "program");
      fs.writeFileSync(sourcePath, code, "utf8");
      this.spawnCompiler(sourcePath, binaryPath);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log("failed to start C/C++ build:", reason);
      this.cleanup();
      return false;
    }
  }

  private spawnCompiler(sourcePath: string, binaryPath: string): void {
    const config = COMPILERS[this.language];
    const args = [sourcePath, "-o", binaryPath, config.standard];
    // Math functions live in libm on Linux and other Unix systems.
    if (process.platform !== "win32") args.push("-lm");
    this.phase = "compiling";
    const compiler = spawn(this.command, args, {
      cwd: this.tempDir || this.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = compiler;
    this.attachOutput(compiler);
    compiler.on("error", (error) => {
      if (this.child !== compiler || this.phase !== "compiling") return;
      this.failRun(`The ${COMPILERS[this.language].label} could not be started.`, error.message);
    });
    compiler.on("close", (code, signal) => {
      if (this.child !== compiler || this.phase !== "compiling") return;
      this.onCompileClose(code, signal, binaryPath);
    });
    this.compileTimer = setTimeout(() => {
      if (this.child !== compiler || this.phase !== "compiling") return;
      this.timedOut = true;
      this.killChild();
    }, COMPILE_TIMEOUT_MS);
  }

  private onCompileClose(code: number | null, signal: NodeJS.Signals | null, binaryPath: string): void {
    this.clearTimers();
    this.child = null;
    if (this.timedOut) {
      const duration = formatDuration(COMPILE_TIMEOUT_MS);
      this.finishRun([
        this.errorEvent(
          `Compilation timed out after ${duration}`,
          `EasyLog stopped the compiler after ${duration} before it produced a program. ` +
            "Check for runaway template expansion or a stalled compiler.",
        ),
      ]);
      return;
    }
    if (signal) {
      this.finishRun([
        this.errorEvent(
          `Compilation stopped by signal ${signal}`,
          `The compiler was terminated by signal ${signal} before it finished.`,
        ),
      ]);
      return;
    }
    if (code !== 0) {
      const diagnostics = this.stderrText.trim() ? this.stderrText : this.stdoutText;
      this.finishRun(compileErrorEvents(diagnostics));
      return;
    }
    this.runProgram(binaryPath);
  }

  private runProgram(binaryPath: string): void {
    this.stdoutText = "";
    this.stderrText = "";
    this.timedOut = false;
    this.phase = "running";
    const program = spawn(binaryPath, [], {
      cwd: this.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = program;
    this.attachOutput(program);
    program.on("error", (error) => {
      if (this.child !== program || this.phase !== "running") return;
      this.failRun("The compiled program could not be started.", error.message);
    });
    program.on("close", (code, signal) => {
      if (this.child !== program || this.phase !== "running") return;
      this.onProgramClose(code, signal);
    });
    this.runTimer = setTimeout(() => {
      if (this.child !== program || this.phase !== "running") return;
      this.timedOut = true;
      this.killChild();
    }, this.timeoutMs);
  }

  private onProgramClose(code: number | null, signal: NodeJS.Signals | null): void {
    this.clearTimers();
    this.child = null;
    this.phase = "idle";
    const stdout = this.stdoutText;
    const stderr = this.stderrText;
    const wasTimedOut = this.timedOut;
    const events = programEvents({
      stdout,
      stderr,
      exitCode: wasTimedOut ? null : code,
      signal: wasTimedOut ? null : signal,
      language: this.language,
    });
    if (wasTimedOut) {
      const duration = formatDuration(this.timeoutMs);
      events.push(
        this.errorEvent(
          `Execution timed out after ${duration} — top-level code did not finish`,
          `EasyLog stopped this ${this.language === "cpp" ? "C++" : "C"} program after ${duration} ` +
            "because it did not finish. " +
            'Raise the limit with the "timeoutMs" setting if your code needs longer.',
        ),
      );
    }
    this.finishRun(events);
  }

  private attachOutput(child: ChildProcess): void {
    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.child === child) this.stdoutText = appendCapped(this.stdoutText, chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.child === child) this.stderrText = appendCapped(this.stderrText, chunk.toString("utf8"));
    });
  }

  private errorEvent(preview: string, text: string): RunnerEvent {
    return {
      kind: "error",
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 1_000_000,
      preview,
      text,
    };
  }

  /** Send the run's events, then settle, clean up, and detach from the runner. */
  private finishRun(events: RunnerEvent[]): void {
    const handlers = this.handlers;
    const id = this.runId;
    this.handlers = null;
    this.phase = "idle";
    this.cleanup();
    if (!handlers) return;
    if (events.length > 0) handlers.onMessage({ type: "events", id, events });
    handlers.onMessage({ type: "topLevelSettled", id });
    handlers.onMessage({ type: "settled", id });
  }

  /** A process-level failure while starting or running one of our children. */
  private failRun(preview: string, reason: string): void {
    this.clearTimers();
    this.killChild();
    this.child = null;
    this.finishRun([this.errorEvent(preview, `${preview} ${reason}`)]);
  }

  private killChild(): void {
    const child = this.child;
    if (!child) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // The process may already be gone.
    }
  }

  private clearTimers(): void {
    if (this.compileTimer) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
    if (this.runTimer) {
      clearTimeout(this.runTimer);
      this.runTimer = null;
    }
  }

  private cleanup(): void {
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
    this.clearTimers();
    this.handlers = null;
    this.phase = "idle";
    this.killChild();
    this.child = null;
    this.cleanup();
  }
}
