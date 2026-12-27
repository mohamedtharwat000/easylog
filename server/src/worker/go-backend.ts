/**
 * Go runtime backend powered by `@browserrun/go` (the Yaegi Go interpreter
 * compiled to WebAssembly with WASI). The package ships only `yaegi.wasm`, so
 * this worker instantiates it with `@bjorn3/browser_wasi_shim`: compile the
 * module once, then run each edit in a fresh WASI instance with `main.go`
 * preopened read-only under `/w`.
 *
 * Yaegi is an interpreter, not the Go toolchain: no cgo/unsafe, restricted
 * standard library and reflection, and no modules or build tags. Startup of
 * each run is the interpreter compiling the source synchronously, so it is
 * covered by the normal running-phase watchdog.
 */

import fs from "node:fs";
import path from "node:path";

import { goEvents } from "../go-output";
import { instrumentGo } from "../go-instrument";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

interface GoState {
  shim: any;
  module: WebAssembly.Module;
}

let state: GoState | null = null;
let loading: Promise<GoState> | null = null;

async function loadGo(ctx: WorkerContext): Promise<GoState> {
  if (state) return state;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("go", ctx);
      const shim = await importFromFile(
        path.join(target, "node_modules", "@bjorn3", "browser_wasi_shim", "dist", "index.js"),
      );
      const wasm = fs.readFileSync(
        path.join(target, "node_modules", "@browserrun", "go", "yaegi.wasm"),
      );
      const module = await WebAssembly.compile(wasm);
      return { shim, module };
    })().then(
      (loaded) => {
        state = loaded;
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

export async function runGo(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const { shim, module } = await loadGo(ctx);
  const code = typeof message.code === "string" ? message.code : "";
  const input = typeof message.input === "string" ? message.input : "";
  const encoder = new TextEncoder();
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];

  const directory = new Map<string, any>([
    ["main.go", new shim.File(encoder.encode(instrumentGo(code)))],
  ]);
  const fds = [
    new shim.OpenFile(new shim.File(encoder.encode(input))),
    new shim.ConsoleStdout((bytes: Uint8Array) => stdout.push(bytes)),
    new shim.ConsoleStdout((bytes: Uint8Array) => stderr.push(bytes)),
    new shim.PreopenDirectory("/w", directory),
  ];
  const wasi = new shim.WASI(["yaegi", "run", "/w/main.go"], [], fds, { debug: false });

  ctx.status("compiling");
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });

  let exitCode = 0;
  let trap: string | null = null;
  ctx.status("running");
  try {
    exitCode = wasi.start(instance);
  } catch (error) {
    if (shim.WASIProcExit && error instanceof shim.WASIProcExit) {
      exitCode = (error as { code: number }).code;
    } else {
      trap = error instanceof Error ? error.message : String(error);
      exitCode = 1;
    }
  }

  const decoder = new TextDecoder();
  const events = goEvents({
    stdout: decoder.decode(Buffer.concat(stdout)),
    stderr: decoder.decode(Buffer.concat(stderr)),
    exitCode: typeof exitCode === "number" ? exitCode : 0,
    trap,
    source: code,
  });
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
