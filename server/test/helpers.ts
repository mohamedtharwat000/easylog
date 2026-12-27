import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { runtimeDirectory } from "../src/runtimes/cache";
import { runtimeDefinition, type RuntimeId } from "../src/runtimes/catalog";

/**
 * True when a package runtime is already unpacked locally, so tests never
 * trigger a network download. Pre-populate `EASYLOG_RUNTIME_DIR` (or run the
 * language once in an editor) to enable the integration tests that use it.
 */
export function runtimeCached(id: RuntimeId): boolean {
  const definition = runtimeDefinition(id);
  try {
    const marker = JSON.parse(
      fs.readFileSync(path.join(runtimeDirectory(definition), "runtime.json"), "utf8"),
    );
    return (
      marker.id === definition.id &&
      marker.version === definition.version &&
      Array.isArray(marker.packages) &&
      marker.packages.length === definition.packages.length
    );
  } catch {
    return false;
  }
}

export const SERVER_ENTRY =
  process.env.EASYLOG_SERVER_ENTRY || path.join(__dirname, "..", "dist", "easylog-server.cjs");

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface RawLspDiagnostic {
  range: LspRange;
  severity?: number;
  source?: string;
  code?: string | number;
  message: unknown;
  data?: { dataType?: string };
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  source?: string;
  code?: string | number;
  message: string;
  rawMessage: unknown;
  data?: { dataType?: string };
}

export interface DiagnosticSnapshot {
  uri: string | undefined;
  version: number | undefined;
  diagnostics: LspDiagnostic[];
  seq: number;
  at: number;
}

export interface InitializeResult {
  serverInfo: { name: string; version: string };
  capabilities: {
    hoverProvider?: unknown;
    inlayHintProvider?: unknown;
    textDocumentSync: { openClose?: boolean; change?: number; save?: { includeText?: boolean } };
  };
}

export interface InlayHintInfo {
  position: LspPosition;
  label: string;
  tooltip: { kind: string; value: string };
  paddingLeft: boolean;
  paddingRight: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface LspMessage {
  id?: number | string | null;
  method?: string;
  params?: any;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function makeProject(files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-test-"));
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(dir, relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, contents, "utf8");
  }
  return dir;
}

export function languageIdFor(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".ts":
      return "typescript";
    case ".tsx":
      return "typescriptreact";
    case ".jsx":
      return "javascriptreact";
    case ".py":
    case ".pyw":
      return "python";
    case ".lua":
      return "lua";
    case ".sh":
    case ".bash":
      return "shellscript";
    case ".php":
      return "php";
    case ".c":
    case ".h":
      return "c";
    case ".cpp":
    case ".cc":
    case ".cxx":
    case ".hpp":
    case ".hh":
    case ".hxx":
      return "cpp";
    case ".java":
      return "java";
    case ".kt":
      return "kotlin";
    case ".go":
      return "go";
    case ".swift":
      return "swift";
    case ".rs":
      return "rust";
    default:
      return "javascript";
  }
}

export class LspClient {
  cwd: string;
  server: ChildProcessWithoutNullStreams;
  nextId: number;
  pending: Map<number, PendingRequest>;
  diagnostics: Map<string, DiagnosticSnapshot>;
  history: DiagnosticSnapshot[];
  seq: number;
  inlayRefreshCount: number;
  buffer: Buffer;
  stderr: string;
  exited: boolean;
  exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
    this.cwd = options.cwd || process.cwd();
    this.server = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: this.cwd,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.diagnostics = new Map();
    this.history = [];
    this.seq = 0;
    this.inlayRefreshCount = 0;
    this.buffer = Buffer.alloc(0);
    this.stderr = "";
    this.exited = false;
    this.exitPromise = new Promise((resolve) => {
      this.server.on("exit", (code, signal) => {
        this.exited = true;
        for (const { reject, timer } of this.pending.values()) {
          clearTimeout(timer);
          reject(new Error(`LSP server exited (code ${code}, signal ${signal})\n${this.stderr}`));
        }
        this.pending.clear();
        resolve({ code, signal });
      });
    });

