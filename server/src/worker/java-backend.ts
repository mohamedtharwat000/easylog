/**
 * Java runtime backend powered by `@live-codes/java-wasm` (OpenJDK `javac`
 * plus TeaVM compiled to WebAssembly).
 *
 * The package ships a browser worker script (`dist/worker-java.js`) that
 * expects `self.postMessage`/`self.onmessage` and fetches its TeaVM classlib
 * assets. The worker process evaluates that script with a minimal `self`
 * bridge and a local-file `fetch` shim, then drives its `init`/`run` protocol.
 * Source is always written as `Main.java`, so a `public class` must be named
 * `Main`. The class library is TeaVM's Java 21 subset and output is
 * console-only.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { javaEvents } from "../java-output";
import { instrumentJava } from "../java-instrument";
import type { JavaResult } from "../java-output";
import { ensureWorkerRuntime } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";
import { installLocalFetch } from "./file-fetch";

const RESPONSE_TIMEOUT_MS = 120_000;

interface JavaWorkerBridge {
  send(message: Record<string, unknown>): Promise<any>;
}

let bridge: JavaWorkerBridge | null = null;
let loading: Promise<JavaWorkerBridge> | null = null;

function createBridge(distDir: string): JavaWorkerBridge {
  installLocalFetch();
  const globals = globalThis as unknown as Record<string, any>;
  let pending: ((message: any) => void) | null = null;

  globals.self = globals;
  globals.self.location = { href: pathToFileURL(distDir + path.sep).href };
  globals.self.postMessage = (message: any) => {
    const resolve = pending;
    if (!resolve) return;
    pending = null;
    resolve(message);
  };
  (0, eval)(fs.readFileSync(path.join(distDir, "worker-java.js"), "utf8"));

  return {
    send(message) {
      return new Promise((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const settle = (value: any) => {
          if (timer) clearTimeout(timer);
          resolve(value);
        };
        timer = setTimeout(() => {
          if (pending === settle) pending = null;
          reject(new Error("the Java runtime did not respond in time"));
        }, RESPONSE_TIMEOUT_MS);
        pending = settle;
        try {
          globals.self.onmessage({ data: message });
        } catch (error) {
          if (pending === settle) pending = null;
          if (timer) clearTimeout(timer);
          reject(error);
        }
      });
    },
  };
}

async function loadJava(ctx: WorkerContext): Promise<JavaWorkerBridge> {
  if (bridge) return bridge;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("java", ctx);
      const packageDir = path.join(target, "node_modules", "@live-codes", "java-wasm");
      const distDir = path.join(packageDir, "dist");
      const created = createBridge(distDir);
      ctx.status("loading", "Initializing Java runtime…");
      // The package's Node loader opens compiler.wasm with fs, which expects a
      // plain filesystem path rather than a file:// URL; its fetch calls for
      // the TeaVM classlib binaries are served by the local-file fetch shim.
      const reply = await created.send({
        cmd: "init",
        baseUrl: path.join(distDir, "teavm") + path.sep,
        persistFiles: false,
      });
      if (!reply || reply.type !== "initialized") {
        throw new Error(String(reply?.error ?? "the Java runtime failed to initialize"));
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

export async function runJava(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const runtime = await loadJava(ctx);
  ctx.status("running");
  const reply = await runtime.send({
    cmd: "run",
    source: instrumentJava(typeof message.code === "string" ? message.code : ""),
    input: typeof message.input === "string" ? message.input : "",
    mainClass: "Main",
    platform: process.platform === "win32" ? "windows" : "posix",
  });
  const result: JavaResult =
    reply && reply.type === "result"
      ? reply
      : { ok: false, error: String(reply?.error ?? "the Java runtime returned no result") };

  const events = javaEvents(result);
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
