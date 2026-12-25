"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SERVER_ENTRY =
  process.env.EASYLOG_SERVER_ENTRY || path.join(__dirname, "..", "dist", "easylog-server.cjs");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeProject(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-test-"));
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(dir, relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, contents, "utf8");
  }
  return dir;
}

function languageIdFor(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".ts":
      return "typescript";
    case ".tsx":
      return "typescriptreact";
    case ".jsx":
      return "javascriptreact";
    default:
      return "javascript";
  }
}

class LspClient {
  constructor(options = {}) {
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

    this.server.stdout.on("data", (chunk) => this.onData(chunk));
    this.server.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
    });
    this.server.stdin.on("error", () => {});
  }

  onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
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

  onMessage(message) {
    // Server-initiated requests (workspace/inlayHint/refresh): acknowledge so
    // the server stays happy and let tests observe the refresh count.
    if (message.id !== undefined && message.id !== null && typeof message.method === "string") {
      if (message.method === "workspace/inlayHint/refresh") this.inlayRefreshCount += 1;
      this.send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }

    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(`LSP error ${message.error.code}: ${message.error.message}`);
        error.code = message.error.code;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params || {};
      const diagnostics = (params.diagnostics || []).map((diagnostic) => ({
        ...diagnostic,
        rawMessage: diagnostic.message,
        message: diagnosticMessageText(diagnostic.message),
      }));
      const snapshot = {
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

  send(message) {
    if (this.exited || this.server.stdin.destroyed) return;
    const body = Buffer.from(JSON.stringify(message), "utf8");
    this.server.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.server.stdin.write(body);
  }

  request(method, params, timeoutMs = 15000) {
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

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async initialize(initializationOptions) {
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
    return result;
  }

  didOpen(filePath, text, options = {}) {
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

  didChange(uri, text, version) {
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  didChangeIncremental(uri, range, text, version) {
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ range, text }],
    });
  }

  didSave(uri) {
    this.notify("textDocument/didSave", { textDocument: { uri } });
  }

  didClose(uri) {
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  didChangeConfiguration(settings) {
    this.notify("workspace/didChangeConfiguration", { settings });
  }

  inlayHints(uri, range) {
    return this.request("textDocument/inlayHint", {
      textDocument: { uri },
      range: range || {
        start: { line: 0, character: 0 },
        end: { line: 100000, character: 0 },
      },
    });
  }

  /**
   * Wait until a published diagnostics snapshot satisfies `predicate`.
   * Options: timeoutMs, minVersion, afterSeq.
   */
  waitForDiagnostics(uri, predicate, options = {}) {
    const timeoutMs = options.timeoutMs ?? 15000;
    const minVersion = options.minVersion ?? 0;
    const afterSeq = options.afterSeq ?? 0;

    const matches = (snapshot) => {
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

  async stop() {
    if (this.exited) return;
    try {
      await this.request("shutdown", null, 2000);
      this.notify("exit", null);
    } catch (error) {
      // Fall through to force kill.
    }
    const timeout = sleep(2000).then(() => "timeout");
    const result = await Promise.race([this.exitPromise, timeout]);
    if (result === "timeout") {
      this.server.kill("SIGKILL");
      await this.exitPromise;
    }
  }
}

function diagnosticMessageText(message) {
  if (typeof message === "string") return message;
  if (message && typeof message.value === "string") return message.value;
  return "";
}

function diagnosticText(snapshot) {
  return (snapshot.diagnostics || []).map((diag) => diag.message).join("\n");
}

function findDiagnostic(snapshot, line) {
  return (snapshot.diagnostics || []).find(
    (diag) => diag.range && diag.range.start && diag.range.start.line === line,
  );
}

module.exports = {
  LspClient,
  SERVER_ENTRY,
  diagnosticMessageText,
  diagnosticText,
  findDiagnostic,
  languageIdFor,
  makeProject,
  sleep,
};
