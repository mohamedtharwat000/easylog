/**
 * Rust runtime backend powered by `@live-codes/wasm-rustc` (Miri compiled to
 * WebAssembly) and `@bjorn3/browser_wasi_shim`.
 *
 * The package ships the interpreter and 27 gzipped sysroot libraries for
 * `x86_64-unknown-linux-gnu`. This worker decompresses and compiles them once,
 * then runs each edit in a fresh WASI instance with `main.rs` in `/` and the
 * sysroot preopened at `/sysroot`. Miri checks and interprets pure Rust plus
 * `std`; there is no Cargo, dependency resolution, build scripts, proc macros,
 * or FFI. Snippets without `fn main` are wrapped in one and line numbers are
 * shifted back. Output is console-only.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { rustEvents } from "../rust-output";
import { instrumentRust } from "../rust-instrument";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

const MIRI_ARGS = [
  "miri",
  "--sysroot",
  "/sysroot",
  "main.rs",
  "--target",
  "x86_64-unknown-linux-gnu",
  "--edition",
  "2021",
  "-Zmir-opt-level=3",
  "-Zmiri-ignore-leaks",
  "-Zmiri-permissive-provenance",
  "-Zmiri-preemption-rate=0",
  "-Zmiri-disable-alignment-check",
  "-Zmiri-disable-data-race-detector",
  "-Zmiri-disable-stacked-borrows",
  "-Zmiri-disable-validation",
  "-Zmir-emit-retag=false",
  "-Zmiri-disable-isolation",
  "-Zmiri-panic-on-unsupported",
  "--color=never",
];

const SYSROOT_TARGET = "x86_64-unknown-linux-gnu";
const HAS_MAIN = /\bfn\s+main\s*\(/;

interface RustState {
  shim: any;
  module: WebAssembly.Module;
  sysroot: Map<string, Uint8Array>;
}

let state: RustState | null = null;
let loading: Promise<RustState> | null = null;

async function loadRust(ctx: WorkerContext): Promise<RustState> {
  if (state) return state;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("rust", ctx);
      const shim = await importFromFile(
        path.join(target, "node_modules", "@bjorn3", "browser_wasi_shim", "dist", "index.js"),
      );
      const toolchain = path.join(target, "node_modules", "@live-codes", "wasm-rustc");
      const binDir = path.join(toolchain, "bin");
      const wasmName = fs
        .readdirSync(binDir)
        .find((name) => name.endsWith(".wasm.gz"));
      if (!wasmName) throw new Error("the Rust toolchain WebAssembly module is missing");
      const module = await WebAssembly.compile(
        zlib.gunzipSync(fs.readFileSync(path.join(binDir, wasmName))),
      );

      const libDir = path.join(toolchain, "lib", "rustlib", SYSROOT_TARGET, "lib");
      const sysroot = new Map<string, Uint8Array>();
      for (const name of fs.readdirSync(libDir)) {
        if (!name.endsWith(".gz")) continue;
        sysroot.set(name.slice(0, -3), zlib.gunzipSync(fs.readFileSync(path.join(libDir, name))));
      }
      if (sysroot.size === 0) throw new Error("the Rust sysroot libraries are missing");
      return { shim, module, sysroot };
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

function sysrootTree(shim: any, sysroot: Map<string, Uint8Array>): Map<string, any> {
  const lib = new Map<string, any>();
  for (const [name, bytes] of sysroot) lib.set(name, new shim.File(bytes));
  const targetLib = new shim.Directory(new Map([["lib", new shim.Directory(lib)]]));
  const wasiLib = new shim.Directory(new Map([["lib", new shim.Directory(new Map())]]));
  const rustlib = new shim.Directory(
    new Map<string, any>([
      [SYSROOT_TARGET, targetLib],
      ["wasm32-wasi", wasiLib],
    ]),
  );
  return new Map<string, any>([["lib", new shim.Directory(new Map([["rustlib", rustlib]]))]]);
}

export async function runRust(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const { shim, module, sysroot } = await loadRust(ctx);
  const source = typeof message.code === "string" ? message.code : "";
  const wrapped = !HAS_MAIN.test(source);
  const instrumented = instrumentRust(source);
  const body = wrapped ? `fn main() {\n${instrumented}\n}\n` : instrumented;
  const input = typeof message.input === "string" ? message.input : "";
  const encoder = new TextEncoder();
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];

  const fds = [
    new shim.OpenFile(new shim.File(encoder.encode(input))),
    new shim.ConsoleStdout((bytes: Uint8Array) => stdout.push(bytes)),
    new shim.ConsoleStdout((bytes: Uint8Array) => stderr.push(bytes)),
    new shim.PreopenDirectory("/tmp", new Map()),
    new shim.PreopenDirectory("/sysroot", sysrootTree(shim, sysroot)),
    new shim.PreopenDirectory("/", new Map([["main.rs", new shim.File(encoder.encode(body))]])),
  ];
  const wasi = new shim.WASI(MIRI_ARGS, [], fds, { debug: false });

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
      exitCode = 101;
    }
  }

  const decoder = new TextDecoder();
  const events = rustEvents({
    stdout: decoder.decode(Buffer.concat(stdout)),
    stderr: decoder.decode(Buffer.concat(stderr)),
    exitCode: typeof exitCode === "number" ? exitCode : 0,
    trap,
    wrapped,
  });
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
