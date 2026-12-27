/**
 * Bundled runtime worker (`dist/easylog-worker.cjs`) that hosts the pinned
 * package runtimes: Pyodide for Python, wasmoon for Lua, bashkit for Bash,
 * php-wasm for PHP, Clang WASM for C/C++, java-wasm for Java, kotlin-wasm for
 * Kotlin, Yaegi for Go, swift-wasm for Swift, and Miri for Rust.
 *
 * It runs as a forked Node child process speaking IPC messages. The parent
 * (`WorkerTransport`) uses the same JSON messages as the other runners, plus
 * `ping`/`pong` heartbeats and `status` phase updates. Compilation and await
 * points leave the event loop free to answer pings; a blocking WASM call does
 * not, which is how the parent's watchdog detects a stuck program.
 */

import { singleLinePreview } from "./event-limiter";
import { log } from "./logging";
import { runBash } from "./worker/bash-backend";
import { runClang } from "./worker/clang-backend";
import type { WorkerContext, WorkerRunMessage } from "./worker/context";
import { runGo } from "./worker/go-backend";
import { runJava } from "./worker/java-backend";
import { runKotlin } from "./worker/kotlin-backend";
import { runLua } from "./worker/lua-backend";
import { runPhp } from "./worker/php-backend";
import { runPyodide } from "./worker/pyodide-backend";
import { runRust } from "./worker/rust-backend";
import { runSwift } from "./worker/swift-backend";

const RUNTIME_LABELS: Record<string, string> = {
  pyodide: "Pyodide",
  wasmoon: "Lua WASM",
  bash: "Bash WASM",
  php: "PHP WASM",
  clang: "Clang WASM",
  java: "Java WASM",
  kotlin: "Kotlin WASM",
  go: "Go WASM",
  swift: "Swift WASM",
  rust: "Rust Miri",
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
    case "bash":
      await runBash(message, ctx);
      return;
    case "php":
      await runPhp(message, ctx);
      return;
    case "clang":
      await runClang(message, ctx);
      return;
    case "java":
      await runJava(message, ctx);
      return;
    case "kotlin":
      await runKotlin(message, ctx);
      return;
    case "go":
      await runGo(message, ctx);
      return;
    case "swift":
      await runSwift(message, ctx);
      return;
    case "rust":
      await runRust(message, ctx);
      return;
    default:
      throw new Error(`Unknown runtime: ${String(message.runtime)}`);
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
    const label = RUNTIME_LABELS[String(message.runtime)] ?? String(message.runtime ?? "package");
    const preview = singleLinePreview(reason.split("\n")[0] || "package runtime failed");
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
          text: `EasyLog could not run this file with the ${label} runtime.\n\n${reason}`,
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
