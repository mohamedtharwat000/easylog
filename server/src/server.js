"use strict";

/**
 * Quokka for Zed — language server.
 *
 * Speaks LSP over stdio. Evaluates JavaScript/TypeScript documents in a
 * persistent runner child process (spawned once per document), collects value
 * probes and console output, and publishes them as inline diagnostics
 * (zero-width hint diagnostics anchored at the end of each line). Hovering a
 * line returns the full multi-line output for that line.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { fork } = require("node:child_process");
const { fileURLToPath } = require("node:url");
const util = require("node:util");

const { capText } = require("./format");

const SERVER_NAME = "quokka-zed";
const SERVER_VERSION = "0.1.0";

const MAX_INLINE_ITEMS = 5;
const MAX_MESSAGE_LENGTH = 24000;

const DEFAULT_CONFIG = Object.freeze({
  debounceMs: 300,
  timeoutMs: 5000,
  syncTimeoutMs: 3000,
  // Console-only by default: only what you explicitly log is displayed.
  // Set showValues to true to also probe declarations and expression statements.
  showValues: false,
  maxFileSizeBytes: 512 * 1024,
  maxRunners: 2,
});

// Idle runner processes exit after this long without a run. Each runner is a
// Node.js process (with Babel loaded), so keeping them alive for every open
// file in a project gets expensive; the next edit starts a fresh one.
const RUNNER_IDLE_MS = (() => {
  const raw = Number(process.env.QUOKKA_ZED_RUNNER_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30000;
})();

// Per-file pause markers are created/removed by `bin/quokka-toggle` (run from
// a Zed task). While a document's marker exists its inline output is cleared
// and nothing runs; removing the marker resumes it. Markers live outside Zed
// so a paused file stays paused across editor restarts.
const PAUSE_DIR = (() => {
  const raw = process.env.QUOKKA_ZED_PAUSE_DIR;
  return raw && raw.trim() ? raw.trim() : path.join(os.homedir(), ".quokka-zed", "paused");
})();
const PAUSE_POLL_MS = (() => {
  const raw = Number(process.env.QUOKKA_ZED_PAUSE_POLL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 150;
})();

function pausePathCandidates(filename) {
  const resolved = path.resolve(filename);
  const candidates = new Set([resolved]);
  try {
    // Same canonical form as bin/quokka-toggle: real parent folder + name.
    candidates.add(path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved)));
  } catch (error) {
    // Directory unavailable (e.g. file not on disk yet); keep the resolved path.
  }
  return Array.from(candidates);
}

function pauseMarkerPath(canonicalPath) {
  const key = crypto.createHash("sha256").update(canonicalPath, "utf8").digest("hex").slice(0, 32);
  return path.join(PAUSE_DIR, key);
}

function isPausedOnDisk(filename) {
  for (const candidate of pausePathCandidates(filename)) {
    if (fs.existsSync(pauseMarkerPath(candidate))) return true;
  }
  return false;
}

const RUNNER_PATH = fs.existsSync(path.join(__dirname, "runner.cjs"))
  ? path.join(__dirname, "runner.cjs")
  : path.join(__dirname, "runner.js");

// ---------------------------------------------------------------------------
// Logging (stderr only — stdout is reserved for the LSP wire protocol)
// ---------------------------------------------------------------------------

function log(...args) {
  try {
    process.stderr.write(`[quokka-zed] ${util.format(...args)}\n`);
  } catch (error) {
    // Ignore logging failures.
  }
}

// Optional file logging for troubleshooting inside Zed, where the language
// server's stderr is not easy to see. Enable by setting the environment
// variable `QUOKKA_ZED_DEBUG_LOG` to a writable file path, e.g. through
// `lsp.quokka-zed.binary.env` in Zed's settings.
const DEBUG_LOG_FILE = process.env.QUOKKA_ZED_DEBUG_LOG || "";

function debugLog(...args) {
  if (!DEBUG_LOG_FILE) return;
  try {
    fs.appendFileSync(DEBUG_LOG_FILE, `${new Date().toISOString()} ${util.format(...args)}\n`);
  } catch (error) {
    // Ignore logging failures.
  }
}

// ---------------------------------------------------------------------------
// Minimal JSON-RPC / LSP transport
// ---------------------------------------------------------------------------

class LspConnection {
  constructor(input, output) {
    this.input = input;
    this.output = output;
    this.buffer = Buffer.alloc(0);
    this.messageHandler = () => {};
    input.on("data", (chunk) => this.onData(chunk));
    input.on("error", (error) => log("stdin error:", error && error.message));
  }

  onMessage(handler) {
    this.messageHandler = handler;
  }

  onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /(?:^|\r\n)content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        log("received an LSP message without a Content-Length header; dropping buffer");
        this.buffer = Buffer.alloc(0);
        return;
      }

      const length = Number(match[1]);
      const total = headerEnd + 4 + length;
      if (this.buffer.length < total) return;

      const body = this.buffer.subarray(headerEnd + 4, total).toString("utf8");
      this.buffer = this.buffer.subarray(total);

      let message;
      try {
        message = JSON.parse(body);
      } catch (error) {
        this.send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        continue;
      }

      try {
        this.messageHandler(message);
      } catch (error) {
        log("error while handling message:", error && error.stack ? error.stack : error);
      }
    }
  }

  send(message) {
    try {
      const body = Buffer.from(JSON.stringify(message), "utf8");
      this.output.write(`Content-Length: ${body.length}\r\n\r\n`);
      this.output.write(body);
    } catch (error) {
      log("failed to write LSP message:", error && error.message);
    }
  }

  respond(id, result) {
    this.send({ jsonrpc: "2.0", id, result });
  }

  respondError(id, code, message) {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function unwrapSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  if (raw[SERVER_NAME] && typeof raw[SERVER_NAME] === "object" && !Array.isArray(raw[SERVER_NAME])) {
    return raw[SERVER_NAME];
  }
  if (raw.quokkaZed && typeof raw.quokkaZed === "object" && !Array.isArray(raw.quokkaZed)) {
    return raw.quokkaZed;
  }
  return raw;
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function mergeConfig(current, raw) {
  const source = unwrapSettings(raw);
  const next = { ...current };
  if ("debounceMs" in source) next.debounceMs = clampNumber(source.debounceMs, next.debounceMs, 0, 5000);
  if ("timeoutMs" in source) next.timeoutMs = clampNumber(source.timeoutMs, next.timeoutMs, 200, 60000);
  if ("syncTimeoutMs" in source) next.syncTimeoutMs = clampNumber(source.syncTimeoutMs, next.syncTimeoutMs, 250, 60000);
  if ("showValues" in source) next.showValues = source.showValues !== false;
  if ("maxRunners" in source) next.maxRunners = clampNumber(source.maxRunners, next.maxRunners, 1, 16);
  if ("maxFileSizeBytes" in source) {
    next.maxFileSizeBytes = clampNumber(source.maxFileSizeBytes, next.maxFileSizeBytes, 1024, 10 * 1024 * 1024);
  }
  return next;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

function languageExtension(languageId) {
  switch (String(languageId || "").toLowerCase()) {
    case "typescript":
      return ".ts";
    case "typescriptreact":
    case "tsx":
      return ".tsx";
    case "javascriptreact":
    case "jsx":
      return ".jsx";
    case "javascript":
    default:
      return ".js";
  }
}

function resolveDocumentPath(uri, languageId, workspaceRoot) {
  if (typeof uri === "string" && uri.startsWith("file:")) {
    try {
      return fileURLToPath(uri);
    } catch (error) {
      // Fall through to the virtual path below.
    }
  }
  const safeName = `untitled-${Buffer.from(String(uri || "scratch")).toString("hex").slice(-12)}`;
  return path.join(workspaceRoot || process.cwd(), `${safeName}${languageExtension(languageId)}`);
}

function computeLineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (char === 10 /* \n */) {
      starts.push(index + 1);
    } else if (char === 13 /* \r */) {
      if (text.charCodeAt(index + 1) === 10) index += 1;
      starts.push(index + 1);
    }
  }
  return starts;
}

