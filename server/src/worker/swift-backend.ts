/**
 * Swift runtime backend powered by `@live-codes/swift-wasm` (a Swift 6.3.3
 * compiler and wasm-ld compiled to WebAssembly with a core sysroot).
 *
 * The package ships a browser worker script (`dist/swift-wasm.worker.iife.js`).
 * The worker process evaluates it with a minimal `self` bridge and a local-file
 * `fetch` shim, initializes the toolchain, warms it up during the loading
 * phase, then sends each run. Compile errors come back as structured
 * diagnostics; a runtime trap arrives as a worker `error` message.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { swiftEvents, swiftTrapEvents } from "../swift-output";
import { instrumentSwift } from "../swift-instrument";
import type { SwiftResult } from "../swift-output";
import { ensureWorkerRuntime } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";
import { installLocalFetch } from "./file-fetch";

const RESPONSE_TIMEOUT_MS = 180_000;

interface SwiftWorkerBridge {
  send(message: Record<string, unknown>, match: (reply: any) => boolean): Promise<any>;
}

let bridge: SwiftWorkerBridge | null = null;
let loading: Promise<SwiftWorkerBridge> | null = null;

function createBridge(distDir: string): SwiftWorkerBridge {
  installLocalFetch();
  const globals = globalThis as unknown as Record<string, any>;
  let pending: { match: (reply: any) => boolean; resolve: (reply: any) => void } | null = null;

  globals.self = globals;
  globals.self.postMessage = (message: any) => {
    const current = pending;
    if (!current) return;
    if (!current.match(message)) return;
    pending = null;
    current.resolve(message);
  };
  (0, eval)(fs.readFileSync(path.join(distDir, "swift-wasm.worker.iife.js"), "utf8"));

  return {
    send(message, match) {
      return new Promise((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const settle = (value: any) => {
          if (timer) clearTimeout(timer);
          resolve(value);
        };
        timer = setTimeout(() => {
          if (pending && pending.resolve === settle) pending = null;
          reject(new Error("the Swift runtime did not respond in time"));
        }, RESPONSE_TIMEOUT_MS);
        pending = { match, resolve: settle };
        try {
          globals.self.onmessage({ data: message });
        } catch (error) {
          if (pending && pending.resolve === settle) pending = null;
          if (timer) clearTimeout(timer);
          reject(error);
        }
      });
    },
  };
}

async function loadSwift(ctx: WorkerContext): Promise<SwiftWorkerBridge> {
  if (bridge) return bridge;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("swift", ctx);
      const packageDir = path.join(target, "node_modules", "@live-codes", "swift-wasm");
      const distDir = path.join(packageDir, "dist");
      const created = createBridge(distDir);

      ctx.status("loading", "Initializing the Swift toolchain…");
      const ready = await created.send(
        { type: "init", baseUrl: pathToFileURL(path.join(packageDir, "toolchain") + path.sep).href },
        (reply) => reply?.type === "ready" || reply?.type === "error",
      );
      if (!ready || ready.type !== "ready") {
        throw new Error(String(ready?.message ?? ready?.error ?? "the Swift toolchain failed to initialize"));
      }

      ctx.status("loading", "Warming up the Swift toolchain…");
      const warmed = await created.send(
        { type: "warm" },
        (reply) => reply?.type === "warmed" || reply?.type === "error",
      );
      if (!warmed || warmed.type !== "warmed") {
        throw new Error(String(warmed?.message ?? warmed?.error ?? "the Swift toolchain failed to warm up"));
      }
      return created;
    })().then(
      (created) => {
        bridge = created;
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

export async function runSwift(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const runtime = await loadSwift(ctx);
  const id = Number(message.id) || 0;
  ctx.status("running");
  const reply = await runtime.send(
    {
      type: "run",
      id,
      files: instrumentSwift(typeof message.code === "string" ? message.code : ""),
      input: typeof message.input === "string" ? message.input : "",
    },
    (incoming) =>
      (incoming?.type === "result" || incoming?.type === "error") && Number(incoming?.id) === id,
  );

  const events =
    reply?.type === "error"
      ? swiftTrapEvents(reply.message)
      : swiftEvents((reply?.result ?? {}) as SwiftResult);
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
