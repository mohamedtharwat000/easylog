import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { instrumentC } from "../src/c-instrument";
import { instrumentLua } from "../src/lua-instrument";
import { WorkerTransport } from "../src/runner-transport";
import { runtimeDirectory } from "../src/runtimes/cache";
import { runtimeDefinition } from "../src/runtimes/catalog";
import type { RuntimeId } from "../src/runtimes/catalog";

interface RunOutcome {
  events: Array<Record<string, any>>;
  settled: boolean;
}

/**
 * True when a fallback runtime is already unpacked locally, so tests never
 * trigger a network download. Run `npm test` once after using the fallback
 * (or pre-populate `EASYLOG_RUNTIME_DIR`) to enable these integration tests.
 */
function runtimeCached(id: RuntimeId): boolean {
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

interface PendingRun {
  events: Array<Record<string, any>>;
  resolve: (outcome: RunOutcome) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * One started worker process that can run several programs in sequence,
 * mirroring how `RunnerClient` reuses a live transport across edits.
 */
class WorkerSession {
  transport: WorkerTransport;
  pending: PendingRun | null = null;
  pongs = 0;

  constructor(runtime: string) {
    this.transport = new WorkerTransport(runtime);
    this.transport.start(
      {
        onMessage: (payload) => this.onMessage(payload),
        onExit: (code, signal) => this.fail(new Error(`Worker exited (${code}, ${signal})`)),
        onError: (error) => this.fail(error),
      },
      { cwd: process.cwd() },
    );
  }

  private onMessage(payload: unknown): void {
    const record = payload as Record<string, any>;
    if (record.type === "pong") {
      this.pongs += 1;
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    if (record.type === "events" && Array.isArray(record.events)) {
      pending.events.push(...record.events);
    } else if (record.type === "settled") {
      this.pending = null;
      clearTimeout(pending.timer);
      pending.resolve({ events: pending.events, settled: true });
    }
  }

  private fail(error: Error): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  run(message: Record<string, unknown>, timeoutMs = 90_000): Promise<RunOutcome> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error(`Timed out waiting for ${message.runtime} run to settle`));
      }, timeoutMs);
      this.pending = { events: [], resolve, reject, timer };
      if (!this.transport.send({ type: "run", ...message })) {
        this.fail(new Error("Unable to send run message to the worker"));
      }
    });
  }

  kill(): void {
    this.fail(new Error("Worker session was killed"));
    this.transport.kill();
  }
}

