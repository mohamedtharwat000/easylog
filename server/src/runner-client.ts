import path from "node:path";

import { debugLog, log } from "./logging";
import type { RunnerTransport, RunnerTransportHandlers } from "./runner-transport";

export type { RunnerTransport } from "./runner-transport";

// Managed idle runner shutdown delay: idle runner processes exit after a while
// and restart on the next edit, so opening many tabs does not keep one runner
// per tab alive indefinitely.
const RUNNER_IDLE_MS = (() => {
  const raw = Number(process.env.EASYLOG_RUNNER_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30000;
})();

export interface RunnerRun {
  id: number;
  stale: boolean;
  settled: boolean;
}

export interface RunnerDocument {
  filename: string;
  languageId?: string;
  runner: RunnerClient | null;
}

/** Everything RunnerClient needs from the language server, independent of language. */
export interface RunnerHost {
  config: { syncTimeoutMs: number };
  runnerCwd(doc: RunnerDocument): string;
  onRunEvents(run: RunnerRun, events: unknown[]): void;
  onRunSettled(run: RunnerRun): void;
  onRunnerCrash(run: RunnerRun, reason: string): void;
  onRunnerTimeout(run: RunnerRun, timeoutMs: number): void;
}

interface RunnerMessage {
  type?: string;
  id?: number;
  events?: unknown[];
  [key: string]: unknown;
}

/**
 * Owns the runner process for one document: spawning through an injected
 * transport, the per-run watchdog heartbeat, cancel/restart, and idle exit.
 */
export class RunnerClient {
  server: RunnerHost;
  doc: RunnerDocument;
  createTransport: () => RunnerTransport;
  transport: RunnerTransport | null;
  currentRun: RunnerRun | null;
  lastPongAt: number;
  watchdog: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;

  constructor(server: RunnerHost, doc: RunnerDocument, createTransport: () => RunnerTransport) {
    this.server = server;
    this.doc = doc;
    this.createTransport = createTransport;
    this.transport = null;
    this.currentRun = null;
    this.lastPongAt = 0;
    this.watchdog = null;
    this.idleTimer = null;
  }

  isAlive(): boolean {
    return Boolean(this.transport && this.transport.isAlive());
  }

  spawn(): RunnerTransport {
    const cwd = this.server.runnerCwd(this.doc);
    const transport = this.createTransport();
    this.transport = transport;
    this.lastPongAt = Date.now();

    const handlers: RunnerTransportHandlers = {
      onMessage: (message) => {
        if (this.transport === transport) this.onMessage(message);
      },
      onExit: (code, signal) => {
        if (this.transport === transport) this.onExit(code, signal);
      },
      onError: (error) => {
        if (this.transport === transport) this.onSpawnError(error);
      },
    };
    try {
      transport.start(handlers, { cwd });
    } catch (error) {
      this.transport = null;
      throw error;
    }

    const name = path.basename(this.doc.filename);
    log(`started runner pid ${transport.pid} for ${name} (cwd ${cwd})`);
    debugLog(`runner started pid ${transport.pid} for ${name} (cwd ${cwd})`);
    return transport;
  }

  ensureTransport(): RunnerTransport {
    if (!this.isAlive()) {
      this.transport?.kill();
      this.transport = null;
      return this.spawn();
    }
    return this.transport as RunnerTransport;
  }

  /** Kill the current child process without reporting it as a crash. */
  killTransport(signal: NodeJS.Signals = "SIGKILL"): void {
    const transport = this.transport;
    this.transport = null;
    if (!transport) return;
    try {
      transport.kill(signal);
    } catch {
      // Process may already be gone.
    }
  }

  stopWatchdog(): void {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdleShutdown(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      const run = this.currentRun;
      if (run && !run.settled) return;
      const doc = this.doc;
      if (doc.runner === this) doc.runner = null;
      this.currentRun = null;
      this.killTransport();
      debugLog(`runner stopped after ${RUNNER_IDLE_MS}ms idle for ${path.basename(doc.filename)}`);
    }, RUNNER_IDLE_MS);
  }

  destroy(): void {
    this.clearIdleTimer();
    this.stopWatchdog();
    const run = this.currentRun;
    this.currentRun = null;
    if (run) {
      run.stale = true;
      run.settled = true;
    }
    this.killTransport();
  }

  startRun(run: RunnerRun, message: Record<string, unknown>): void {
    this.clearIdleTimer();
    const previous = this.currentRun;
    if (previous && !previous.settled) {
      // The previous run is still executing (possibly stuck in a synchronous
      // loop). Restart the process so this run starts from a clean slate.
      const transport = this.transport;
      if (transport && transport.isAlive()) transport.send({ type: "cancel", id: previous.id });
      this.killTransport();
    }

    this.currentRun = run;
    this.lastPongAt = Date.now();

    let transport: RunnerTransport;
    try {
      transport = this.ensureTransport();
    } catch (error) {
      this.currentRun = null;
      const reason = error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message)
        : String(error);
      log("failed to start runner:", reason);
      this.server.onRunnerCrash(run, reason);
      return;
    }

    if (!transport.send({ ...message, type: "run" })) {
      this.killTransport();
      this.stopWatchdog();
      this.clearIdleTimer();
      this.currentRun = null;
      this.server.onRunnerCrash(run, "Unable to start the EasyLog runner process.");
      return;
    }

    if (!this.watchdog) {
      this.watchdog = setInterval(() => this.tick(), 100);
    }
  }

  tick(): void {
    const run = this.currentRun;
    const transport = this.transport;
    if (!run || run.settled || !transport || !this.isAlive()) return;

    // A pong is only processed while the runner is responsive. If user code
    // blocks the runner's main thread, no pong arrives and the run is stuck.
    if (Date.now() - this.lastPongAt > this.server.config.syncTimeoutMs) {
      const timeout = this.server.config.syncTimeoutMs;
      this.killTransport();
      this.stopWatchdog();
      this.clearIdleTimer();
      if (this.currentRun === run) this.currentRun = null;
      this.server.onRunnerTimeout(run, timeout);
      return;
    }

    transport.send({ type: "ping", at: Date.now() });
  }

  onMessage(rawMessage: unknown): void {
    if (!rawMessage || typeof rawMessage !== "object") return;
    const message = rawMessage as RunnerMessage;

    if (message.type === "pong") {
      this.lastPongAt = Date.now();
      return;
    }
    if (message.type === "ready") return;

    const run = this.currentRun;
    if (!run || message.id !== run.id) return;

    if (message.type === "events" && Array.isArray(message.events)) {
      this.server.onRunEvents(run, message.events);
    } else if (message.type === "topLevelSettled") {
      // Any message proves the runner is responsive; reset the watchdog.
      this.lastPongAt = Date.now();
    } else if (message.type === "settled" && !run.settled) {
      this.server.onRunSettled(run);
      this.stopWatchdog();
      this.scheduleIdleShutdown();
    }
  }

  onSpawnError(error: Error): void {
    const reason = error && error.message ? error.message : String(error);
    log("runner process error:", reason);
    if (this.transport && this.transport.isAlive()) this.transport.kill();
    this.transport = null;
    this.stopWatchdog();
    this.clearIdleTimer();
    const run = this.currentRun;
    if (!run || run.settled) return;
    this.currentRun = null;
    if (run.stale) return;
    this.server.onRunnerCrash(run, reason);
  }

  onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.transport = null;
    this.stopWatchdog();
    this.clearIdleTimer();
    const run = this.currentRun;
    if (!run || run.settled) return;
    this.currentRun = null;
    if (run.stale) return;
    const reason = signal ? `signal ${signal}` : `exit code ${code}`;
    this.server.onRunnerCrash(run, `EasyLog runner stopped unexpectedly (${reason}).`);
  }
}
