"use strict";

const { spawn } = require("node:child_process");

const REQUEST_TIMEOUT_MS = 15000;

/**
 * Minimal LSP client for the EasyLog server. Keeps VS Code free of runtime
 * dependencies and lets us handle the server's Markdown diagnostics directly.
 */
class LspClient {
  constructor({ serverPath, cwd, onDiagnostics, onLog, onExit }) {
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

  start({ rootUri, workspaceFolders, initializationOptions }) {
    const env = { ...process.env };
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

    child.stdout.on("data", (chunk) => this.onData(chunk));
    child.stderr.on("data", (chunk) => this.onLog(String(chunk)));
    child.on("error", (error) => {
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

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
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

  send(message) {
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed) return;
    try {
      const body = Buffer.from(JSON.stringify(message), "utf8");
      child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      child.stdin.write(body);
    } catch (error) {
      this.onLog(`EasyLog client write failed: ${error.message}\n`);
    }
  }

  onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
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

      let message;
      try {
        message = JSON.parse(body);
      } catch (error) {
        this.onLog(`EasyLog client received invalid JSON: ${error.message}\n`);
        continue;
      }
      this.dispatch(message);
    }
  }

  dispatch(message) {
    if (!message || typeof message !== "object") return;

    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || "EasyLog LSP error"));
      else pending.resolve(message.result);
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params || {};
      this.onDiagnostics(params.uri, Array.isArray(params.diagnostics) ? params.diagnostics : []);
      return;
    }
    if (message.method === "window/logMessage" && message.params && message.params.message) {
      this.onLog(`${message.params.message}\n`);
    }
    // The server does not normally send requests, but answer if it ever does.
    if (message.id !== undefined) {
      this.send({ jsonrpc: "2.0", id: message.id, result: null });
    }
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async stop() {
    this.stopping = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    try {
      await this.request("shutdown", null, 2000);
      this.notify("exit", null);
    } catch (error) {
      // Fall through to kill.
    }

    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null || !this.child) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch (error) {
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

module.exports = { LspClient };
