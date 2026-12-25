"use strict";

/**
 * EasyLog — language server.
 *
 * Speaks LSP over stdio. Each document is evaluated in its own persistent
 * runner process (see runner-client.js); the resulting events are published
 * as inline hint diagnostics, with full output available on hover.
 */

const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath } = require("node:url");

const { buildDiagnostics, hoverMarkdown, messageText } = require("./diagnostics");
const { formatDuration } = require("./format");
const { debugLog, log } = require("./logging");
const { PAUSE_POLL_MS, ensurePauseDir, isGloballyDisabled, isPaused } = require("./pause");
const { RUNNER_PATH, RunnerClient } = require("./runner-client");

const SERVER_NAME = "easylog";
const SERVER_VERSION = "0.1.0";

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
  if (raw.easyLog && typeof raw.easyLog === "object" && !Array.isArray(raw.easyLog)) {
    return raw.easyLog;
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
// Document text helpers and state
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
      this.setText(this.text.slice(0, Math.min(start, end)) + change.text + this.text.slice(Math.max(start, end)));
    }
  }

  lineLength(line) {
    if (line < 0 || line >= this.lines.length) return 0;
    return this.lines[line].length;
  }

  /** Cancel scheduled/active work and stop this document's runner. */
  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.run) {
      this.run.stale = true;
      this.run.settled = true;
      this.run = null;
    }
    if (this.runner) {
      this.runner.destroy();
      this.runner = null;
    }
  }

  dispose() {
    this.stop();
    this.lineDetails.clear();
  }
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

class EasyLogServer {
  constructor(connection) {
    this.conn = connection;
    this.docs = new Map();
    this.config = { ...DEFAULT_CONFIG };
    this.workspaceRoot = process.cwd();
    this.runSeq = 0;
    this.activitySeq = 0;
    this.disposed = false;
    this.globalDisabled = isGloballyDisabled();

    const pauseDirError = ensurePauseDir();
    if (pauseDirError) log("unable to create pause directory:", pauseDirError.message);
    this.pauseTimer = setInterval(() => this.reconcileDocs(), PAUSE_POLL_MS);
    if (this.pauseTimer.unref) this.pauseTimer.unref();

    connection.onMessage((message) => this.handleMessage(message));
  }

  // -- Pausing / global switch ----------------------------------------------

  reconcileDocs() {
    const disabled = isGloballyDisabled();
    if (disabled !== this.globalDisabled) {
      this.globalDisabled = disabled;
      debugLog(disabled ? "globally disabled" : "globally enabled");
    }
    for (const doc of this.docs.values()) this.reconcilePaused(doc);
  }

  /**
   * Sync a document with the global switch and its per-file marker. Returns
   * whether the document is stopped. Stopping clears output and its runner;
   * resuming schedules a fresh run.
   */
  reconcilePaused(doc) {
    if (!doc || !this.docs.has(doc.uri)) return Boolean(doc && doc.paused);
    const filePaused = isPaused(doc.filename);
    const stopped = this.globalDisabled || filePaused;
    if (stopped === doc.paused) return stopped;

    doc.paused = stopped;
    if (stopped) {
      this.stopDoc(doc);
      debugLog(
        filePaused
          ? `paused ${path.basename(doc.filename)}`
          : `globally disabled: stopped ${path.basename(doc.filename)}`,
      );
    } else {
      debugLog(`resumed ${path.basename(doc.filename)}`);
      this.scheduleRun(doc, 0);
    }
    return stopped;
  }

  stopDoc(doc) {
    doc.stop();
    this.clearDiagnostics(doc);
  }

