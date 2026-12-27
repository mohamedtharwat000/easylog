import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

// The server's pause store reads its environment at module load; isolate it
// before dynamically importing the server module below.
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-languages-"));
process.env.EASYLOG_PAUSE_DIR = path.join(tempRoot, "paused");
process.env.EASYLOG_DISABLED_FILE = path.join(tempRoot, "disabled");
process.env.EASYLOG_PAUSE_POLL_MS = "20";
test.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

import {
  resolveDocumentPath,
  languageExtension,
} from "../../shared/document";
import {
  descriptorForFilename,
  descriptorForLanguageId,
  isSupportedLanguageId,
  supportedLanguageDisplayList,
  supportedLanguageIds,
} from "../../shared/languages";
import { mergeLanguage } from "../../shared/dialog";
import {
  BashLanguageAdapter,
  CLanguageAdapter,
  GoLanguageAdapter,
  JavaLanguageAdapter,
  JavaScriptLanguageAdapter,
  KotlinLanguageAdapter,
  LuaLanguageAdapter,
  PhpLanguageAdapter,
  PythonLanguageAdapter,
  RustLanguageAdapter,
  SwiftLanguageAdapter,
} from "../src/languages";
import { LanguageRegistry, createDefaultLanguageRegistry } from "../src/languages";
import type { LanguageAdapter, LanguageRunRequest } from "../src/languages/types";
import { RunnerClient } from "../src/runner-client";
import type { RunnerClient as RunnerClientType, RunnerDocument, RunnerHost } from "../src/runner-client";
import type {
  RunnerTransport,
  RunnerTransportHandlers,
  RunnerTransportStartOptions,
} from "../src/runner-transport";

class FakeTransport implements RunnerTransport {
  handlers: RunnerTransportHandlers | null = null;
  sent: Record<string, unknown>[] = [];
  killed = false;

  get pid(): number | undefined {
    return 4242;
  }

  start(handlers: RunnerTransportHandlers, _options: RunnerTransportStartOptions): void {
    this.handlers = handlers;
  }

  send(message: Record<string, unknown>): boolean {
    this.sent.push(message);
    if (message.type === "run") {
      const id = message.id;
      setTimeout(() => {
        this.handlers?.onMessage({
          type: "events",
          id,
          events: [
            {
              kind: "log",
              line: 0,
              column: 0,
              preview: "fake ok",
              text: "fake ok",
              textLanguage: "text",
              dataType: "str",
            },
          ],
        });
        this.handlers?.onMessage({ type: "settled", id });
      }, 0);
    }
    return true;
  }

  kill(): void {
    this.killed = true;
    this.handlers = null;
  }

  isAlive(): boolean {
    return Boolean(this.handlers) && !this.killed;
  }
}

class FakeAdapter implements LanguageAdapter {
  readonly id = "fake";
  readonly displayName = "Fake Language";
  readonly languageIds = ["fake"] as const;
  readonly extensions = [".fake"] as const;
  readonly requests: LanguageRunRequest[] = [];
  readonly transports: FakeTransport[] = [];
  doc: RunnerDocument | null = null;

  skipReason(): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClientType {
    this.doc = doc;
    return new RunnerClient(host, doc, () => {
      const transport = new FakeTransport();
      this.transports.push(transport);
      return transport;
    });
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    this.requests.push({ ...request });
    return {
      id: request.id,
      code: request.code,
      filename: request.filename,
      showValues: request.showValues,
      timeoutMs: request.timeoutMs,
      adapter: this.id,
    };
  }
}

class CapturingConnection {
  notifications: Array<{ method: string; params: any }> = [];

  onMessage(): void {}

  notify(method: string, params: unknown): void {
    this.notifications.push({ method, params });
  }

  send(): void {}
}

function diagnosticTexts(notifications: Array<{ method: string; params: any }>): string[] {
  const texts: string[] = [];
  for (const notification of notifications) {
    if (notification.method !== "textDocument/publishDiagnostics") continue;
    for (const diagnostic of notification.params.diagnostics || []) {
      const message = diagnostic.message;
      texts.push(
        typeof message === "string"
          ? message
          : message && typeof message.value === "string"
            ? message.value
            : "",
      );
    }
  }
  return texts;
}

