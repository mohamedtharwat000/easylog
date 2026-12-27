/**
 * Compile-and-run backend shared by the C and C++ package runtimes, powered by
 * `@live-codes/clang-wasm` (Clang compiled to WebAssembly).
 *
 * The low-level toolchain is used instead of `createCompiler().run()` so the
 * compile and execute phases stay separate: compilation runs while the parent
 * answers heartbeats on our behalf (it can block the event loop for seconds),
 * then the status flips to `running` and the program itself is subject to the
 * normal watchdog, because the WASM program executes synchronously.
 */

import path from "node:path";

import { compileErrorEvents, programEvents } from "../c-output";
import type { RunnerEvent } from "../event-limiter";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

const LANGUAGES = {
  c: { compilerLanguage: "C", fileName: "main.c", std: "gnu17" },
  cpp: { compilerLanguage: "CPP", fileName: "main.cpp", std: "gnu++17" },
} as const;

interface ClangTools {
  toolchain: any;
  driverFlags: readonly string[];
  diagnostics: (raw: string) => string[];
}

let tools: ClangTools | null = null;
let loading: Promise<ClangTools> | null = null;

function loadTools(ctx: WorkerContext): Promise<ClangTools> {
  if (tools) return Promise.resolve(tools);
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("clang", ctx);
      const entry = path.join(
        target,
        "node_modules",
        "@live-codes",
        "clang-wasm",
        "src",
        "toolchain.node.js",
      );
      const module = await importFromFile(entry);
      const toolchain = await module.createToolchain();
      return {
        toolchain,
        driverFlags: module.CLANG_DRIVER_DEFAULT_ARGS as string[],
        diagnostics: module.compilerDiagnostics as (raw: string) => string[],
      };
    })().then(
      (loaded) => {
        tools = loaded;
        return loaded;
      },
      (error) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading;
}

export async function runClang(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const language = message.language === "cpp" ? "cpp" : "c";
  const config = LANGUAGES[language];
  const code = typeof message.code === "string" ? message.code : "";
  const { toolchain, driverFlags, diagnostics } = await loadTools(ctx);

  ctx.status("compiling");
  const compiled = await toolchain.lock(() =>
    toolchain.captureCompilerOutput(() =>
      toolchain.runtime.compileArtifact(code, {
        language: config.compilerLanguage,
        fileName: config.fileName,
        compileArgs: [...driverFlags, `-std=${config.std}`],
      }),
    ),
  );

  let events: RunnerEvent[];
  if (compiled.error) {
    const lines: string[] = diagnostics(compiled.raw);
    if (lines.length === 0) {
      lines.push(compiled.error instanceof Error ? compiled.error.message : String(compiled.error));
    }
    events = compileErrorEvents(lines);
  } else {
    ctx.status("running");
    const stdout: string[] = [];
    const stderr: string[] = [];
    const result = await toolchain.execute(compiled.result, {
      args: [],
      stdin: () => null,
      stdout: (chunk: string) => stdout.push(chunk),
      stderr: (chunk: string) => stderr.push(chunk),
    });
    events = programEvents({
      stdout: stdout.join(""),
      stderr: stderr.join(""),
      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
      language,
    });
  }

  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
