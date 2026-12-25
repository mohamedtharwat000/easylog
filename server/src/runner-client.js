"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { fork } = require("node:child_process");

const { debugLog, log } = require("./logging");

// In the bundled extension `easylog-runner.cjs` sits next to the server
// bundle; when running from source it is `runner.js`.
const RUNNER_PATH = fs.existsSync(path.join(__dirname, "easylog-runner.cjs"))
  ? path.join(__dirname, "easylog-runner.cjs")
  : path.join(__dirname, "runner.js");

// Managed idle runner shutdown delay: each runner is a Node process with Babel
// loaded, so idle ones exit after a while and restart on the next edit.
const RUNNER_IDLE_MS = (() => {
  const raw = Number(process.env.EASYLOG_RUNNER_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30000;
})();

/** Owns the runner child process for one document. */
class RunnerClient {
  constructor(server, doc) {
    this.server = server;
    this.doc = doc;
    this.child = null;
    this.currentRun = null;
    this.lastPongAt = 0;
    this.watchdog = null;
    this.idleTimer = null;
  }

  isAlive() {
    const child = this.child;
    return Boolean(
      child && child.exitCode === null && child.signalCode === null && !child.killed && child.connected,
    );
  }

  spawn() {
    const cwd = this.server.runnerCwd(this.doc);
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    // When the server itself runs under an Electron runtime (e.g. VS Code's
    // extension host), the forked runner needs the same Node mode flag.
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;

    const child = fork(RUNNER_PATH, [], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execPath: process.execPath,
    });
    this.child = child;
    this.lastPongAt = Date.now();

    child.on("message", (message) => this.onMessage(child, message));
    child.on("error", (error) => log("runner process error:", error && error.message));
    child.on("exit", (code, signal) => this.onExit(child, code, signal));
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      stream.on("data", (chunk) => {
        try {
          process.stderr.write(`[easylog-runner] ${chunk}`);
        } catch (error) {
          // Ignore logging failures.
        }
      });
    }

    const name = path.basename(this.doc.filename);
    log(`started runner pid ${child.pid} for ${name} (cwd ${cwd})`);
    debugLog(`runner started pid ${child.pid} for ${name} (cwd ${cwd})`);
  }

  ensureChild() {
    if (!this.isAlive()) {
      this.child = null;
      this.spawn();
    }
    return this.child;
  }

  /** Kill the current child process without reporting it as a crash. */
  killChild(signal = "SIGKILL") {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill(signal);
    } catch (error) {
      // Process may already be gone.
    }
  }

  stopWatchdog() {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdleShutdown() {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      const run = this.currentRun;
      if (run && !run.settled) return;
      const doc = this.doc;
      if (doc.runner === this) doc.runner = null;
      this.currentRun = null;
      this.killChild();
      debugLog(`runner stopped after ${RUNNER_IDLE_MS}ms idle for ${path.basename(doc.filename)}`);
    }, RUNNER_IDLE_MS);
  }

  destroy() {
    this.clearIdleTimer();
    this.stopWatchdog();
    const run = this.currentRun;
    this.currentRun = null;
    if (run) {
      run.stale = true;
      run.settled = true;
    }
    this.killChild();
  }

  startRun(run, message) {
    this.clearIdleTimer();
    const previous = this.currentRun;
    if (previous && !previous.settled) {
      // The previous run is still executing (possibly stuck in a synchronous
      // loop). Restart the process so this run starts from a clean slate.
      const child = this.child;
      if (child && child.connected) {
        try {
          child.send({ type: "cancel", id: previous.id });
        } catch (error) {
          // Ignore send errors; we are about to kill it.
        }
      }
      this.killChild();
    }

    this.currentRun = run;
    this.lastPongAt = Date.now();
    const child = this.ensureChild();

    try {
      child.send({ ...message, type: "run" });
    } catch (error) {
      log("failed to send run to runner:", error && error.message);
      this.server.onRunnerCrash(run, "Unable to start the EasyLog runner process.");
      return;
    }

    if (!this.watchdog) {
      this.watchdog = setInterval(() => this.tick(), 100);
    }
  }

  tick() {
    const run = this.currentRun;
    const child = this.child;
    if (!run || run.settled || !child || !this.isAlive()) return;

    // A pong is only processed while the runner's event loop is responsive.
    // If user code blocks the event loop, no pong arrives and the run is stuck.
    if (Date.now() - this.lastPongAt > this.server.config.syncTimeoutMs) {
      const timeout = this.server.config.syncTimeoutMs;
      this.killChild();
      this.stopWatchdog();
      this.clearIdleTimer();
      if (this.currentRun === run) this.currentRun = null;
      this.server.onRunnerTimeout(run, timeout);
      return;
    }

    try {
      child.send({ type: "ping", at: Date.now() });
    } catch (error) {
      // The exit handler reports the crash if the channel is broken.
    }
  }

  onMessage(child, message) {
    if (child !== this.child || !message || typeof message !== "object") return;

    if (message.type === "pong") {
      this.lastPongAt = Date.now();
      return;
    }
    if (message.type === "ready") return;

    const run = this.currentRun;
    if (!run || message.id !== run.id) return;

    if (message.type === "events") {
      this.server.onRunEvents(run, message.events);
    } else if (message.type === "topLevelSettled") {
      // Any message proves the event loop is responsive; reset the watchdog.
      this.lastPongAt = Date.now();
    } else if (message.type === "settled" && !run.settled) {
      this.server.onRunSettled(run);
      this.stopWatchdog();
      this.scheduleIdleShutdown();
    }
  }

  onExit(child, code, signal) {
    if (child !== this.child) return;
    this.child = null;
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

module.exports = { RUNNER_PATH, RunnerClient };