function positionToOffset(text, lineStarts, position) {
  if (!position || typeof position.line !== "number") return text.length;
  const line = Math.max(0, Math.min(lineStarts.length - 1, Math.trunc(position.line)));
  const lineStart = lineStarts[line];
  let lineEnd;
  if (line + 1 < lineStarts.length) {
    lineEnd = lineStarts[line + 1];
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 10) lineEnd -= 1;
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
  } else {
    lineEnd = text.length;
  }
  const character = Math.max(0, Math.trunc(Number(position.character) || 0));
  return Math.min(lineEnd, lineStart + character);
}

class Document {
  constructor(server, uri, languageId, text, version) {
    this.server = server;
    this.uri = uri;
    this.languageId = languageId;
    this.version = Number.isFinite(version) ? version : 0;
    this.filename = resolveDocumentPath(uri, languageId, server.workspaceRoot);
    this.timer = null;
    this.run = null;
    this.lineDetails = new Map();
    this.runner = null;
    this.lastActive = 0;
    this.paused = false;
    this.setText(typeof text === "string" ? text : "");
  }

  setText(text) {
    this.text = text;
    this.lines = text.split(/\r?\n/);
    this.lineStarts = computeLineStarts(text);
  }

  applyChanges(changes) {
    if (!Array.isArray(changes)) return;
    for (const change of changes) {
      if (!change || typeof change.text !== "string") continue;
      if (!change.range) {
        this.setText(change.text);
        continue;
      }
      const starts = computeLineStarts(this.text);
      const start = positionToOffset(this.text, starts, change.range.start);
      const end = positionToOffset(this.text, starts, change.range.end);
      const from = Math.min(start, end);
      const to = Math.max(start, end);
      this.setText(this.text.slice(0, from) + change.text + this.text.slice(to));
    }
  }

