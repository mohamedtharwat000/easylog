import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fork, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";

import { debugLog, log } from "./logging";
import type { WorkerPhase } from "./worker/context";

export interface RunnerTransportHandlers {
  onMessage(message: unknown): void;
  onExit(code: number | null, signal: NodeJS.Signals | null): void;
  /** The transport could not start or its process failed before running. */
  onError(error: Error): void;
}

export interface RunnerTransportStartOptions {
  cwd: string;
}

/**
 * Process boundary for one runner child. RunnerClient owns the lifecycle and
 * watchdog; a transport only knows how to spawn, talk to, and kill the child.
 */
export interface RunnerTransport {
  readonly pid: number | undefined;
  start(handlers: RunnerTransportHandlers, options: RunnerTransportStartOptions): void;
  send(message: Record<string, unknown>): boolean;
  kill(signal?: NodeJS.Signals): void;
  isAlive(): boolean;
}

function forwardStream(stream: NodeJS.ReadableStream | null, prefix: string): void {
  if (!stream) return;
  stream.on("data", (chunk: Buffer) => {
    try {
      process.stderr.write(`${prefix} ${chunk}`);
    } catch {
      // Ignore logging failures.
    }
  });
}

/** Node child process with an IPC channel; used by the JavaScript/TypeScript runner. */
export class NodeForkTransport implements RunnerTransport {
  runnerPath: string;
  child: ChildProcess | null;

  constructor(runnerPath: string) {
    this.runnerPath = runnerPath;
    this.child = null;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(handlers: RunnerTransportHandlers, options: RunnerTransportStartOptions): void {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_OPTIONS;
    // When the server itself runs under an Electron runtime (e.g. VS Code's
    // extension host), the forked runner needs the same Node mode flag.
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;

    const child = fork(this.runnerPath, [], {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execPath: process.execPath,
    });
    this.child = child;

    child.on("message", (message: unknown) => {
      if (this.child === child) handlers.onMessage(message);
    });
    child.on("error", (error) => {
      if (this.child !== child) return;
      this.child = null;
      handlers.onError(error);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      handlers.onExit(code, signal);
    });
    forwardStream(child.stdout, "[easylog-runner]");
    forwardStream(child.stderr, "[easylog-runner]");
  }

  isAlive(): boolean {
    const child = this.child;
    return Boolean(
      child && child.exitCode === null && child.signalCode === null && !child.killed && child.connected,
    );
  }

  send(message: Record<string, unknown>): boolean {
    const child = this.child;
    if (!child || !child.connected) return false;
    try {
      child.send(message);
      return true;
    } catch {
      return false;
    }
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill(signal);
    } catch {
      // The process may already be gone.
    }
  }
}

export interface PythonInterpreter {
  command: string;
  args: string[];
}

export type PythonInterpreterResolution =
  | { ok: true; interpreter: PythonInterpreter }
  | { ok: false; error: string; configured: boolean };

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isPython3(command: string, args: string[]): boolean {
  try {
    const result = spawnSync(
      command,
      [...args, "-c", "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)"],
      { stdio: "ignore", timeout: 5000, windowsHide: true },
    );
    return result.status === 0;
  } catch {
    return false;
  }
}

function pythonCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): PythonInterpreter[] {
  const candidates: PythonInterpreter[] = [];
  const seen = new Set<string>();
  const add = (command: string, args: string[] = []) => {
    const key = `${command}\0${args.join("\0")}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ command, args });
  };

  const directories = String(env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);
  const extraDirectories =
    platform === "win32"
      ? []
      : ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"];

  const executableNames = platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];

  for (const directory of [...directories, ...extraDirectories]) {
    for (const name of executableNames) {
      const candidate = path.join(directory, name);
      if (isExecutableFile(candidate)) add(candidate);
    }
  }
  if (platform === "win32") {
    for (const directory of directories) {
      const launcher = path.join(directory, "py.exe");
      if (isExecutableFile(launcher)) add(launcher, ["-3"]);
    }
  }
  return candidates;
}

let cachedInterpreter: PythonInterpreter | null = null;

/**
 * Locate a Python 3 interpreter. EASYLOG_PYTHON wins; otherwise `python3`
 * (then `python`) is searched on PATH plus common install locations.
 */
export function resolvePythonInterpreter(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): PythonInterpreterResolution {
  const configured = String(env.EASYLOG_PYTHON || "").trim();
  if (configured) {
    const candidate = fs.existsSync(configured) ? path.resolve(configured) : configured;
    if (!isExecutableFile(candidate)) {
      return {
        ok: false,
        configured: true,
        error: `EASYLOG_PYTHON points to "${configured}", which is not an executable file.`,
      };
    }
    if (!isPython3(candidate, [])) {
      return {
        ok: false,
        configured: true,
        error: `EASYLOG_PYTHON points to "${configured}", which is not a working Python 3 interpreter.`,
      };
    }
    return { ok: true, interpreter: { command: candidate, args: [] } };
  }

  if (cachedInterpreter) return { ok: true, interpreter: cachedInterpreter };
  for (const candidate of pythonCandidates(env, platform)) {
    if (isPython3(candidate.command, candidate.args)) {
      cachedInterpreter = candidate;
      return { ok: true, interpreter: candidate };
    }
  }
  return {
    ok: false,
    configured: false,
    error:
      "Python 3 was not found. Install Python 3 and make sure `python3` is on PATH, " +
      "or set EASYLOG_PYTHON to the interpreter path.",
  };
}

/** Transport whose runtime is unavailable; `start` reports the reason. */
export class StartFailureTransport implements RunnerTransport {
  error: Error;

  constructor(error: Error | string) {
    this.error = error instanceof Error ? error : new Error(error);
  }

  get pid(): number | undefined {
    return undefined;
  }

  start(): void {
    throw this.error;
  }

  send(): boolean {
    return false;
  }

  kill(): void {}

  isAlive(): boolean {
    return false;
  }
}

/** Where the bundled JS/WASM worker lives (override with EASYLOG_WORKER_ENTRY). */
export function defaultWorkerPath(): string {
  const override = String(process.env.EASYLOG_WORKER_ENTRY || "").trim();
  if (override) return path.resolve(override);
  const candidates = [
    path.join(__dirname, "easylog-worker.cjs"),
    path.join(__dirname, "..", "dist", "easylog-worker.cjs"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, "worker.ts");
}

/**
 * Transport for the JS/WASM fallback runtimes (Pyodide, wasmoon, Clang WASM).
 * The bundled worker runs as a forked Node child process so a stuck WASM
 * program can always be terminated with SIGKILL (worker threads executing a
 * synchronous WASM loop cannot be interrupted reliably). While the worker
 * reports `loading` or `compiling`, heartbeats are answered here so downloads
 * and compilation never count against `syncTimeoutMs`; during `running` the
 * worker itself must answer, so blocking user code still trips the watchdog.
 */
export class WorkerTransport implements RunnerTransport {
  runtime: string;
  workerPath: string;
  child: ChildProcess | null;
  handlers: RunnerTransportHandlers | null;
  phase: WorkerPhase;
  autoPong: boolean;

  constructor(runtime: string, workerPath: string = defaultWorkerPath()) {
    this.runtime = runtime;
    this.workerPath = workerPath;
    this.child = null;
    this.handlers = null;
    this.phase = "idle";
    this.autoPong = false;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(handlers: RunnerTransportHandlers, options: RunnerTransportStartOptions): void {
    this.handlers = handlers;
    this.phase = "idle";
    this.autoPong = false;
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_OPTIONS;
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;

    const child = fork(this.workerPath, [], {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execPath: process.execPath,
    });
    this.child = child;

    child.on("message", (message: unknown) => {
      if (this.child === child) this.onMessage(message);
    });
    child.on("error", (error) => {
      if (this.child !== child) return;
      this.child = null;
      this.handlers = null;
      handlers.onError(error);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.handlers = null;
      handlers.onExit(code, signal);
    });
    forwardStream(child.stdout, "[easylog-worker]");
    forwardStream(child.stderr, "[easylog-worker]");
  }

  onMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const message = raw as Record<string, unknown>;
    if (message.type === "ready") return;
    if (message.type === "status") {
      const phase = typeof message.phase === "string" ? message.phase : "idle";
      this.phase = phase as WorkerPhase;
      this.autoPong = phase === "loading" || phase === "compiling";
      if (typeof message.message === "string" && message.message) log(message.message);
      return;
    }
    if (message.type === "settled") {
      this.phase = "idle";
      this.autoPong = false;
    }
    this.handlers?.onMessage(message);
  }

  send(message: Record<string, unknown>): boolean {
    const child = this.child;
    if (!child || !child.connected) return false;
    if (message.type === "run") {
      this.phase = "loading";
      this.autoPong = true;
    } else if (message.type === "ping" && this.autoPong) {
      this.handlers?.onMessage({ type: "pong" });
      return true;
    }
    try {
      child.send(message);
      return true;
    } catch {
      return false;
    }
  }

  isAlive(): boolean {
    const child = this.child;
    return Boolean(
      child && child.exitCode === null && child.signalCode === null && !child.killed && child.connected,
    );
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): void {
    const child = this.child;
    this.child = null;
    this.handlers = null;
    this.autoPong = false;
    this.phase = "idle";
    if (!child) return;
    try {
      child.kill(signal);
    } catch {
      // The process may already be gone.
    }
  }
}

function ensurePythonScript(script: string): string {
  const hash = createHash("sha256").update(script, "utf8").digest("hex").slice(0, 16);
  const scriptPath = path.join(os.tmpdir(), `easylog-python-runner-${hash}.py`);
  try {
    if (fs.existsSync(scriptPath) && fs.readFileSync(scriptPath, "utf8") === script) return scriptPath;
  } catch {
    // Rewrite below.
  }
  fs.writeFileSync(scriptPath, script, "utf8");
  return scriptPath;
}

/**
 * Python child process speaking newline-delimited JSON over stdin/stdout.
 * The runner script is written once to the temp directory from the embedded
 * source so the bundled server stays self-contained.
 */
export class PythonProcessTransport implements RunnerTransport {
  script: string;
  child: ChildProcess | null;
  handlers: RunnerTransportHandlers | null;
  stdoutBuffer: string;
  scriptPath: string | null;

  constructor(script: string) {
    this.script = script;
    this.child = null;
    this.handlers = null;
    this.stdoutBuffer = "";
    this.scriptPath = null;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(handlers: RunnerTransportHandlers, options: RunnerTransportStartOptions): void {
    this.handlers = handlers;
    const resolution = resolvePythonInterpreter();
    if (!resolution.ok) throw new Error(resolution.error);
    if (!this.scriptPath) this.scriptPath = ensurePythonScript(this.script);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      PYTHONDONTWRITEBYTECODE: "1",
    };
    const child = spawn(
      resolution.interpreter.command,
      [...resolution.interpreter.args, "-u", this.scriptPath],
      { cwd: options.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    this.child = child;
    this.stdoutBuffer = "";

    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.child === child) this.onStdout(chunk);
    });
    forwardStream(child.stderr, "[easylog-python]");
    child.stdin?.on("error", () => {});
    child.on("error", (error) => {
      if (this.child !== child) return;
      this.child = null;
      handlers.onError(error);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      handlers.onExit(code, signal);
    });
  }

  onStdout(chunk: Buffer): void {
    this.stdoutBuffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline === -1) {
        if (this.stdoutBuffer.length > 4 * 1024 * 1024) this.stdoutBuffer = "";
        return;
      }
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        debugLog("ignoring malformed Python runner output:", line.slice(0, 200));
        continue;
      }
      this.handlers?.onMessage(message);
    }
  }

  isAlive(): boolean {
    const child = this.child;
    return Boolean(
      child &&
        child.exitCode === null &&
        child.signalCode === null &&
        !child.killed &&
        child.stdin &&
        child.stdin.writable,
    );
  }

  send(message: Record<string, unknown>): boolean {
    const child = this.child;
    const stdin = child?.stdin;
    if (!child || !stdin || !stdin.writable) return false;
    try {
      stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): void {
    const child = this.child;
    this.child = null;
    this.handlers = null;
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      // Ignore.
    }
    try {
      child.kill(signal);
    } catch {
      log("failed to kill Python runner process");
    }
  }
}
