/**
 * PHP runtime backend powered by `php-wasm` (PHP 8.4 compiled to WebAssembly).
 *
 * The package's Node entry point (`PhpNode.mjs`) loads its Wasm module from the
 * package directory. One instance is kept per worker; output is collected from
 * the instance's `output` and `error` events because `php.run()` returns only a
 * status code. PHP functions, classes, and globals persist between `run()`
 * calls, so `refresh()` resets the request state after every run (including
 * after fatal errors). Code without a PHP opening tag gets `<?php ` prepended
 * on the first line so plain statements run as PHP without shifting lines.
 */

import path from "node:path";

import { phpEvents } from "../php-output";
import { instrumentPhpSource } from "../php-instrument";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

interface PhpRuntime {
  binary: Promise<unknown>;
  run(code: string): Promise<unknown>;
  refresh(): Promise<unknown>;
  addEventListener(type: string, listener: (event: any) => void): void;
}

let php: PhpRuntime | null = null;
let loading: Promise<PhpRuntime> | null = null;
let output = "";
let stderr = "";

function eventText(event: any): string {
  const detail = event?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((chunk) => String(chunk)).join("");
  return "";
}

/** Add an opening tag when the snippet has none, keeping line numbers intact. */
export function preparePhpSource(code: string): string {
  const source = code.replace(/^\uFEFF/, "");
  if (/<\?(?:php|=)/i.test(source)) return source;
  return `<?php ${source}`;
}

async function loadPhp(ctx: WorkerContext): Promise<PhpRuntime> {
  if (php) return php;
  if (!loading) {
    loading = (async () => {
      const target = await ensureWorkerRuntime("php", ctx);
      const { PhpNode } = await importFromFile(
        path.join(target, "node_modules", "php-wasm", "PhpNode.mjs"),
      );
      if (typeof PhpNode !== "function") {
        throw new Error("the PHP runtime package is missing PhpNode");
      }
      ctx.status("loading", "Initializing PHP runtime…");
      const instance = new PhpNode({ version: "8.4" }) as PhpRuntime;
      instance.addEventListener("output", (event: any) => {
        output += eventText(event);
      });
      instance.addEventListener("error", (event: any) => {
        stderr += eventText(event);
      });
      await instance.binary;
      return instance;
    })().then(
      (loaded) => {
        php = loaded;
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

export async function runPhp(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const instance = await loadPhp(ctx);
  const source = instrumentPhpSource(preparePhpSource(typeof message.code === "string" ? message.code : ""));
  output = "";
  stderr = "";
  let exitCode: number | null = null;
  let runError: string | null = null;

  ctx.status("running");
  try {
    const status = await instance.run(source);
    exitCode = typeof status === "number" && Number.isFinite(status) ? status : 0;
  } catch (caught) {
    runError = caught instanceof Error ? caught.message : String(caught);
  }

  const capturedOutput = output;
  const capturedStderr = stderr;
  output = "";
  stderr = "";
  try {
    // Requests share the instance; reset functions, classes, and globals so
    // each edit behaves like a fresh script.
    await instance.refresh();
  } catch {
    // Replace the instance on the next run if it can no longer be reset.
    php = null;
    loading = null;
  }

  const combinedStderr = [capturedStderr, runError ?? ""]
    .filter((part) => part.trim().length > 0)
    .join("\n");
  const events = phpEvents({
    output: capturedOutput,
    stderr: combinedStderr,
    exitCode,
    source,
  });
  if (events.length > 0) ctx.emit({ type: "events", id: message.id, events });
  ctx.emit({ type: "topLevelSettled", id: message.id });
  ctx.emit({ type: "settled", id: message.id });
}