test("shared language catalog drives document paths and editor language lists", () => {
  const ids = supportedLanguageIds();
  for (const id of ["javascript", "javascriptreact", "typescript", "typescriptreact", "python", "lua", "shellscript", "php", "c", "cpp", "java", "kotlin", "go", "swift", "rust"]) {
    assert.ok(ids.includes(id), `catalog includes ${id}`);
  }
  assert.equal(isSupportedLanguageId("python"), true);
  assert.equal(isSupportedLanguageId("plaintext"), false);

  assert.equal(descriptorForLanguageId("python")?.id, "python");
  assert.equal(descriptorForFilename("src/models.py")?.id, "python");
  assert.equal(descriptorForFilename("src/models.PY")?.id, "python");
  assert.equal(descriptorForFilename("src/component.tsx")?.id, "javascript");
  assert.equal(descriptorForFilename("README.md"), null);

  assert.equal(languageExtension("python"), ".py");
  assert.equal(languageExtension("typescriptreact"), ".tsx");
  assert.equal(resolveDocumentPath("untitled:scratch", "python", "/work").endsWith(".py"), true);

  assert.equal(descriptorForLanguageId("lua")?.id, "lua");
  assert.equal(descriptorForFilename("tools/run.lua")?.id, "lua");
  assert.equal(descriptorForFilename("src/main.c")?.id, "c");
  assert.equal(descriptorForFilename("src/main.cpp")?.id, "cpp");
  assert.equal(descriptorForFilename("src/main.hpp")?.id, "cpp");
  assert.equal(descriptorForFilename("src/helper.h")?.id, "c");

  assert.equal(languageExtension("lua"), ".lua");
  assert.equal(languageExtension("c"), ".c");
  assert.equal(languageExtension("cpp"), ".cpp");

  assert.equal(descriptorForFilename("scripts/deploy.sh")?.id, "bash");
  assert.equal(descriptorForFilename("scripts/deploy.bash")?.id, "bash");
  assert.equal(descriptorForLanguageId("shellscript")?.id, "bash");
  assert.equal(descriptorForFilename("src/index.php")?.id, "php");
  assert.equal(descriptorForFilename("src/Main.kt")?.id, "kotlin");
  assert.equal(languageExtension("shellscript"), ".sh");
  assert.equal(languageExtension("php"), ".php");
  assert.equal(languageExtension("kotlin"), ".kt");

  assert.equal(descriptorForFilename("src/Main.java")?.id, "java");
  assert.equal(descriptorForFilename("cmd/server/main.go")?.id, "go");
  assert.equal(descriptorForFilename("Sources/App.swift")?.id, "swift");
  assert.equal(descriptorForFilename("src/lib.rs")?.id, "rust");
  assert.equal(languageExtension("java"), ".java");
  assert.equal(languageExtension("go"), ".go");
  assert.equal(languageExtension("swift"), ".swift");
  assert.equal(languageExtension("rust"), ".rs");

  assert.equal(
    supportedLanguageDisplayList(),
    "JavaScript, TypeScript, Python, Lua, Bash, PHP, C, C++, Java, Kotlin, Go, Swift, or Rust",
  );
});

test("dialog fence languages prefer richer languages when lines merge", () => {
  assert.equal(mergeLanguage("text", "json"), "json");
  assert.equal(mergeLanguage("json", "python"), "python");
  assert.equal(mergeLanguage("python", "js"), "js");
  assert.equal(mergeLanguage("python", "text"), "python");
  assert.equal(mergeLanguage("unknown", "text"), "text");
});