  lineLength(line) {
    if (line < 0 || line >= this.lines.length) return 0;
    return this.lines[line].length;
  }

  dispose() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.run) {
      this.run.stale = true;
      this.run = null;
    }
    if (this.runner) {
      this.runner.destroy();
      this.runner = null;
    }
    this.lineDetails.clear();
  }
}

// ---------------------------------------------------------------------------
// Runner process client (one per document)
// ---------------------------------------------------------------------------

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
    return Boolean(child && child.exitCode === null && child.signalCode === null && !child.killed && child.connected);
  }

  spawn() {
    const cwd = this.server.runnerCwd(this.doc);
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    delete env.ELECTRON_RUN_AS_NODE;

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
    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        try {
          process.stderr.write(`[quokka-runner] ${chunk}`);
        } catch (error) {
          // Ignore.
        }
      });
    }
    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        try {
          process.stderr.write(`[quokka-runner] ${chunk}`);
        } catch (error) {
          // Ignore.
        }
      });
    }

    log(`started runner pid ${child.pid} for ${path.basename(this.doc.filename)} (cwd ${cwd})`);
    debugLog(`runner started pid ${child.pid} for ${path.basename(this.doc.filename)} (cwd ${cwd})`);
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
      this.server.onRunnerCrash(run, "Unable to start the Quokka runner process.");
      return;
    }

    if (!this.watchdog) {
      this.watchdog = setInterval(() => this.tick(), 100);
    }
  }

  tick() {
    const run = this.currentRun;
    const child = this.child;
    if (!run || run.settled || !child) return;

    if (!this.isAlive()) {
      // The exit handler takes care of reporting; nothing to ping.
      return;
    }

    // A pong is only processed while the runner's event loop is responsive.
    // If the event loop is blocked by user code, no pong arrives and we treat
    // the run as stuck once `syncTimeoutMs` has elapsed.
    const stalledFor = Date.now() - this.lastPongAt;
    if (stalledFor > this.server.config.syncTimeoutMs) {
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
      // The exit handler will report the crash if the channel is broken.
    }
  }

  onMessage(child, message) {
    if (child !== this.child || !message || typeof message !== "object") return;

    if (message.type === "pong") {
      this.lastPongAt = Date.now();
      return;
    }
    if (message.type === "ready") {
      return;
    }

    const run = this.currentRun;
    if (!run || message.id !== run.id) return;

    if (message.type === "events") {
      this.server.onRunEvents(run, message.events);
    } else if (message.type === "topLevelSettled") {
      run.topLevelSettled = true;
      this.lastPongAt = Date.now();
    } else if (message.type === "settled") {
      if (!run.settled) {
        run.topLevelSettled = true;
        this.server.onRunSettled(run);
        this.stopWatchdog();
        this.scheduleIdleShutdown();
      }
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
    this.server.onRunnerCrash(run, `Quokka runner stopped unexpectedly (${reason}).`);
  }
}

