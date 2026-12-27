/**
 * Bash runtime backend powered by `@everruns/bashkit-wasm` (a sandboxed Bash
 * interpreter compiled to WebAssembly).
 *
 * The package's default loader fetches the `.wasm` over HTTP, so this worker
 * reads the shipped module from the runtime cache and initializes it once,
 * then creates a fresh in-memory `Bash` instance for every run. Scripts see the
 * interpreter's minimal virtual filesystem (`/home/user`) and built-in tools
 * (`grep`, `sed`, `awk`, `jq`, `find`, ...); there is no host filesystem,
 * network, subprocess, or stdin access, and output is console-only.
 * `execute()` reports parser errors by throwing and runtime errors on stderr
 * with `bash: line N:` prefixes.
 */

import fs from "node:fs";
import path from "node:path";

import { bashEvents } from "../bash-output";
import { BASH_PRELUDE_LINES, instrumentBash } from "../bash-instrument";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 60_000;

interface BashRuntime {
  create(options: { timeoutMs: number }): any;
}

let runtime: BashRuntime | null = null;
let loading: Promise<BashRuntime> | null = null;

function runTimeoutMs(message: WorkerRunMessage): number {
  const requested = Number(message.timeoutMs ?? message.asyncTimeoutMs);
  if (!Number.isFinite(requested) || requested <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(200, Math.min(MAX_TIMEOUT_MS, requested));
}

async function loadBash(ctx: WorkerContext): Promise<BashRuntime> {
  if (runtime) return runtime;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("bash", ctx);
      const packageDir = path.join(target, "node_modules", "@everruns", "bashkit-wasm");
      const module = await importFromFile(path.join(packageDir, "index.js"));
      if (typeof module.initBashkit !== "function" || typeof module.Bash !== "function") {
        throw new Error("the Bash runtime package is missing initBashkit/Bash");
      }
      ctx.status("loading", "Initializing Bash runtime…");
      await module.initBashkit(fs.readFileSync(path.join(packageDir, "bashkit_wasm_bg.wasm")));
      const Bash = module.Bash;
      return { create: (options: { timeoutMs: number }) => new Bash(options) };
    })().then(
      (loaded) => {
        runtime = loaded;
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

export async function runBash(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const bashRuntime = await loadBash(ctx);
  const code = typeof message.code === "string" ? message.code : "";
  // bashkit enforces the wall-clock deadline cooperatively, so `sleep` and
  // other yielding commands stop at the run timeout while CPU loops block the
  // event loop and are killed by the parent's sync watchdog.
  const bash = bashRuntime.create({ timeoutMs: runTimeoutMs(message) });
  const script = instrumentBash(code);
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  let error: string | null = null;

  ctx.status("running");
  try {
    const result = await bash.execute(script);
    // The result fields are wasm-bindgen getters and are not enumerable.
    stdout = typeof result?.stdout === "string" ? result.stdout : "";
    stderr = typeof result?.stderr === "string" ? result.stderr : "";
    exitCode = typeof result?.exitCode === "number" ? result.exitCode : 0;
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  const events = bashEvents({
    stdout,
    stderr,
    exitCode,
    error,
    source: code,
    lineOffset: BASH_PRELUDE_LINES,
  });
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
