import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

const REQUEST_TIMEOUT_MS = 15000;

export interface LspExitInfo {
  error?: Error;
  code?: number | null;
  signal?: NodeJS.Signals | null;
}

export interface LspClientOptions {
  serverPath: string;
  cwd: string;
  onDiagnostics?: (uri: string, diagnostics: unknown[]) => void;
  onLog?: (text: string) => void;
  onExit?: (info: LspExitInfo) => void;
}

export interface LspStartOptions {
  rootUri: string | null;
  workspaceFolders: Array<{ uri: string; name?: string }> | null;
  initializationOptions?: Record<string, unknown>;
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

/**
 * Minimal LSP client for the EasyLog server. Keeps VS Code free of runtime
 * dependencies and lets us handle the server's Markdown diagnostics directly.
 */
export class LspClient {
  serverPath: string;
  cwd: string;
  onDiagnostics: (uri: string, diagnostics: unknown[]) => void;
  onLog: (text: string) => void;
  onExit: (info: LspExitInfo) => void;
  child: ChildProcess | null;
  buffer: Buffer;
  nextId: number;
  pending: Map<number, PendingRequest>;
  stopping: boolean;

  constructor({ serverPath, cwd, onDiagnostics, onLog, onExit }: LspClientOptions) {
    this.serverPath = serverPath;
    this.cwd = cwd;
    this.onDiagnostics = onDiagnostics || (() => {});
    this.onLog = onLog || (() => {});
    this.onExit = onExit || (() => {});
    this.child = null;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.stopping = false;
  }

  start({ rootUri, workspaceFolders, initializationOptions }: LspStartOptions): Promise<unknown> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // VS Code's extension host itself runs in Electron; its executable needs
    // this flag to launch the language server as plain Node.
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;

    const child = spawn(process.execPath, [this.serverPath], {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr.on("data", (chunk: Buffer) => this.onLog(String(chunk)));
    child.on("error", (error: Error) => {
      this.rejectPending(error);
      if (!this.stopping) this.onExit({ error });
    });
    child.on("exit", (code, signal) => {
      if (this.child === child) this.child = null;
      this.rejectPending(new Error(`EasyLog server exited (${signal || `code ${code}`})`));
      if (!this.stopping) this.onExit({ code, signal });
    });

    return this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "easylog-vscode" },
      rootUri: rootUri || null,
      workspaceFolders: workspaceFolders || null,
      capabilities: {},
      initializationOptions: initializationOptions || {},
    }).then((result) => {
      this.notify("initialized", {});
      return result;
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    const child = this.child;
    if (!child || child.killed) {
      return Promise.reject(new Error("EasyLog server is not running"));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`EasyLog request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  send(message: unknown): void {
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed) return;
    try {
      const json = JSON.stringify(message);
      if (json === undefined) return;
      const body = Buffer.from(json, "utf8");
      child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      child.stdin.write(body);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.onLog(`EasyLog client write failed: ${text}\n`);
    }
  }

  onData(chunk: Buffer | string): void {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buffer = this.buffer.length === 0 ? data : Buffer.concat([this.buffer, data]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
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
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        this.onLog(`EasyLog client received invalid JSON: ${text}\n`);
        continue;
      }
      this.dispatch(message);
    }
  }

  dispatch(rawMessage: unknown): void {
    if (!rawMessage || typeof rawMessage !== "object") return;
    const message = rawMessage as LspMessage;

    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id as number);
      if (!pending) return;
      this.pending.delete(message.id as number);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || "EasyLog LSP error"));
      else pending.resolve(message.result);
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = (message.params || {}) as Record<string, unknown>;
      this.onDiagnostics(
        String(params.uri),
        Array.isArray(params.diagnostics) ? params.diagnostics : [],
      );
      return;
    }
    if (
      message.method === "window/logMessage" &&
      message.params &&
      typeof message.params.message === "string"
    ) {
      this.onLog(`${message.params.message}\n`);
    }
    // The server does not normally send requests, but answer if it ever does.
    if (message.id !== undefined) {
      this.send({ jsonrpc: "2.0", id: message.id, result: null });
    }
  }

  rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    try {
      await this.request("shutdown", null, 2000);
      this.notify("exit", null);
    } catch {
      // Fall through to kill.
    }

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null || !this.child) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        resolve();
      }, 1000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