// ---------------------------------------------------------------------------
// Diagnostics rendering
// ---------------------------------------------------------------------------

function sanitizePreview(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .trim();
}

function formatEventDetail(event) {
  if (event.kind === "value") {
    return sanitizePreview(event.preview) || "(undefined)";
  }
  if (event.kind === "log") {
    const method = event.method && event.method !== "log" ? `console.${event.method}` : "log";
    return `[${method}] ${event.text ?? event.preview ?? ""}`;
  }
  if (event.kind === "info") {
    return `[Quokka] ${event.text ?? event.preview ?? ""}`;
  }
  return String(event.text ?? event.preview ?? "");
}

function clampPosition(lines, line, character) {
  const safeLine = Math.max(0, Math.min(lines.length - 1, Math.trunc(Number(line) || 0)));
  const maxCharacter = lines[safeLine] ? lines[safeLine].length : 0;
  const safeCharacter = Math.max(0, Math.min(maxCharacter, Math.trunc(Number(character) || 0)));
  return { line: safeLine, character: safeCharacter };
}

function buildErrorRange(lines, event) {
  const start = clampPosition(lines, event.line, event.column);
  let end = clampPosition(lines, event.endLine ?? event.line, event.endColumn ?? (Number(event.column) || 0) + 1);
  if (end.line < start.line || (end.line === start.line && end.character < start.character)) {
    end = { line: start.line, character: start.character };
  }
  if (end.line === start.line && end.character === start.character) {
    const lineLength = lines[start.line] ? lines[start.line].length : 0;
    if (start.character < lineLength) {
      end = { line: start.line, character: start.character + 1 };
    } else if (start.character > 0) {
      start.character -= 1;
    }
  }
  return {
    start: { line: start.line, character: start.character },
    end: { line: end.line, character: end.character },
  };
}

function buildDiagnostics(doc, run) {
  const diagnostics = [];
  const lineDetails = new Map();
  const lines = doc.lines;
  const lineNumbers = Array.from(run.eventsByLine.keys()).sort((a, b) => a - b);

  for (const lineNumber of lineNumbers) {
    if (!Number.isInteger(lineNumber) || lineNumber < 0 || lineNumber >= lines.length) continue;
    const events = run.eventsByLine.get(lineNumber);
    if (!events || events.length === 0) continue;

    const errors = [];
    const infoEvents = [];
    for (const event of events) {
      if (!event) continue;
      if (event.kind === "error") errors.push(event);
      else infoEvents.push(event);
    }

    const seen = new Set();
    const items = [];
    for (const event of infoEvents) {
      const preview = sanitizePreview(event.preview);
      if (!preview) continue;
      if (seen.has(preview)) continue;
      seen.add(preview);
      items.push({ event, preview });
    }

    if (errors.length === 0 && items.length === 0) continue;

    const parts = [];
    if (errors.length > 0) {
      parts.push(sanitizePreview(errors[0].preview) || "Error");
    }
    const shown = items.slice(0, MAX_INLINE_ITEMS);
    for (const item of shown) parts.push(item.preview);
    if (items.length > shown.length) {
      parts.push(`… (+${items.length - shown.length} more)`);
    }
    const previewLine = parts.join("  │  ");

    const detailLines = [];
    for (const error of errors) {
      detailLines.push(String(error.text || error.preview || "Error").trimEnd());
    }
    for (const item of items) {
      detailLines.push(formatEventDetail(item.event).trimEnd());
    }

    const message = capText([previewLine, ...detailLines].join("\n"), MAX_MESSAGE_LENGTH);
    lineDetails.set(lineNumber, message);

    const lineLength = lines[lineNumber].length;
    if (errors.length > 0) {
      diagnostics.push({
        range: buildErrorRange(lines, errors[0]),
        severity: 1,
        source: "Quokka",
        code: "quokka-error",
        message,
      });
    } else {
      diagnostics.push({
        range: {
          start: { line: lineNumber, character: lineLength },
          end: { line: lineNumber, character: lineLength },
        },
        severity: 4,
        source: "Quokka",
        code: "quokka-value",
        message,
      });
    }
  }

  return { diagnostics, lineDetails };
}

