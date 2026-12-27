/**
 * Contract between the worker entry point and the language backends it hosts.
 * The worker keeps a tiny JSON protocol: it answers `ping` immediately and
 * runs one job at a time, reporting phase changes so the parent can tell
 * runtime loading apart from user code.
 */

import { pathToFileURL } from "node:url";

import { ensureRuntimeById } from "../runtimes/cache";
import type { RuntimeId } from "../runtimes/catalog";

export type WorkerPhase = "loading" | "compiling" | "running" | "idle";

export interface WorkerRunMessage {
  type: "run";
  id?: number;
  runtime?: string;
  language?: string;
  code?: unknown;
  filename?: unknown;
  showValues?: unknown;
  timeoutMs?: unknown;
  asyncTimeoutMs?: unknown;
  [key: string]: unknown;
}

export interface WorkerContext {
  emit(message: Record<string, unknown>): void;
  status(phase: WorkerPhase, message?: string): void;
}

const dynamicImport = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<any>;

/** Import an ES module by file URL without the bundler rewriting the call. */
export function importFromFile(filePath: string): Promise<any> {
  return dynamicImport(pathToFileURL(filePath).href);
}

/** Ensure a fallback runtime is unpacked and return its cache directory. */
export function ensureWorkerRuntime(id: RuntimeId, ctx: WorkerContext): Promise<string> {
  return ensureRuntimeById(id, {
    log: (message) => ctx.status("loading", message),
  });
}