test("worker reports an error event for an unknown fallback runtime and stays usable", async () => {
  const session = new WorkerSession("unknown-runtime");
  try {
    const outcome = await session.run({
      id: 1,
      runtime: "unknown-runtime",
      code: "",
      filename: "/tmp/unknown.txt",
      showValues: false,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    assert.equal(outcome.settled, true);
    assert.equal(outcome.events.length, 1);
    assert.equal(outcome.events[0].kind, "error");
    assert.match(String(outcome.events[0].preview), /Unknown fallback runtime/);
    assert.match(String(outcome.events[0].text), /unknown-runtime/);
  } finally {
    session.kill();
  }
});

test("wasmoon fallback runs Lua with probes, logs, and top-level errors", { skip: !runtimeCached("wasmoon") }, async () => {
  const session = new WorkerSession("wasmoon");
  try {
    const source = [
      "local x = 5",
      'local items = { 1, 2, "three" }',
      'print("hi", x)',
      "for i = 1, 2 do",
      '  print("loop", i)',
      "end",
      "x = x + 1",
      "",
    ].join("\n");
    const outcome = await session.run({
      id: 11,
      runtime: "wasmoon",
      code: instrumentLua(source, true),
      filename: "/tmp/demo.lua",
      showValues: true,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    assert.deepEqual(
      outcome.events.map((event) => [event.kind, event.line, event.preview]),
      [
        ["value", 0, "x = 5"],
        ["value", 1, 'items = { 1, 2, "three" }'],
        ["log", 2, "hi  5"],
        ["log", 4, "loop  1"],
        ["log", 4, "loop  2"],
        ["value", 6, "x = 6"],
      ],
    );
    const failing = await session.run({
      id: 12,
      runtime: "wasmoon",
      code: instrumentLua(['local ok = 1', 'error("lua boom")', ""].join("\n"), true),
      filename: "/tmp/fail.lua",
      showValues: true,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    const error = failing.events.find((event) => event.kind === "error");
    assert.ok(error, "runtime error event is emitted");
    assert.equal(error.line, 1);
    assert.match(String(error.preview), /lua boom/);
  } finally {
    session.kill();
  }
});

test("wasmoon fallback can be killed while stuck in a blocking Lua loop", { skip: !runtimeCached("wasmoon") }, async () => {
  const session = new WorkerSession("wasmoon");
  const transport = session.transport;
  try {
    transport.send({
      type: "run",
      id: 21,
      runtime: "wasmoon",
      code: "while true do end\n",
      filename: "/tmp/loop.lua",
      showValues: false,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    const deadline = Date.now() + 10_000;
    while (transport.phase !== "running" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(transport.phase, "running", "the worker reports when user code starts");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const pongsBefore = session.pongs;
    transport.send({ type: "ping" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(session.pongs, pongsBefore, "a blocking wasm loop cannot answer heartbeats");
    assert.equal(transport.isAlive(), true);
    transport.kill();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(transport.isAlive(), false, "SIGKILL stops the blocked worker process");
  } finally {
    session.kill();
  }
});

test("Pyodide fallback runs Python with probes, output, and top-level await", { skip: !runtimeCached("pyodide") }, async () => {
  const session = new WorkerSession("pyodide");
  try {
    const outcome = await session.run({
      id: 31,
      runtime: "pyodide",
      code: ['name = "Ada"', "total = 6 * 7", 'print("hi", name, total)', ""].join("\n"),
      filename: "/tmp/demo.py",
      showValues: true,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    assert.deepEqual(
      outcome.events.map((event) => [event.kind, event.line, event.preview]),
      [
        ["value", 0, "name = 'Ada'"],
        ["value", 1, "total = 42"],
        ["log", 2, "hi Ada 42"],
      ],
    );

    const awaited = await session.run({
      id: 32,
      runtime: "pyodide",
      code: [
        "import asyncio",
        'start = "go"',
        "async def work():",
        "    await asyncio.sleep(0.02)",
        '    print("awaited", 42)',
        "task = asyncio.create_task(work())",
        "await task",
        "",
      ].join("\n"),
      filename: "/tmp/async.py",
      showValues: true,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    assert.equal(awaited.events[0].preview, "start = 'go'");
    assert.ok(awaited.events.some((event) => event.kind === "log" && event.preview === "awaited 42"));
  } finally {
    session.kill();
  }
});

test("Clang WASM fallback compiles and runs C with probes", { skip: !runtimeCached("clang") }, async () => {
  const session = new WorkerSession("clang");
  try {
    const source = [
      "#include <stdio.h>",
      "int main(void) {",
      "  int x = 5;",
      "  int arr[3] = {4, 5, 6};",
      '  printf("x=%d\\n", x);',
      "  x = x + 1;",
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const outcome = await session.run({
      id: 41,
      runtime: "clang",
      language: "c",
      code: instrumentC(source, "c", true),
      filename: "/tmp/demo.c",
      showValues: true,
      timeoutMs: 5000,
      asyncTimeoutMs: 5000,
    });
    assert.deepEqual(
      outcome.events.map((event) => [event.kind, event.line, event.preview]),
      [
        ["value", 2, "x = 5"],
        ["value", 3, "arr = [4, 5, 6]"],
        ["log", 4, "x=5"],
        ["value", 5, "x = 6"],
      ],
    );
  } finally {
    session.kill();
  }
});