function toMarkdownCodeBlock(text) {
  const runs = String(text).match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

// ---------------------------------------------------------------------------
// Language server
// ---------------------------------------------------------------------------

function workspaceRootFromInitialize(params) {
  const candidates = [];
  if (params && Array.isArray(params.workspaceFolders)) {
    for (const folder of params.workspaceFolders) {
      if (folder && typeof folder.uri === "string") candidates.push(folder.uri);
    }
  }
  if (params && typeof params.rootUri === "string") candidates.push(params.rootUri);
  if (params && typeof params.rootPath === "string") candidates.push(params.rootPath);

  for (const candidate of candidates) {
    try {
      if (candidate.startsWith("file:")) {
        const resolved = fileURLToPath(candidate);
        if (fs.existsSync(resolved)) return resolved;
      } else if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (error) {
      // Try the next candidate.
    }
  }
  return process.cwd();
}

class QuokkaServer {
  constructor(connection) {
    this.conn = connection;
    this.docs = new Map();
    this.config = { ...DEFAULT_CONFIG };
    this.workspaceRoot = process.cwd();
    this.runSeq = 0;
    this.activitySeq = 0;
    this.exitRequested = false;
    this.shutdownRequested = false;

    try {
      fs.mkdirSync(PAUSE_DIR, { recursive: true });
    } catch (error) {
      log("unable to create pause directory:", error && error.message);
    }
    this.pauseTimer = setInterval(() => this.reconcilePausedDocs(), PAUSE_POLL_MS);
    if (this.pauseTimer.unref) this.pauseTimer.unref();

    connection.onMessage((message) => this.handleMessage(message));
  }

  // -- Pausing (start/stop) per file ----------------------------------------

  reconcilePausedDocs() {
    for (const doc of Array.from(this.docs.values())) {
      this.reconcilePaused(doc);
    }
  }

  /**
   * Sync a document's paused flag with the marker directory. Returns whether
   * the document is paused. Pausing clears output and stops the runner;
   * resuming schedules a fresh run.
   */
  reconcilePaused(doc) {
    if (!doc || !this.docs.has(doc.uri)) return Boolean(doc && doc.paused);
    const paused = isPausedOnDisk(doc.filename);
    if (paused === doc.paused) return paused;
    doc.paused = paused;
    if (paused) {
      this.pauseDoc(doc);
    } else {
      debugLog(`resumed ${path.basename(doc.filename)}`);
      this.scheduleRun(doc, 0);
    }
    return paused;
  }

  pauseDoc(doc) {
    if (doc.timer) {
      clearTimeout(doc.timer);
      doc.timer = null;
    }
    if (doc.run) {
      doc.run.stale = true;
      doc.run.settled = true;
      doc.run = null;
    }
    if (doc.runner) {
      doc.runner.destroy();
      doc.runner = null;
    }
    this.clearDiagnostics(doc);
    debugLog(`paused ${path.basename(doc.filename)}`);
  }

  runnerCwd(doc) {
    const candidates = [this.workspaceRoot, path.dirname(doc.filename), process.cwd()];
    for (const candidate of candidates) {
      try {
        if (candidate && fs.statSync(candidate).isDirectory()) return candidate;
      } catch (error) {
        // Try the next candidate.
      }
    }
    return process.cwd();
  }

  shouldSkip(doc) {
    const lower = doc.filename.toLowerCase();
    if (/\.d\.[cm]?ts$/.test(lower)) return "declaration files are not evaluated";
    if (lower.includes("/node_modules/") || lower.includes("\\node_modules\\") || lower.endsWith("/node_modules")) {
      return "files inside node_modules are not evaluated";
    }
    if (Buffer.byteLength(doc.text, "utf8") > this.config.maxFileSizeBytes) {
      return `file is larger than ${this.config.maxFileSizeBytes} bytes`;
    }
    return null;
  }

  publishDiagnostics(doc, diagnostics, version) {
    if (!this.docs.has(doc.uri)) return;
    debugLog(
      `publish diagnostics ${path.basename(doc.filename)} v${Number.isFinite(version) ? version : doc.version}: ${diagnostics.length} item(s)`,
      diagnostics.slice(0, 6).map((diag) => `L${diag.range.start.line + 1}: ${String(diag.message).split("\n")[0]}`),
    );
    this.conn.notify("textDocument/publishDiagnostics", {
      uri: doc.uri,
      version: Number.isFinite(version) ? version : doc.version,
      diagnostics,
    });
  }

  clearDiagnostics(doc) {
    if (!doc) return;
    doc.lineDetails = new Map();
    this.publishDiagnostics(doc, [], doc.version);
  }

  scheduleRun(doc, delay) {
    if (!doc || !this.docs.has(doc.uri)) return;
    if (this.reconcilePaused(doc)) return;
    if (doc.timer) clearTimeout(doc.timer);
    const wait = Math.max(0, Number.isFinite(delay) ? delay : this.config.debounceMs);
    doc.timer = setTimeout(() => {
      doc.timer = null;
      this.startRun(doc);
    }, wait);
  }

  touchDoc(doc) {
    this.activitySeq += 1;
    doc.lastActive = this.activitySeq;
  }

  /**
   * Bound the number of live runner processes per workspace. When a document
   * needs a runner and we are at the limit, stop the runner belonging to the
   * least recently edited other document. Its previously published values
   * stay visible; the next edit starts a new runner for it.
   */
  ensureRunnerCapacity(doc) {
    const max = Math.max(1, Math.trunc(this.config.maxRunners) || 1);
    const withRunners = [];
    for (const other of this.docs.values()) {
      if (other !== doc && other.runner) withRunners.push(other);
    }
    if (withRunners.length < max) return;

    withRunners.sort((a, b) => a.lastActive - b.lastActive);
    const excess = withRunners.length - max + 1;
    for (let index = 0; index < excess; index += 1) {
      const victim = withRunners[index];
      const runner = victim.runner;
      victim.runner = null;
      if (victim.run) {
        victim.run.stale = true;
        victim.run.settled = true;
      }
      runner.destroy();
      debugLog(`runner evicted for ${path.basename(victim.filename)} (maxRunners ${max})`);
    }
  }

  startRun(doc) {
    if (!doc || !this.docs.has(doc.uri)) return;
    if (this.reconcilePaused(doc)) return;

    const skipReason = this.shouldSkip(doc);
    if (skipReason) {
      if (doc.run) {
        doc.run.stale = true;
        doc.run = null;
      }
      this.clearDiagnostics(doc);
      return;
    }

    this.touchDoc(doc);
    if (!doc.runner) {
      this.ensureRunnerCapacity(doc);
      doc.runner = new RunnerClient(this, doc);
    }

    const previous = doc.run;
    if (previous) previous.stale = true;

    const run = {
      id: ++this.runSeq,
      doc,
      version: doc.version,
      stale: false,
      settled: false,
      topLevelSettled: false,
      eventsByLine: new Map(),
    };
    doc.run = run;
    doc.lineDetails = new Map();

    // Replace any values from the previous text while the new run computes.
    this.publishDiagnostics(doc, [], run.version);

    debugLog(`run start ${path.basename(doc.filename)} v${run.version} (run ${run.id})`);
    doc.runner.startRun(run, {
      id: run.id,
      code: doc.text,
      filename: doc.filename,
      showValues: this.config.showValues,
      asyncTimeoutMs: this.config.timeoutMs,
    });
  }

  onRunEvents(run, events) {
    if (!run || run.stale || run.settled || !Array.isArray(events)) return;
    const doc = run.doc;
    if (!doc || !this.docs.has(doc.uri) || doc.run !== run) return;

    debugLog(`run events (run ${run.id}): ${events.length} event(s)`);
    for (const event of events) {
      if (!event || typeof event !== "object") continue;
      const line = Number.isFinite(Number(event.line)) ? Math.max(0, Math.trunc(Number(event.line))) : 0;
      let bucket = run.eventsByLine.get(line);
      if (!bucket) {
        bucket = [];
        run.eventsByLine.set(line, bucket);
      }
      bucket.push(event);
    }

    this.republish(run);
  }

  republish(run) {
    const doc = run.doc;
    if (!doc || !this.docs.has(doc.uri) || run.stale) return;
    const { diagnostics, lineDetails } = buildDiagnostics(doc, run);
    doc.lineDetails = lineDetails;
    this.publishDiagnostics(doc, diagnostics, run.version);
  }

  appendInfoError(run, preview, text) {
    let bucket = run.eventsByLine.get(0);
    if (!bucket) {
      bucket = [];
      run.eventsByLine.set(0, bucket);
    }
    bucket.push({
      kind: "error",
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 1,
      preview,
      text,
    });
  }

  onRunSettled(run) {
    if (!run || run.stale) return;
    run.settled = true;
    run.topLevelSettled = true;
    this.republish(run);
  }

  onRunnerTimeout(run, timeoutMs) {
    if (!run) return;
    if (run.stale) {
      if (!run.settled) run.settled = true;
      return;
    }
    run.settled = true;
    run.topLevelSettled = true;
    const duration = timeoutMs >= 1000 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`;
    const preview = `Execution timed out after ${duration} — possible infinite loop or blocking code`;
    const text =
      `Quokka stopped this run after ${duration} because the code did not yield back to the runner. ` +
      `This usually means an infinite loop or a long synchronous task. ` +
      `You can raise the limit with the "syncTimeoutMs" setting or remove the blocking code.`;
    this.appendInfoError(run, preview, text);
    this.republish(run);
  }

  onRunnerCrash(run, reason) {
    if (!run) return;
    if (run.stale) {
      if (!run.settled) run.settled = true;
      return;
    }
    run.settled = true;
    run.topLevelSettled = true;
    const preview = "Quokka runner stopped unexpectedly";
    const text = `${preview}: ${reason}`;
    this.appendInfoError(run, preview, text);
    this.republish(run);
  }

  // -- LSP handlers ---------------------------------------------------------

  handleMessage(message) {
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    debugLog(`<- ${method}${isRequest ? " (request)" : ""}`);

    try {
      if (isRequest) {
        const result = this.handleRequest(method, params);
        this.conn.respond(id, result === undefined ? null : result);
      } else {
        this.handleNotification(method, params);
      }
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      log(`error handling ${method}:`, error && error.stack ? error.stack : error);
      if (isRequest) {
        const code = error && Number.isInteger(error.code) && error.code <= -32000 ? error.code : -32603;
        this.conn.respondError(id, code, message);
      }
    }
  }

  handleRequest(method, params) {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "shutdown":
        this.shutdownRequested = true;
        return null;
      case "textDocument/hover":
        return this.hover(params);
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  handleNotification(method, params) {
    switch (method) {
      case "initialized":
        return;
      case "exit":
        this.exitRequested = true;
        this.disposeAll();
        setTimeout(() => process.exit(0), 0);
        return;
      case "textDocument/didOpen":
        return this.didOpen(params);
      case "textDocument/didChange":
        return this.didChange(params);
      case "textDocument/didClose":
        return this.didClose(params);
      case "textDocument/didSave":
        return this.didSave(params);
      case "workspace/didChangeConfiguration":
        return this.didChangeConfiguration(params);
      case "$/cancelRequest":
        return;
      default:
        return;
    }
  }

  initialize(params) {
    if (params && params.initializationOptions !== undefined && params.initializationOptions !== null) {
      this.config = mergeConfig(this.config, params.initializationOptions);
    }
    this.workspaceRoot = workspaceRootFromInitialize(params);

    log(
      `initialized (root ${this.workspaceRoot}, config ${JSON.stringify(this.config)}, runner ${RUNNER_PATH})`,
    );

    return {
      capabilities: {
        textDocumentSync: {
          openClose: true,
          change: 1, // full document sync
          save: { includeText: false },
        },
        hoverProvider: true,
      },
      serverInfo: {
        name: SERVER_NAME,
        version: SERVER_VERSION,
      },
    };
  }

  didOpen(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;

    const existing = this.docs.get(textDocument.uri);
    if (existing) {
      existing.dispose();
      this.docs.delete(textDocument.uri);
    }

    const doc = new Document(
      this,
      textDocument.uri,
      textDocument.languageId || "",
      typeof textDocument.text === "string" ? textDocument.text : "",
      textDocument.version,
    );
    this.docs.set(doc.uri, doc);
    this.scheduleRun(doc, 20);
  }

  didChange(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return;

    doc.applyChanges(params.contentChanges);
    if (Number.isFinite(textDocument.version)) doc.version = textDocument.version;
    if (doc.run) doc.run.stale = true;

    this.scheduleRun(doc, this.config.debounceMs);
  }

  didSave(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return;
    this.scheduleRun(doc, 0);
  }

  didClose(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return;
    this.docs.delete(doc.uri);
    doc.dispose();
    // Clear any diagnostics still attached to the closed document.
    try {
      this.conn.notify("textDocument/publishDiagnostics", {
        uri: doc.uri,
        version: doc.version,
        diagnostics: [],
      });
    } catch (error) {
      // Ignore.
    }
  }

  didChangeConfiguration(params) {
    const settings = params && params.settings;
    // Some clients send an array of settings; merge each entry in order.
    if (Array.isArray(settings)) {
      for (const entry of settings) this.config = mergeConfig(this.config, entry);
    } else {
      this.config = mergeConfig(this.config, settings);
    }
    log(`configuration updated ${JSON.stringify(this.config)}`);
    for (const doc of this.docs.values()) {
      if (doc.uri) this.scheduleRun(doc, Math.min(50, this.config.debounceMs));
    }
  }

  hover(params) {
    const position = params && params.position;
    const textDocument = params && params.textDocument;
    if (!position || !textDocument || typeof textDocument.uri !== "string") return null;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return null;
    const line = Number(position.line);
    if (!Number.isFinite(line)) return null;
    const details = doc.lineDetails.get(line);
    if (!details) return null;
    const lineLength = doc.lineLength(line);
    return {
      contents: {
        kind: "markdown",
        value: toMarkdownCodeBlock(details),
      },
      range: {
        start: { line, character: 0 },
        end: { line, character: lineLength },
      },
    };
  }

  disposeAll() {
    if (this.pauseTimer) {
      clearInterval(this.pauseTimer);
      this.pauseTimer = null;
    }
    for (const doc of Array.from(this.docs.values())) {
      doc.dispose();
    }
    this.docs.clear();
  }
}

// ---------------------------------------------------------------------------
// Process entry point
// ---------------------------------------------------------------------------

const connection = new LspConnection(process.stdin, process.stdout);
const server = new QuokkaServer(connection);

function shutdown() {
  server.disposeAll();
}

process.on("uncaughtException", (error) => {
  log("uncaught exception:", error && error.stack ? error.stack : error);
});

process.on("unhandledRejection", (reason) => {
  log("unhandled rejection:", reason && reason.stack ? reason.stack : reason);
});

process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});

process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});

process.stdin.on("end", () => {
  shutdown();
  // Give any final stdout writes a chance to flush.
  setTimeout(() => process.exit(0), 10);
});

process.on("exit", () => {
  shutdown();
});

log(`server starting (node ${process.version}, runner ${RUNNER_PATH})`);
debugLog(`server starting pid ${process.pid} (node ${process.version}, runner ${RUNNER_PATH})`);

// Expose for in-process tests.
module.exports = { QuokkaServer, LspConnection, buildDiagnostics, mergeConfig, DEFAULT_CONFIG };
