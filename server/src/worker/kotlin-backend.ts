/**
 * Kotlin runtime backend powered by `@live-codes/kotlin-wasm` (the K2 compiler
 * compiled to WebAssembly with a WasmGC runtime).
 *
 * The package's Node entry starts its own compiler worker thread and exposes
 * `createCompiler({ fileName })`. `run()` compiles and runs one file in a
 * single call, returns `{ stdout, stderr, errors, exitCode, compileMs, runMs }`,
 * and accepts stdin text as its second argument. One compiler is shared by all
 * runs in this worker, so the first run pays the compiler image warm-up and
 * later runs reuse it. Files must define `fun main()` (compiled as `Main.kt`).
 *
 * Because `run()` compiles and executes in one call, this backend stays in the
 * auto-pong `compiling` phase for the whole call: long compiles are not killed
 * by `syncTimeoutMs`, and runaway programs are stopped by the package's own run
 * timeout taken from the run's `timeoutMs`.
 */

import path from "node:path";

import { kotlinEvents } from "../kotlin-output";
import { instrumentKotlin } from "../kotlin-instrument";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

const FILE_NAME = "Main.kt";
const DEFAULT_TIMEOUT_MS = 5000;

interface KotlinCompiler {
  run(
    code: string,
    input?: string,
    options?: { fileName?: string; timeoutMs?: number },
  ): Promise<any>;
}

let compiler: KotlinCompiler | null = null;
let loading: Promise<KotlinCompiler> | null = null;

async function loadKotlin(ctx: WorkerContext): Promise<KotlinCompiler> {
  if (compiler) return compiler;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("kotlin", ctx);
      const { createCompiler } = await importFromFile(
        path.join(target, "node_modules", "@live-codes", "kotlin-wasm", "src", "index.node.js"),
      );
      if (typeof createCompiler !== "function") {
        throw new Error("the Kotlin runtime package is missing createCompiler");
      }
      ctx.status("loading", "Initializing the Kotlin compiler…");
      return (await createCompiler({ fileName: FILE_NAME })) as KotlinCompiler;
    })().then(
      (created) => {
        compiler = created;
        return created;
      },
      (error) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading;
}

export async function runKotlin(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const kotlin = await loadKotlin(ctx);
  const code = typeof message.code === "string" ? message.code : "";
  const instrumented = instrumentKotlin(code);
  const input = typeof message.input === "string" ? message.input : "";
  const requested = Number(message.timeoutMs ?? message.asyncTimeoutMs);
  const timeoutMs =
    Number.isFinite(requested) && requested > 0
      ? Math.max(200, Math.min(60_000, requested))
      : DEFAULT_TIMEOUT_MS;

  ctx.status("compiling");
  let result: any = null;
  let failure: string | null = null;
  try {
    result = await kotlin.run(instrumented, input, { fileName: FILE_NAME, timeoutMs });
  } catch (caught) {
    failure = caught instanceof Error ? caught.message : String(caught);
  }

  const events = failure
    ? kotlinEvents({ stderr: failure, exitCode: 0, source: code })
    : kotlinEvents({
        stdout: typeof result?.stdout === "string" ? result.stdout : "",
        stderr: typeof result?.stderr === "string" ? result.stderr : "",
        errors: Array.isArray(result?.errors) ? result.errors.map(String) : [],
        exitCode:
          typeof result?.exitCode === "number"
            ? result.exitCode
            : result?.exitCode === null
              ? null
              : 0,
        source: code,
      });
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
