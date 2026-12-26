/**
 * EasyLog — language server.
 *
 * Speaks LSP over stdio. Each document is evaluated in its own persistent
 * runner process (see runner-client.ts); the resulting events are published
 * as inline hint diagnostics, with full output in the diagnostic dialog.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { messageText } from "../../shared/dialog";
import type { DialogLanguage } from "../../shared/dialog";
import { resolveDocumentPath } from "../../shared/document";
import {
  PAUSE_POLL_MS,
  ensurePauseDir,
  fileOverride,
  isGloballyDisabled,
  isPaused,
} from "../../shared/pause";
import { buildDiagnostics } from "./diagnostics";
import type {
  DiagnosticEvent,
  InlayHint,
  LspDiagnostic,
  LspPosition,
} from "./diagnostics";
import { formatDuration } from "./format";
import { RUNNER_PATH } from "./languages/javascript";
import { createDefaultLanguageRegistry } from "./languages";
import type { LanguageAdapter } from "./languages/types";
import type { LanguageRegistry } from "./languages/registry";
import { debugLog, log } from "./logging";
import type { RunnerClient } from "./runner-client";

const SERVER_NAME = "easylog";
const SERVER_VERSION = "0.1.0";

export interface ServerConfig {
  debounceMs: number;
  timeoutMs: number;
  syncTimeoutMs: number;
  showValues: boolean;
  maxFileSizeBytes: number;
  maxRunners: number;
  inlineHints: boolean;
}

export const DEFAULT_CONFIG: Readonly<ServerConfig> = Object.freeze({
  debounceMs: 300,
  timeoutMs: 5000,
  syncTimeoutMs: 3000,
  // Console-only by default: only what you explicitly log is displayed.
  // Set showValues to true to also probe declarations and expression statements.
  showValues: false,
  maxFileSizeBytes: 512 * 1024,
  maxRunners: 2,
  // Internal presentation switch: Zed's adapter enables it so value output is
  // published as hoverable LSP inlay hints. Other clients keep diagnostics.
  inlineHints: false,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message)
    : String(error);
}

export function errorStack(error: unknown): string {
  if (error && typeof error === "object" && "stack" in error) {
    return String((error as { stack?: unknown }).stack);
  }
  return String(error);
}

// ---------------------------------------------------------------------------
// Minimal JSON-RPC / LSP transport
// ---------------------------------------------------------------------------

type MessageHandler = (message: unknown) => void;

export class LspConnection {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  buffer: Buffer;
  messageHandler: MessageHandler;

  constructor(input: NodeJS.ReadableStream, output: NodeJS.WritableStream) {
    this.input = input;
    this.output = output;
    this.buffer = Buffer.alloc(0);
    this.messageHandler = () => {};
    input.on("data", (chunk: Buffer | string) => this.onData(chunk));
    input.on("error", (error: Error) => log("stdin error:", error && error.message));
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandler = handler;
  }

  onData(chunk: Buffer | string): void {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buffer = this.buffer.length === 0 ? data : Buffer.concat([this.buffer, data]);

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

      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch {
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
        log("error while handling message:", errorStack(error));
      }
    }
  }

  send(message: unknown): void {
    try {
      const json = JSON.stringify(message);
      if (json === undefined) return;
      const body = Buffer.from(json, "utf8");
      this.output.write(`Content-Length: ${body.length}\r\n\r\n`);
      this.output.write(body);
    } catch (error) {
      log("failed to write LSP message:", errorMessage(error));
    }
  }

  respond(id: unknown, result: unknown): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  respondError(id: unknown, code: number, message: string): void {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function unwrapSettings(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  if (isRecord(raw[SERVER_NAME])) return raw[SERVER_NAME] as Record<string, unknown>;
  if (isRecord(raw.easyLog)) return raw.easyLog;
  return raw;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function mergeConfig(current: ServerConfig, raw: unknown): ServerConfig {
  const rawInlineHints = isRecord(raw) ? raw.inlineHints : undefined;
  const source = unwrapSettings(raw);
  const next: ServerConfig = { ...current };
  if ("debounceMs" in source) next.debounceMs = clampNumber(source.debounceMs, next.debounceMs, 0, 5000);
  if ("timeoutMs" in source) next.timeoutMs = clampNumber(source.timeoutMs, next.timeoutMs, 200, 60000);
  if ("syncTimeoutMs" in source) {
    next.syncTimeoutMs = clampNumber(source.syncTimeoutMs, next.syncTimeoutMs, 250, 60000);
  }
  if ("showValues" in source) next.showValues = source.showValues !== false;
  if ("maxRunners" in source) next.maxRunners = clampNumber(source.maxRunners, next.maxRunners, 1, 16);
  if ("maxFileSizeBytes" in source) {
    next.maxFileSizeBytes = clampNumber(
      source.maxFileSizeBytes,
      next.maxFileSizeBytes,
      1024,
      10 * 1024 * 1024,
    );
  }
  if ("inlineHints" in source) {
    next.inlineHints = source.inlineHints !== false;
  } else if (rawInlineHints !== undefined) {
    next.inlineHints = rawInlineHints !== false;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Document text helpers and state
// ---------------------------------------------------------------------------

function computeLineStarts(text: string): number[] {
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

function positionToOffset(text: string, lineStarts: number[], position: unknown): number {
  if (!isRecord(position) || typeof position.line !== "number") return text.length;
  const rawLine = position.line;
  const line = Math.max(0, Math.min(lineStarts.length - 1, Math.trunc(rawLine)));
  const lineStart = lineStarts[line];
  let lineEnd: number;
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

export interface Run {
  id: number;
  doc: Document;
  version: number;
  stale: boolean;
  settled: boolean;
  eventsByLine: Map<number, DiagnosticEvent[]>;
}

export class Document {
  server: EasyLogServer;
  uri: string;
  version: number;
  filename: string;
  languageId: string;
  adapter: LanguageAdapter | null;
  timer: NodeJS.Timeout | null;
  run: Run | null;
  lineDetails: Map<number, string>;
  inlayHints: InlayHint[];
  runner: RunnerClient | null;
  lastActive: number;
  paused: boolean;
  text = "";
  lines: string[] = [];
  lineStarts: number[] = [];

  constructor(
    server: EasyLogServer,
    uri: string,
    languageId: string,
    text: string,
    version: number,
  ) {
    this.server = server;
    this.uri = uri;
    this.version = Number.isFinite(version) ? version : 0;
    this.languageId = languageId;
    this.filename = resolveDocumentPath(uri, languageId, server.workspaceRoot);
    this.adapter = server.adapterFor(this);
    this.timer = null;
    this.run = null;
    this.lineDetails = new Map();
    this.inlayHints = [];
    this.runner = null;
    this.lastActive = 0;
    this.paused = false;
    this.setText(typeof text === "string" ? text : "");
  }

  setText(text: string): void {
    this.text = text;
    this.lines = text.split(/\r?\n/);
    this.lineStarts = computeLineStarts(text);
  }

  applyChanges(changes: unknown): void {
    if (!Array.isArray(changes)) return;
    for (const rawChange of changes) {
      if (!isRecord(rawChange) || typeof rawChange.text !== "string") continue;
      const text = rawChange.text;
      if (!rawChange.range) {
        this.setText(text);
        continue;
      }
      const range = isRecord(rawChange.range) ? rawChange.range : {};
      const starts = computeLineStarts(this.text);
      const start = positionToOffset(this.text, starts, range.start);
      const end = positionToOffset(this.text, starts, range.end);
      this.setText(
        this.text.slice(0, Math.min(start, end)) +
          text +
          this.text.slice(Math.max(start, end)),
      );
    }
  }

  lineLength(line: number): number {
    if (line < 0 || line >= this.lines.length) return 0;
    return this.lines[line].length;
  }

  /** Cancel scheduled/active work and stop this document's runner. */
  stop(): void {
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

  dispose(): void {
    this.stop();
    this.lineDetails.clear();
    this.inlayHints = [];
  }
}