  // -- Running documents ----------------------------------------------------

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
      diagnostics.slice(0, 6).map((diag) => `L${diag.range.start.line + 1}: ${messageText(diag.message).split("\n")[0]}`),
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
   * Bound the number of live runner processes per workspace. When at the
   * limit, stop the runner of the least recently edited other document. Its
   * published output stays visible until the next edit restarts a runner.
   */
  ensureRunnerCapacity(doc) {
    const max = Math.max(1, Math.trunc(this.config.maxRunners) || 1);
    const withRunners = [];
    for (const other of this.docs.values()) {
      if (other !== doc && other.runner) withRunners.push(other);
    }
    if (withRunners.length < max) return;

    withRunners.sort((a, b) => a.lastActive - b.lastActive);
    for (let index = 0; index < withRunners.length - max + 1; index += 1) {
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
      this.stopDoc(doc);
      return;
    }

    this.touchDoc(doc);
    if (!doc.runner) {
      this.ensureRunnerCapacity(doc);
      doc.runner = new RunnerClient(this, doc);
    }

    if (doc.run) doc.run.stale = true;
    const run = {
      id: ++this.runSeq,
      doc,
      version: doc.version,
      stale: false,
      settled: false,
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
    bucket.push({ kind: "error", line: 0, column: 0, endLine: 0, endColumn: 1, preview, text });
  }

  onRunSettled(run) {
    if (!run || run.stale) return;
    run.settled = true;
    this.republish(run);
  }

  finishWithError(run, preview, text) {
    if (!run) return;
    if (run.stale) {
      run.settled = true;
      return;
    }
    run.settled = true;
    this.appendInfoError(run, preview, text);
    this.republish(run);
  }

  onRunnerTimeout(run, timeoutMs) {
    const duration = formatDuration(timeoutMs);
    this.finishWithError(
      run,
      `Execution timed out after ${duration} — possible infinite loop or blocking code`,
      `EasyLog stopped this run after ${duration} because the code did not yield back to the runner. ` +
        `This usually means an infinite loop or a long synchronous task. ` +
        `You can raise the limit with the "syncTimeoutMs" setting or remove the blocking code.`,
    );
  }

  onRunnerCrash(run, reason) {
    const preview = "EasyLog runner stopped unexpectedly";
    this.finishWithError(run, preview, `${preview}: ${reason}`);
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
      const errorMessage = error && error.message ? error.message : String(error);
      log(`error handling ${method}:`, error && error.stack ? error.stack : error);
      if (isRequest) {
        const code = error && Number.isInteger(error.code) && error.code <= -32000 ? error.code : -32603;
        this.conn.respondError(id, code, errorMessage);
      }
    }
  }

  handleRequest(method, params) {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "shutdown":
        return null;
      case "textDocument/hover":
        return this.hover(params);
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  handleNotification(method, params) {
    switch (method) {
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
      case "exit":
        this.disposeAll();
        setTimeout(() => process.exit(0), 0);
        return;
      default:
        // `initialized`, `$/cancelRequest`, etc. need no action.
        return;
    }
  }

  initialize(params) {
    if (params && params.initializationOptions !== undefined && params.initializationOptions !== null) {
      this.config = mergeConfig(this.config, params.initializationOptions);
    }
    this.workspaceRoot = workspaceRootFromInitialize(params);

    log(`initialized (root ${this.workspaceRoot}, config ${JSON.stringify(this.config)}, runner ${RUNNER_PATH})`);

    return {
      capabilities: {
        textDocumentSync: {
          openClose: true,
          change: 1, // full document sync
          save: { includeText: false },
        },
        hoverProvider: true,
      },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    };
  }

  didOpen(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;

    const existing = this.docs.get(textDocument.uri);
    if (existing) {
      this.docs.delete(existing.uri);
      existing.dispose();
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
    if (doc) this.scheduleRun(doc, 0);
  }

  didClose(params) {
    const textDocument = params && params.textDocument;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return;

    this.docs.delete(doc.uri);
    doc.dispose();
    this.conn.notify("textDocument/publishDiagnostics", {
      uri: doc.uri,
      version: doc.version,
      diagnostics: [],
    });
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
      this.scheduleRun(doc, Math.min(50, this.config.debounceMs));
    }
  }

  hover(params) {
    const position = params && params.position;
    const textDocument = params && params.textDocument;
    if (!position || !textDocument || typeof textDocument.uri !== "string") return null;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return null;

    const line = Math.trunc(Number(position.line));
    if (!Number.isFinite(line)) return null;
    const detail = doc.lineDetails.get(line);
    if (!detail) return null;

    return {
      contents: { kind: "markdown", value: hoverMarkdown(line, detail) },
      range: {
        start: { line, character: 0 },
        end: { line, character: doc.lineLength(line) },
      },
    };
  }

  disposeAll() {
    if (this.disposed) return;
    this.disposed = true;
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
const server = new EasyLogServer(connection);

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

module.exports = { EasyLogServer, LspConnection, DEFAULT_CONFIG, mergeConfig, buildDiagnostics };