test("LanguageRegistry resolves by language id first, extension second, and rejects duplicates", () => {
  const byId = { id: "a", displayName: "A", languageIds: ["alpha"], extensions: [".short"], skipReason: () => null } as unknown as LanguageAdapter;
  const byExt = { id: "b", displayName: "B", languageIds: ["beta"], extensions: [".x", ".longx"], skipReason: () => null } as unknown as LanguageAdapter;
  const registry = new LanguageRegistry([byId, byExt]);

  assert.equal(registry.forLanguageId("alpha"), byId);
  assert.equal(registry.forLanguageId("ALPHA"), byId, "language ids are case-insensitive");
  assert.equal(registry.forLanguageId("missing"), null);

  assert.equal(registry.forDocument("missing", "file.short"), byId);
  assert.equal(registry.forDocument("beta", "file.short"), byExt, "language id wins over extension");
  assert.equal(registry.forDocument("missing", "file.longx"), byExt);
  assert.equal(registry.forDocument("missing", "file.unknown"), null);
  assert.deepEqual(registry.all().map((adapter) => adapter.id), ["a", "b"]);

  const duplicate: LanguageAdapter = {
    id: "dup",
    displayName: "Dup",
    languageIds: ["alpha"],
    extensions: [],
    skipReason: () => null,
    createRunner: () => {
      throw new Error("unused");
    },
    createRunMessage: () => ({}),
  };
  assert.throws(() => new LanguageRegistry([byId, duplicate]), /Duplicate language id/);
});

test("default registry injects every built-in language adapter", () => {
  const registry = createDefaultLanguageRegistry();
  assert.deepEqual(
    registry.all().map((adapter) => adapter.id),
    ["javascript", "python", "lua", "bash", "php", "c", "cpp", "java", "kotlin", "go", "swift", "rust"],
  );
  assert.ok(registry.forLanguageId("python") instanceof PythonLanguageAdapter);
  assert.ok(registry.forLanguageId("typescript") instanceof JavaScriptLanguageAdapter);
  assert.ok(registry.forLanguageId("lua") instanceof LuaLanguageAdapter);
  assert.ok(registry.forLanguageId("shellscript") instanceof BashLanguageAdapter);
  assert.ok(registry.forLanguageId("php") instanceof PhpLanguageAdapter);
  assert.ok(registry.forLanguageId("c") instanceof CLanguageAdapter);
  assert.ok(registry.forLanguageId("cpp") instanceof CLanguageAdapter);
  assert.ok(registry.forLanguageId("java") instanceof JavaLanguageAdapter);
  assert.ok(registry.forLanguageId("kotlin") instanceof KotlinLanguageAdapter);
  assert.ok(registry.forLanguageId("go") instanceof GoLanguageAdapter);
  assert.ok(registry.forLanguageId("swift") instanceof SwiftLanguageAdapter);
  assert.ok(registry.forLanguageId("rust") instanceof RustLanguageAdapter);
  assert.equal(registry.forDocument("plaintext", "/p/main.c")?.id, "c");
  assert.equal(registry.forDocument("plaintext", "/p/main.cpp")?.id, "cpp");
  assert.equal(registry.forDocument("plaintext", "/p/data.lua")?.id, "lua");
  assert.equal(registry.forDocument("plaintext", "/p/deploy.sh")?.id, "bash");
  assert.equal(registry.forDocument("plaintext", "/p/index.php")?.id, "php");
  assert.equal(registry.forDocument("plaintext", "/p/Main.java")?.id, "java");
  assert.equal(registry.forDocument("plaintext", "/p/Main.kt")?.id, "kotlin");
  assert.equal(registry.forDocument("plaintext", "/p/main.go")?.id, "go");
  assert.equal(registry.forDocument("plaintext", "/p/main.swift")?.id, "swift");
  assert.equal(registry.forDocument("plaintext", "/p/main.rs")?.id, "rust");
  assert.ok(registry.forLanguageId("pythonreact") === null);
});