// ---------------------------------------------------------------------------
// Language server
// ---------------------------------------------------------------------------

function workspaceRootFromInitialize(params: unknown): string {
  const record = isRecord(params) ? params : {};
  const candidates: string[] = [];
  if (Array.isArray(record.workspaceFolders)) {
    for (const folder of record.workspaceFolders) {
      if (isRecord(folder) && typeof folder.uri === "string") candidates.push(folder.uri);
    }
  }
  if (typeof record.rootUri === "string") candidates.push(record.rootUri);
  if (typeof record.rootPath === "string") candidates.push(record.rootPath);

  for (const candidate of candidates) {
    try {
      if (candidate.startsWith("file:")) {
        const resolved = fileURLToPath(candidate);
        if (fs.existsSync(resolved)) return resolved;
      } else if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return process.cwd();
}

export class EasyLogServer {
  conn: LspConnection;
  docs: Map<string, Document>;
  config: ServerConfig;
  workspaceRoot: string;
  languages: LanguageRegistry;
  runSeq: number;
  activitySeq: number;
  refreshSeq: number;
  disposed: boolean;
  globalDisabled: boolean;
  pauseTimer: NodeJS.Timeout | null;

  constructor(connection: LspConnection, languages: LanguageRegistry = createDefaultLanguageRegistry()) {
    this.conn = connection;
    this.docs = new Map();
    this.config = { ...DEFAULT_CONFIG };
    this.languages = languages;
    this.workspaceRoot = process.cwd();
    this.runSeq = 0;
    this.activitySeq = 0;
    this.refreshSeq = 0;
    this.disposed = false;
    this.globalDisabled = isGloballyDisabled();
    this.pauseTimer = null;

    const pauseDirError = ensurePauseDir();
    if (pauseDirError) log("unable to create pause directory:", pauseDirError.message);
    const timer = setInterval(() => this.reconcileDocs(), PAUSE_POLL_MS);
    if (timer.unref) timer.unref();
    this.pauseTimer = timer;

    connection.onMessage((message) => this.handleMessage(message));
  }

  // -- Pausing / global switch ----------------------------------------------

  reconcileDocs(): void {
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
  reconcilePaused(doc: Document): boolean {
    if (!doc || !this.docs.has(doc.uri)) return Boolean(doc && doc.paused);
    const override = fileOverride(doc.filename);
    const stopped = isPaused(doc.filename);
    if (stopped === doc.paused) return stopped;

    doc.paused = stopped;
    if (stopped) {
      this.stopDoc(doc);
      debugLog(
        override === "stop"
          ? `stopped ${path.basename(doc.filename)} (file override)`
          : `stopped ${path.basename(doc.filename)} (global switch)`,
      );
    } else {
      debugLog(
        override === "start"
          ? `started ${path.basename(doc.filename)} (file override)`
          : `started ${path.basename(doc.filename)} (global switch)`,
      );
      this.scheduleRun(doc, 0);
    }
    return stopped;
  }

  stopDoc(doc: Document): void {
    doc.stop();
    this.clearDiagnostics(doc);
  }

  // -- Running documents ----------------------------------------------------

  runnerCwd(doc: Document): string {
    const candidates = [this.workspaceRoot, path.dirname(doc.filename), process.cwd()];
    for (const candidate of candidates) {
      try {
        if (candidate && fs.statSync(candidate).isDirectory()) return candidate;
      } catch {
        // Try the next candidate.
      }
    }
    return process.cwd();
  }

  /**
   * Resolve the injected language adapter for a document. Real files may fall
   * back to their extension; untitled documents are identified by language id
   * alone so their synthetic filename cannot select the wrong adapter.
   */
  adapterFor(doc: { uri: string; languageId: string; filename: string }): LanguageAdapter | null {
    if (doc.uri.startsWith("file:")) {
      return this.languages.forDocument(doc.languageId, doc.filename);
    }
    return this.languages.forLanguageId(doc.languageId);
  }

  shouldSkip(doc: Document): string | null {
    const adapter = doc.adapter;
    if (!adapter) return "language is not supported";
    const languageReason = adapter.skipReason({
      filename: doc.filename,
      languageId: doc.languageId,
      text: doc.text,
    });
    if (languageReason) return languageReason;
    if (Buffer.byteLength(doc.text, "utf8") > this.config.maxFileSizeBytes) {
      return `file is larger than ${this.config.maxFileSizeBytes} bytes`;
    }
    return null;
  }

  publishDiagnostics(doc: Document, diagnostics: LspDiagnostic[], version: number): void {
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

  clearDiagnostics(doc: Document): void {
    if (!doc) return;
    doc.lineDetails = new Map();
    doc.inlayHints = [];
    this.publishDiagnostics(doc, [], doc.version);
    this.requestInlayHintRefresh();
  }

  /**
   * Ask a client that asked for inlay hints to re-query this server. Zed
   * handles `workspace/inlayHint/refresh` by invalidating its cached hints.
   */
  requestInlayHintRefresh(): void {
    if (!this.config.inlineHints) return;
    this.refreshSeq += 1;
    this.conn.send({
      jsonrpc: "2.0",
      id: `easylog-inlay-refresh-${this.refreshSeq}`,
      method: "workspace/inlayHint/refresh",
      params: null,
    });
  }

  scheduleRun(doc: Document, delay: number): void {
    if (!doc || !this.docs.has(doc.uri)) return;
    if (this.reconcilePaused(doc)) return;
    if (doc.timer) clearTimeout(doc.timer);
    const wait = Math.max(0, Number.isFinite(delay) ? delay : this.config.debounceMs);
    doc.timer = setTimeout(() => {
      doc.timer = null;
      this.startRun(doc);
    }, wait);
  }

  touchDoc(doc: Document): void {
    this.activitySeq += 1;
    doc.lastActive = this.activitySeq;
  }

  /**
   * Bound the number of live runner processes per workspace. When at the
   * limit, stop the runner of the least recently edited other document. Its
   * published output stays visible until the next edit restarts a runner.
   */
  ensureRunnerCapacity(doc: Document): void {
    const max = Math.max(1, Math.trunc(this.config.maxRunners) || 1);
    const withRunners: Document[] = [];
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
      runner?.destroy();
      debugLog(`runner evicted for ${path.basename(victim.filename)} (maxRunners ${max})`);
    }
  }

  startRun(doc: Document): void {
    if (!doc || !this.docs.has(doc.uri)) return;
    if (this.reconcilePaused(doc)) return;

    const skipReason = this.shouldSkip(doc);
    const adapter = doc.adapter;
    if (skipReason || !adapter) {
      this.stopDoc(doc);
      return;
    }

    this.touchDoc(doc);
    if (!doc.runner) {
      this.ensureRunnerCapacity(doc);
      doc.runner = adapter.createRunner(this, doc);
    }

    if (doc.run) doc.run.stale = true;
    const run: Run = {
      id: ++this.runSeq,
      doc,
      version: doc.version,
      stale: false,
      settled: false,
      eventsByLine: new Map(),
    };
    doc.run = run;
    doc.lineDetails = new Map();
    doc.inlayHints = [];

    // Replace any values from the previous text while the new run computes.
    this.publishDiagnostics(doc, [], run.version);
    this.requestInlayHintRefresh();

    debugLog(`run start ${path.basename(doc.filename)} v${run.version} (run ${run.id})`);
    doc.runner.startRun(
      run,
      adapter.createRunMessage({
        id: run.id,
        code: doc.text,
        filename: doc.filename,
        showValues: this.config.showValues,
        timeoutMs: this.config.timeoutMs,
      }),
    );
  }

  onRunEvents(run: Run, events: unknown): void {
    if (!run || run.stale || run.settled || !Array.isArray(events)) return;
    const doc = run.doc;
    if (!doc || !this.docs.has(doc.uri) || doc.run !== run) return;

    debugLog(`run events (run ${run.id}): ${events.length} event(s)`);
    for (const rawEvent of events) {
      if (!isRecord(rawEvent)) continue;
      const event = rawEvent as unknown as DiagnosticEvent;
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

  republish(run: Run): void {
    const doc = run.doc;
    if (!doc || !this.docs.has(doc.uri) || run.stale) return;
    const { diagnostics, hints, lineDetails } = buildDiagnostics(doc, run, this.config.inlineHints);
    doc.lineDetails = lineDetails as Map<number, string>;
    doc.inlayHints = hints;
    this.publishDiagnostics(doc, diagnostics, run.version);
    this.requestInlayHintRefresh();
  }

  appendInfoError(run: Run, preview: string, text: string): void {
    let bucket = run.eventsByLine.get(0);
    if (!bucket) {
      bucket = [];
      run.eventsByLine.set(0, bucket);
    }
    bucket.push({ kind: "error", line: 0, column: 0, endLine: 0, endColumn: 1, preview, text });
  }

  onRunSettled(run: Run): void {
    if (!run || run.stale) return;
    run.settled = true;
    this.republish(run);
  }

  finishWithError(run: Run, preview: string, text: string): void {
    if (!run) return;
    if (run.stale) {
      run.settled = true;
      return;
    }
    run.settled = true;
    this.appendInfoError(run, preview, text);
    this.republish(run);
  }

  onRunnerTimeout(run: Run, timeoutMs: number): void {
    const duration = formatDuration(timeoutMs);
    this.finishWithError(
      run,
      `Execution timed out after ${duration} — possible infinite loop or blocking code`,
      `EasyLog stopped this run after ${duration} because the code did not yield back to the runner. ` +
        `This usually means an infinite loop or a long synchronous task. ` +
        `You can raise the limit with the "syncTimeoutMs" setting or remove the blocking code.`,
    );
  }

  onRunnerCrash(run: Run, reason: string): void {
    const preview = "EasyLog runner stopped unexpectedly";
    this.finishWithError(run, preview, `${preview}: ${reason}`);
  }

  // -- LSP handlers ---------------------------------------------------------

  handleMessage(message: unknown): void {
    if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
    const id = message.id;
    const method = message.method;
    const params = message.params;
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
      const text = errorMessage(error);
      log(`error handling ${method}:`, errorStack(error));
      if (isRequest) {
        const rawCode = isRecord(error) ? error.code : undefined;
        const code = Number.isInteger(rawCode) && Number(rawCode) <= -32000 ? Number(rawCode) : -32603;
        this.conn.respondError(id, code, text);
      }
    }
  }

  handleRequest(method: string, params: unknown): unknown {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "textDocument/inlayHint":
        return this.inlayHints(params);
      case "shutdown":
        return null;
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  inlayHints(params: unknown): InlayHint[] {
    if (!this.config.inlineHints) return [];
    const record = isRecord(params) ? params : {};
    const textDocument = isRecord(record.textDocument) ? record.textDocument : null;
    if (!textDocument || typeof textDocument.uri !== "string") return [];
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return [];

    const range = isRecord(record.range) ? record.range : {};
    const rangeStart = isRecord(range.start) ? range.start : {};
    const rangeEnd = isRecord(range.end) ? range.end : {};
    const startLine = Number.isFinite(rangeStart.line)
      ? Math.max(0, Math.trunc(Number(rangeStart.line)))
      : 0;
    const endLine = Number.isFinite(rangeEnd.line)
      ? Math.max(0, Math.trunc(Number(rangeEnd.line)))
      : doc.lines.length - 1;
    return doc.inlayHints.filter(
      (hint) => hint.position.line >= startLine && hint.position.line <= endLine,
    );
  }

  handleNotification(method: string, params: unknown): void {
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

  initialize(params: unknown): Record<string, unknown> {
    const record = isRecord(params) ? params : {};
    if (record.initializationOptions !== undefined && record.initializationOptions !== null) {
      this.config = mergeConfig(this.config, record.initializationOptions);
    }
    this.workspaceRoot = workspaceRootFromInitialize(record);

    log(
      `initialized (root ${this.workspaceRoot}, config ${JSON.stringify(this.config)}, ` +
        `languages ${this.languages.all().map((adapter) => adapter.id).join(", ")}, runner ${RUNNER_PATH})`,
    );

    const capabilities: Record<string, unknown> = {
      textDocumentSync: {
        openClose: true,
        change: 1, // full document sync
        save: { includeText: false },
      },
    };
    if (this.config.inlineHints) capabilities.inlayHintProvider = true;

    return { capabilities, serverInfo: { name: SERVER_NAME, version: SERVER_VERSION } };
  }

  didOpen(params: unknown): void {
    const record = isRecord(params) ? params : {};
    const textDocument = isRecord(record.textDocument) ? record.textDocument : null;
    if (!textDocument || typeof textDocument.uri !== "string") return;

    const existing = this.docs.get(textDocument.uri);
    if (existing) {
      this.docs.delete(existing.uri);
      existing.dispose();
    }

    const version = typeof textDocument.version === "number" ? textDocument.version : 0;
    const doc = new Document(
      this,
      textDocument.uri,
      typeof textDocument.languageId === "string" ? textDocument.languageId : "",
      typeof textDocument.text === "string" ? textDocument.text : "",
      version,
    );
    this.docs.set(doc.uri, doc);
    this.scheduleRun(doc, 20);
  }

  didChange(params: unknown): void {
    const record = isRecord(params) ? params : {};
    const textDocument = isRecord(record.textDocument) ? record.textDocument : null;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (!doc) return;

    doc.applyChanges(record.contentChanges);
    if (typeof textDocument.version === "number" && Number.isFinite(textDocument.version)) {
      doc.version = textDocument.version;
    }
    if (doc.run) doc.run.stale = true;
    this.scheduleRun(doc, this.config.debounceMs);
  }

  didSave(params: unknown): void {
    const record = isRecord(params) ? params : {};
    const textDocument = isRecord(record.textDocument) ? record.textDocument : null;
    if (!textDocument || typeof textDocument.uri !== "string") return;
    const doc = this.docs.get(textDocument.uri);
    if (doc) this.scheduleRun(doc, 0);
  }

  didClose(params: unknown): void {
    const record = isRecord(params) ? params : {};
    const textDocument = isRecord(record.textDocument) ? record.textDocument : null;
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
    this.requestInlayHintRefresh();
  }

  didChangeConfiguration(params: unknown): void {
    const record = isRecord(params) ? params : {};
    const settings = record.settings;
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

  disposeAll(): void {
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

export { buildDiagnostics };