    this.server.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    this.server.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
    this.server.stdin.on("error", () => {});
  }

  onData(chunk: Buffer | string): void {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buffer = this.buffer.length === 0 ? data : Buffer.concat([this.buffer, data]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) throw new Error(`Bad LSP header: ${header}`);
      const length = Number(match[1]);
      const total = headerEnd + 4 + length;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(headerEnd + 4, total).toString("utf8");
      this.buffer = this.buffer.subarray(total);
      this.onMessage(JSON.parse(body));
    }
  }

  onMessage(rawMessage: unknown): void {
    if (!rawMessage || typeof rawMessage !== "object") return;
    const message = rawMessage as LspMessage;
    // Server-initiated requests (workspace/inlayHint/refresh): acknowledge so
    // the server stays happy and let tests observe the refresh count.
    if (
      message.id !== undefined &&
      message.id !== null &&
      typeof message.method === "string"
    ) {
      if (message.method === "workspace/inlayHint/refresh") this.inlayRefreshCount += 1;
      this.send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }

    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      const pending = this.pending.get(message.id as number);
      if (!pending) return;
      this.pending.delete(message.id as number);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(
          `LSP error ${message.error.code}: ${message.error.message}`,
        ) as Error & { code?: number };
        error.code = message.error.code;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params || {};
      const rawDiagnostics: RawLspDiagnostic[] = Array.isArray(params.diagnostics)
        ? params.diagnostics
        : [];
      const diagnostics: LspDiagnostic[] = rawDiagnostics.map((diagnostic) => ({
        ...diagnostic,
        rawMessage: diagnostic.message,
        message: diagnosticMessageText(diagnostic.message),
      }));
      const snapshot: DiagnosticSnapshot = {
        uri: params.uri,
        version: params.version,
        diagnostics,
        seq: ++this.seq,
        at: Date.now(),
      };
      this.diagnostics.set(params.uri, snapshot);
      this.history.push(snapshot);
    }
  }

  send(message: unknown): void {
    if (this.exited || this.server.stdin.destroyed) return;
    const json = JSON.stringify(message);
    if (json === undefined) return;
    const body = Buffer.from(json, "utf8");
    this.server.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.server.stdin.write(body);
  }

  request(method: string, params: unknown, timeoutMs = 15000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for response to ${method}\n${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async initialize(initializationOptions?: unknown): Promise<InitializeResult> {
    const rootUri = pathToFileURL(this.cwd).href;
    const result = await this.request("initialize", {
      processId: process.pid,
      rootUri,
      rootPath: this.cwd,
      capabilities: {},
      initializationOptions: initializationOptions === undefined ? null : initializationOptions,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.cwd) }],
    });
    this.notify("initialized", {});
    return result as InitializeResult;
  }

  didOpen(
    filePath: string,
    text: string,
    options: { languageId?: string; version?: number } = {},
  ): string {
    const uri = pathToFileURL(filePath).href;
    this.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: options.languageId || languageIdFor(filePath),
        version: options.version ?? 1,
        text,
      },
    });
    return uri;
  }

  didChange(uri: string, text: string, version: number | undefined): void {
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  didChangeIncremental(
    uri: string,
    range: LspRange,
    text: string,
    version: number | undefined,
  ): void {
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ range, text }],
    });
  }

  didSave(uri: string): void {
    this.notify("textDocument/didSave", { textDocument: { uri } });
  }

  didClose(uri: string): void {
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  didChangeConfiguration(settings: unknown): void {
    this.notify("workspace/didChangeConfiguration", { settings });
  }

  async inlayHints(uri: string, range?: LspRange): Promise<InlayHintInfo[]> {
    const result = await this.request("textDocument/inlayHint", {
      textDocument: { uri },
      range: range || {
        start: { line: 0, character: 0 },
        end: { line: 100000, character: 0 },
      },
    });
    return result as InlayHintInfo[];
  }

  /**
   * Wait until a published diagnostics snapshot satisfies `predicate`.
   * Options: timeoutMs, minVersion, afterSeq.
   */
  waitForDiagnostics(
    uri: string,
    predicate: (diagnostics: LspDiagnostic[], snapshot: DiagnosticSnapshot) => boolean,
    options: { timeoutMs?: number; minVersion?: number; afterSeq?: number } = {},
  ): Promise<DiagnosticSnapshot> {
    const timeoutMs = options.timeoutMs ?? 15000;
    const minVersion = options.minVersion ?? 0;
    const afterSeq = options.afterSeq ?? 0;

    const matches = (snapshot: DiagnosticSnapshot | undefined): snapshot is DiagnosticSnapshot => {
      if (!snapshot || snapshot.uri !== uri) return false;
      if (snapshot.seq <= afterSeq) return false;
      if ((snapshot.version ?? 0) < minVersion) return false;
      return predicate(snapshot.diagnostics || [], snapshot);
    };

    const existing = this.diagnostics.get(uri);
    if (matches(existing)) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const snapshot = this.diagnostics.get(uri);
        if (matches(snapshot)) {
          clearInterval(timer);
          resolve(snapshot);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          const last = this.diagnostics.get(uri);
          reject(
            new Error(
              `Timed out waiting for diagnostics on ${uri}\n` +
                `Last diagnostics: ${JSON.stringify(last && last.diagnostics, null, 2)}\n` +
                `History count: ${this.history.length}\nServer stderr:\n${this.stderr}`,
            ),
          );
        }
      }, 15);
    });
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    try {
      await this.request("shutdown", null, 2000);
      this.notify("exit", null);
    } catch {
      // Fall through to force kill.
    }
    const timeout = sleep(2000).then(() => "timeout" as const);
    const result = await Promise.race([this.exitPromise, timeout]);
    if (result === "timeout") {
      this.server.kill("SIGKILL");
      await this.exitPromise;
    }
  }
}

export function diagnosticMessageText(message: unknown): string {
  if (typeof message === "string") return message;
  if (
    message &&
    typeof message === "object" &&
    "value" in message &&
    typeof (message as { value?: unknown }).value === "string"
  ) {
    return (message as { value: string }).value;
  }
  return "";
}

export function diagnosticText(snapshot: DiagnosticSnapshot): string {
  return (snapshot.diagnostics || []).map((diag) => diag.message).join("\n");
}

export function findDiagnostic(
  snapshot: { diagnostics?: LspDiagnostic[] },
  line: number,
): LspDiagnostic | undefined {
  return (snapshot.diagnostics || []).find(
    (diag) => diag.range && diag.range.start && diag.range.start.line === line,
  );
}

export function requireDiagnostic(
  snapshot: { diagnostics?: LspDiagnostic[] },
  line: number,
): LspDiagnostic {
  const diagnostic = findDiagnostic(snapshot, line);
  if (!diagnostic) throw new Error(`Expected a diagnostic on line ${line}`);
  return diagnostic;
}
