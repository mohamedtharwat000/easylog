/**
 * wasmoon fallback for Lua. Each run gets a fresh Lua engine so globals and
 * state never leak between edits; the shared Lua prelude captures output and
 * formats value probes identically to the native runner.
 */

import path from "node:path";

import { LUA_PRELUDE } from "../lua-runner-script";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

let factory: any = null;
let loadingFactory: Promise<any> | null = null;

function emitLine(ctx: WorkerContext, line: unknown): void {
  try {
    const message = JSON.parse(String(line));
    if (message && typeof message === "object" && !Array.isArray(message)) ctx.emit(message);
  } catch {
    // Ignore malformed runner output.
  }
}

async function loadFactory(ctx: WorkerContext): Promise<any> {
  if (factory) return factory;
  if (!loadingFactory) {
    loadingFactory = (async () => {
      const target = await ensureWorkerRuntime("wasmoon", ctx);
      const entry = path.join(target, "node_modules", "wasmoon", "dist", "index.js");
      const module = await importFromFile(entry);
      const LuaFactory = module.LuaFactory ?? module.default?.LuaFactory ?? module.default;
      return new LuaFactory();
    })().then(
      (loaded) => {
        factory = loaded;
        return loaded;
      },
      (error) => {
        loadingFactory = null;
        throw error;
      },
    );
  }
  return loadingFactory;
}

export async function runLua(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const luaFactory = await loadFactory(ctx);
  const engine = await luaFactory.createEngine();
  try {
    engine.global.set("__easylog_emit_raw", (json: string) => emitLine(ctx, json));
    await engine.doString(LUA_PRELUDE);
    engine.global.set("__easylog_id", Number(message.id) || 0);
    engine.global.set("__easylog_filename", String(message.filename || "scratch.lua"));
    engine.global.set("__easylog_code", typeof message.code === "string" ? message.code : "");
    ctx.status("running");
    await engine.doString("__easylog_run(__easylog_id, __easylog_filename, __easylog_code)");
  } finally {
    try {
      engine.global.close();
    } catch {
      // The engine may already be closed after a fatal Lua error.
    }
  }
}
