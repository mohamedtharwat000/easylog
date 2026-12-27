/**
 * Bundled fallback worker (`dist/easylog-worker.cjs`) that hosts the JS/WASM
 * runtimes: Pyodide for Python, wasmoon for Lua, and Clang WASM for C/C++.
 *
 * It runs as a forked Node child process speaking IPC messages. The parent
 * (`WorkerTransport`) uses the same JSON messages as the other runners, plus
 * `ping`/`pong` heartbeats and `status` phase updates. Compilation and await
 * points leave the event loop free to answer pings; a blocking WASM call does
 * not, which is how the parent's watchdog detects a stuck fallback program.
 */

import { singleLinePreview } from "./event-limiter";
import { log } from "./logging";
import { runClang } from "./worker/clang-backend";
import type { WorkerContext, WorkerRunMessage } from "./worker/context";
import { runLua } from "./worker/lua-backend";
import { runPyodide } from "./worker/pyodide-backend";

const RUNTIME_LABELS: Record<string, string> = {
  pyodide: "Pyodide",
  wasmoon: "Lua WASM",
  clang: "Clang WASM",
};

function send(message: unknown): void {
  try {
    process.send?.(message);
  } catch {
    // The parent may already be gone; the exit handler cleans up.
  }
}

function errorMessage(error: unknown): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message)
    : String(error);
}

async function runBackend(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  switch (message.runtime) {
    case "pyodide":
      await runPyodide(message, ctx);
      return;
    case "wasmoon":
      await runLua(message, ctx);
      return;
    case "clang":
      await runClang(message, ctx);
      return;
    default:
      throw new Error(`Unknown fallback runtime: ${String(message.runtime)}`);
  }
}

async function handleRun(message: WorkerRunMessage): Promise<void> {
  const id = message.id;
  let settled = false;
  const ctx: WorkerContext = {
    emit(payload) {
      if (payload.type === "settled" && payload.id === id) settled = true;
      send(payload);
    },
    status(phase, text) {
      send({
        type: "status",
        runtime: message.runtime,
        phase,
        ...(text ? { message: text } : {}),
      });
    },
  };

  try {
    await runBackend(message, ctx);
    if (!settled) {
      ctx.emit({ type: "topLevelSettled", id });
      ctx.emit({ type: "settled", id });
    }
  } catch (error) {
    const reason = errorMessage(error);
    const label = RUNTIME_LABELS[String(message.runtime)] ?? String(message.runtime ?? "fallback");
    const preview = singleLinePreview(reason.split("\n")[0] || "fallback runtime failed");
    ctx.emit({
      type: "events",
      id,
      events: [
        {
          kind: "error",
          line: 0,
          column: 0,
          endLine: 0,
          endColumn: 1,
          preview,
          text: `EasyLog could not run this file with the ${label} fallback runtime.\n\n${reason}`,
        },
      ],
    });
    if (!settled) {
      ctx.emit({ type: "topLevelSettled", id });
      ctx.emit({ type: "settled", id });
    }
  } finally {
    ctx.status("idle");
  }
}

let queue: Promise<void> = Promise.resolve();

process.on("message", (raw: unknown) => {
  if (!raw || typeof raw !== "object") return;
  const message = raw as Record<string, unknown>;
  if (message.type === "ping") {
    send({ type: "pong" });
    return;
  }
  if (message.type === "run") {
    const runMessage = message as WorkerRunMessage;
    queue = queue
      .then(() => handleRun(runMessage))
      .catch((error) => log("worker run failed:", errorMessage(error)));
  }
});

process.on("disconnect", () => process.exit(0));

send({ type: "ready" });