test("language adapters own their skip rules and runner protocol messages", () => {
  const js = new JavaScriptLanguageAdapter();
  assert.equal(js.skipReason({ filename: "/p/types.d.ts", languageId: "typescript", text: "" }), "declaration files are not evaluated");
  assert.match(
    js.skipReason({ filename: "/p/node_modules/pkg/index.js", languageId: "javascript", text: "" }) || "",
    /node_modules/,
  );
  assert.equal(js.skipReason({ filename: "/p/src/app.ts", languageId: "typescript", text: "" }), null);
  assert.deepEqual(
    js.createRunMessage({ id: 7, code: "x", filename: "/p/a.ts", showValues: true, timeoutMs: 900 }),
    { id: 7, code: "x", filename: "/p/a.ts", showValues: true, asyncTimeoutMs: 900 },
  );

  const python = new PythonLanguageAdapter();
  assert.match(
    python.skipReason({ filename: "/p/mod.pyi", languageId: "python", text: "" }) || "",
    /stub/,
  );
  assert.match(
    python.skipReason({ filename: "/p/__pycache__/mod.py", languageId: "python", text: "" }) || "",
    /__pycache__/,
  );
  assert.match(
    python.skipReason({ filename: "C:\\venv\\Lib\\site-packages\\pkg\\mod.py", languageId: "python", text: "" }) || "",
    /installed packages/,
  );
  assert.match(
    python.skipReason({ filename: "/usr/lib/python3/dist-packages/pkg.py", languageId: "python", text: "" }) || "",
    /installed packages/,
  );
  assert.equal(python.skipReason({ filename: "/p/src/app.py", languageId: "python", text: "" }), null);
  assert.deepEqual(
    python.createRunMessage({ id: 8, code: "print(1)", filename: "/p/app.py", showValues: false, timeoutMs: 700 }),
    { id: 8, code: "print(1)", filename: "/p/app.py", showValues: false, asyncTimeoutMs: 700 },
  );

  for (const Adapter of [
    BashLanguageAdapter,
    PhpLanguageAdapter,
    JavaLanguageAdapter,
    KotlinLanguageAdapter,
    GoLanguageAdapter,
    SwiftLanguageAdapter,
    RustLanguageAdapter,
  ]) {
    const adapter = new Adapter();
    assert.equal(adapter.skipReason({ filename: `/p/main${adapter.extensions[0]}`, languageId: adapter.languageIds[0], text: "" }), null);
    assert.deepEqual(
      adapter.createRunMessage({ id: 9, code: "code", filename: "/p/main.x", showValues: true, timeoutMs: 800 }),
      {
        id: 9,
        code: "code",
        filename: "/p/main.x",
        showValues: true,
        timeoutMs: 800,
        asyncTimeoutMs: 800,
      },
      `${adapter.id} sends console-only source and timeout hints`,
    );
  }
});

test("EasyLogServer injects language adapters through its registry", async () => {
  const { EasyLogServer } = await import("../src/server");
  const adapter = new FakeAdapter();
  const registry = new LanguageRegistry([adapter]);
  const connection = new CapturingConnection();
  const server = new EasyLogServer(connection as any, registry);
  try {
    server.initialize({
      rootUri: pathToFileURL(tempRoot).href,
      capabilities: {},
      initializationOptions: { debounceMs: 0, timeoutMs: 1234, showValues: true },
    });

    const file = path.join(tempRoot, "sample.fake");
    const uri = pathToFileURL(file).href;
    server.didOpen({
      textDocument: { uri, languageId: "fake", version: 1, text: "adapter code" },
    });

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !diagnosticTexts(connection.notifications).includes("fake ok")) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const published = connection.notifications.filter(
      (notification: { method: string }) => notification.method === "textDocument/publishDiagnostics",
    );
    assert.ok(published.length > 0, "server published diagnostics");
    const latest = published[published.length - 1];
    assert.deepEqual(
      (latest.params.diagnostics as Array<{ message: unknown }>).map((diagnostic) => {
        const message = diagnostic.message;
        return typeof message === "string"
          ? message
          : message && typeof message === "object" && "value" in message
            ? String((message as { value: unknown }).value)
            : "";
      }),
      ["fake ok"],
    );
    assert.equal(adapter.doc?.filename, file);
    assert.equal(adapter.doc?.languageId, "fake");
    assert.equal(adapter.requests.length, 1);
    assert.deepEqual(adapter.requests[0], {
      id: 1,
      code: "adapter code",
      filename: file,
      showValues: true,
      timeoutMs: 1234,
    });

    const transport = adapter.transports[0];
    assert.ok(transport, "adapter transport was created and used");
    assert.equal(transport.sent[0].type, "run");
    assert.equal(transport.sent[0].adapter, "fake", "run message comes from the adapter");
    assert.equal(transport.sent[0].timeoutMs, 1234);
    assert.ok(published.some((notification) => notification.params.uri === uri));
  } finally {
    server.disposeAll();
  }
});
