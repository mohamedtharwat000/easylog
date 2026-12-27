import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";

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
 * Transport for the pinned package runtimes (Pyodide, wasmoon, Clang WASM).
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
      message = { runtime: this.runtime, ...message };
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
