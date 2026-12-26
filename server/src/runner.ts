import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import util from "node:util";
import Module from "node:module";
import { pathToFileURL } from "node:url";

import type { DialogLanguage } from "../../shared/dialog";
import { mergeDataTypes } from "../../shared/dialog";
import { EasyLogSyntaxError, transformMain, transformModule } from "./instrument";
import {
  capText,
  formatConsoleArgs,
  formatConsoleArgsExpanded,
  formatDuration,
  formatValue,
  formatValueExpanded,
  logPrefix,
  singleLine,
} from "./format";
import type { FormattedValue } from "./format";

const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const nativeSetInterval = globalThis.setInterval;
const nativeClearInterval = globalThis.clearInterval;
const nativeSetImmediate = globalThis.setImmediate;
const nativeClearImmediate = globalThis.clearImmediate;
const nativeQueueMicrotask = globalThis.queueMicrotask;
const nativeFetch: typeof fetch | null =
  typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
// Keep a real host dynamic import available for builtins and npm ESM packages.
const nativeDynamicImport = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<any>;

// ---------------------------------------------------------------------------
// ESM resolution compatibility for installed packages
// ---------------------------------------------------------------------------
//
// Native ESM resolution requires explicit file extensions inside package
// subpaths, unlike CommonJS. Real-world packages still `import "pkg/sub"` where
// `pkg` has no `exports` map (Next.js, for example), so Node's ESM loader
// throws ERR_MODULE_NOT_FOUND even though `require("pkg/sub")` works. The
// loader hook below falls back to CommonJS-style resolution when ESM resolution
// fails, and exposes a virtual specifier used to resolve bare imports relative
// to the user's file instead of the runner bundle.

const ESM_RESOLVE_PREFIX = "easylog-resolve:";

interface SyncModuleResolveContext {
  parentURL?: string;
  conditions?: string[];
}

interface SyncModuleResolveResult {
  url: string;
  shortCircuit?: boolean;
}

type SyncNextResolve = (
  specifier: string,
  context?: SyncModuleResolveContext,
) => SyncModuleResolveResult;

interface ModuleResolveHooksApi {
  registerHooks?: (hooks: {
    resolve?: (
      specifier: string,
      context: SyncModuleResolveContext,
      nextResolve: SyncNextResolve,
    ) => SyncModuleResolveResult;
  }) => void;
  register?: (specifier: string, parentURL?: string) => void;
}

const ESM_LOADER_SOURCE = String.raw`
import Module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PREFIX = "easylog-resolve:";

function fallbackResolve(specifier, parentURL) {
  if (!specifier) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier) && !/^[A-Za-z]:[\\/]/.test(specifier)) return null;
  try {
    const base =
      parentURL && parentURL.startsWith("file:")
        ? parentURL
        : pathToFileURL(path.join(process.cwd(), "__easylog_entry__.js")).href;
    const resolved = Module.createRequire(base).resolve(specifier);
    if (Module.isBuiltin(resolved)) return null;
    return pathToFileURL(resolved).href;
  } catch {
    return null;
  }
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(PREFIX)) {
    try {
      const decoded = JSON.parse(
        Buffer.from(specifier.slice(PREFIX.length), "base64url").toString("utf8"),
      );
      if (decoded && typeof decoded.request === "string" && typeof decoded.parent === "string") {
        return await nextResolve(decoded.request, { ...context, parentURL: decoded.parent });
      }
    } catch {
      // Fall through to default resolution.
    }
    return nextResolve(specifier, context);
  }
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const fallback = fallbackResolve(specifier, context && context.parentURL);
    if (fallback) return { url: fallback, shortCircuit: true };
    throw error;
  }
}
`;

function esmResolutionFallback(specifier: string, parentURL?: string): string | null {
  if (!specifier) return null;
  if (
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier) &&
    !/^[A-Za-z]:[\\/]/.test(specifier)
  ) {
    return null;
  }
  try {
    const base =
      parentURL && parentURL.startsWith("file:")
        ? parentURL
        : pathToFileURL(path.join(process.cwd(), "__easylog_entry__.js")).href;
    const resolved = Module.createRequire(base).resolve(specifier);
    if (Module.isBuiltin(resolved)) return null;
    return pathToFileURL(resolved).href;
  } catch {
    return null;
  }
}

function decodeEsmResolveRequest(specifier: string): { request: string; parent: string } | null {
  try {
    const decoded = JSON.parse(
      Buffer.from(specifier.slice(ESM_RESOLVE_PREFIX.length), "base64url").toString("utf8"),
    );
    if (
      decoded &&
      typeof decoded.request === "string" &&
      typeof decoded.parent === "string"
    ) {
      return decoded as { request: string; parent: string };
    }
  } catch {
    // Ignore malformed virtual specifiers.
  }
  return null;
}

let esmResolutionHooksInstalled = false;

function installEsmResolutionHooks(): boolean {
  if (esmResolutionHooksInstalled) return true;
  const api = Module as unknown as ModuleResolveHooksApi;
  if (typeof api.registerHooks === "function") {
    api.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.startsWith(ESM_RESOLVE_PREFIX)) {
          const decoded = decodeEsmResolveRequest(specifier);
          if (decoded) return nextResolve(decoded.request, { ...context, parentURL: decoded.parent });
          return nextResolve(specifier, context);
        }
        try {
          return nextResolve(specifier, context);
        } catch (error) {
          const fallback = esmResolutionFallback(specifier, context && context.parentURL);
          if (fallback) return { url: fallback, shortCircuit: true };
          throw error;
        }
      },
    });
    esmResolutionHooksInstalled = true;
    return true;
  }
  if (typeof api.register === "function") {
    const encoded = Buffer.from(ESM_LOADER_SOURCE, "utf8").toString("base64");
    api.register(`data:text/javascript;base64,${encoded}`);
    esmResolutionHooksInstalled = true;
    return true;
  }
  return false;
}

/** Import a bare package specifier as if it were imported from `fromFile`. */
function importBareFromProject(request: string, fromFile: string): Promise<unknown> {
  if (installEsmResolutionHooks()) {
    const payload = Buffer.from(
      JSON.stringify({ request, parent: pathToFileURL(fromFile).href }),
      "utf8",
    ).toString("base64url");
    return nativeDynamicImport(`${ESM_RESOLVE_PREFIX}${payload}`);
  }
  return nativeDynamicImport(request);
}

installEsmResolutionHooks();

const DEFAULT_ASYNC_TIMEOUT_MS = 5000;
const SETTLE_QUIET_MS = 40;
const FLUSH_INTERVAL_MS = 25;
const MAX_EVENTS_PER_LINE = 40;
const MAX_EVENTS_PER_RUN = 5000;
const MAX_PREVIEW_LENGTH = 240;
const MAX_EVENT_TEXT_LENGTH = 50000;
const TRUNCATED_TEXT_SUFFIX = "\n… output truncated";

type TimerKind = "timeout" | "interval" | "immediate";

interface TimerEntry {
  kind: TimerKind;
  interval: number | undefined;
}

interface FetchEntry {
  controller: AbortController;
  cleanup: (() => void) | null;
}

interface ModuleObject {
  id: string;
  filename: string;
  exports: any;
  loaded: boolean;
  paths?: string[];
}

interface RunEvent {
  kind: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  preview: string;
  text: string;
  method?: string;
  name?: string;
  textLanguage?: DialogLanguage;
  dataType?: string;
}

interface QueueEventInput {
  kind: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  preview?: string;
  text?: string;
  method?: string;
  name?: string;
  textLanguage?: DialogLanguage;
  dataType?: string;
}

interface Run {
  id: number;
  filename: string;
  showValues: boolean;
  asyncTimeoutMs: number;
  cancelled: boolean;
  finished: boolean;
  topLevelDone: boolean;
  pendingEvents: RunEvent[];
  timers: Map<unknown, TimerEntry>;
  fetches: Set<FetchEntry>;
  pending: number;
  lineCounts: Map<number, number>;
  lineOverflow: Set<number>;
  totalEvents: number;
  totalOverflowNotice: boolean;
  moduleCache: Map<string, ModuleObject>;
  localFiles: Set<string>;
  moduleDepth: number;
  settleTimer: NodeJS.Timeout | null;
  asyncDeadline: NodeJS.Timeout | null;
  topLevelDeadline: NodeJS.Timeout | null;
  flushTimer: NodeJS.Timeout | null;
  context: vm.Context | null;
  mainModule: ModuleObject | null;
}

interface RunMessage {
  type?: string;
  id?: number;
  filename?: unknown;
  code?: unknown;
  showValues?: unknown;
  asyncTimeoutMs?: unknown;
}

interface TransformCacheEntry {
  mtimeMs: number;
  size: number;
  code: string;
}

let activeRun: Run | null = null;
const moduleTransformCache = new Map<string, TransformCacheEntry>();

function send(message: Record<string, unknown>): void {
  if (typeof process.send !== "function" || !process.connected) return;
  try {
    (process.send as (message: unknown) => boolean)(message);
  } catch {
    // The parent may have gone away while this process was finishing a run.
  }
}

function isSamePath(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a === b) return true;
  try {
    return path.resolve(a) === path.resolve(b);
  } catch {
    return false;
  }
}

function parseStackLocation(line: unknown): { file: string; line: number; column: number } | null {
  if (typeof line !== "string") return null;
  const match = /:(\d+):(\d+)\)?\s*$/.exec(line);
  if (!match) return null;
  const prefix = line.slice(0, match.index);
  let file: string;
  const openParen = prefix.lastIndexOf("(");
  if (openParen !== -1) {
    file = prefix.slice(openParen + 1);
  } else {
    file = prefix.replace(/^\s*at\s+(?:async\s+)?/, "");
  }
  file = file.trim();
  if (!file) return null;
  return { file, line: Number(match[1]), column: Number(match[2]) };
}

function callsiteLocation(run: Run): { line: number; column: number } {
  const stack = new Error().stack;
  if (!stack) return { line: 0, column: 0 };
  for (const line of stack.split("\n").slice(1)) {
    const location = parseStackLocation(line);
    if (location && isSamePath(location.file, run.filename)) {
      return {
        line: Math.max(0, location.line - 1),
        column: Math.max(0, location.column - 1),
      };
    }
  }
  return { line: 0, column: 0 };
}

function locateError(run: Run, stack: string | null | undefined): { line: number; column: number } | null {
  if (!stack) return null;
  const lines = String(stack).split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const location = parseStackLocation(lines[index]);
    if (location && isSamePath(location.file, run.filename)) {
      let column = Math.max(0, location.column - 1);
      // The wrapper prefix only affects the first line.
      if (location.line === 1) {
        column = Math.max(0, column - "(async()=>{".length);
      }
      return {
        line: Math.max(0, location.line - 1),
        column,
      };
    }
  }
  return null;
}

function cleanStack(run: Run, stack: unknown): string {
  const lines = String(stack || "").split("\n");
  const messageLines: string[] = [lines[0] || "Error"];
  const frames: string[] = [];
  let sawFrame = false;
  for (let index = 1; index < lines.length; index += 1) {
    const raw = lines[index];
    const location = parseStackLocation(raw);
    if (!location) {
      // Preserve multi-line messages (e.g. Prisma errors) before the frames.
      if (!sawFrame) messageLines.push(raw);
      continue;
    }
    sawFrame = true;
    if (isSamePath(location.file, run.filename) || run.localFiles.has(location.file)) {
      frames.push(raw.trim());
    }
  }
  while (messageLines.length > 1 && messageLines[messageLines.length - 1].trim() === "") {
    messageLines.pop();
  }
  return [...messageLines, ...frames].join("\n");
}

function normalizeError(error: unknown): { title: string; stack: string } {
  // Errors thrown inside the VM come from another realm, so `instanceof Error`
  // is not reliable here. Duck-type instead.
  const isErrorLike =
    error !== null &&
    typeof error === "object" &&
    typeof (error as { message?: unknown }).message === "string" &&
    typeof (error as { name?: unknown }).name === "string";
  if (isErrorLike) {
    const errorObject = error as { name: string; message: string; stack?: unknown };
    const name = errorObject.name || "Error";
    const message = errorObject.message || "";
    const title = message ? `${name}: ${message}` : name;
    const stack = typeof errorObject.stack === "string" && errorObject.stack ? errorObject.stack : title;
    return { title, stack };
  }
  let inspected: string;
  try {
    inspected = typeof error === "string" ? JSON.stringify(error) : util.inspect(error, { depth: 3 });
  } catch {
    inspected = String(error);
  }
  return { title: `Uncaught ${inspected}`, stack: `Uncaught ${inspected}` };
}

function capPreview(text: unknown): string {
  const oneLine = singleLine(text, MAX_PREVIEW_LENGTH);
  return oneLine.length > 0 ? oneLine : "(empty)";
}

function queueEvent(run: Run | null | undefined, event: QueueEventInput): void {
  if (!run || run.cancelled || run.finished) return;

  const rawLine = Number(event.line);
  const rawColumn = Number(event.column);
  const line = Number.isFinite(rawLine) ? Math.max(0, Math.trunc(rawLine)) : 0;
  const column = Number.isFinite(rawColumn) ? Math.max(0, Math.trunc(rawColumn)) : 0;

  if (event.kind !== "info") {
    if (run.totalEvents >= MAX_EVENTS_PER_RUN) {
      if (!run.totalOverflowNotice) {
        run.totalOverflowNotice = true;
        queueEvent(run, {
          kind: "info",
          line: 0,
          column: 0,
          preview: "EasyLog: too much output — remaining output was suppressed",
          text: `EasyLog stopped recording output after ${MAX_EVENTS_PER_RUN} entries to keep the editor responsive. Remaining output was suppressed.`,
        });
      }
      return;
    }

    const lineCount = run.lineCounts.get(line) || 0;
    if (lineCount >= MAX_EVENTS_PER_LINE) {
      if (!run.lineOverflow.has(line)) {
        run.lineOverflow.add(line);
        run.totalEvents += 1;
        run.pendingEvents.push({
          kind: "info",
          line,
          column,
          preview: "… more output on this line was suppressed",
          text: `Only the first ${MAX_EVENTS_PER_LINE} outputs on a line are shown. Remaining output on this line was suppressed.`,
        });
        scheduleFlush(run);
      }
      return;
    }
    run.lineCounts.set(line, lineCount + 1);
    run.totalEvents += 1;
  }

  const normalized: RunEvent = {
    ...event,
    kind: event.kind,
    line,
    column,
    preview: capPreview(event.preview || ""),
    text: capText(event.text || "", MAX_EVENT_TEXT_LENGTH, TRUNCATED_TEXT_SUFFIX),
  };
  run.pendingEvents.push(normalized);
  scheduleFlush(run);
}

function scheduleFlush(run: Run): void {
  if (run.flushTimer || run.cancelled || run.finished) return;
  run.flushTimer = nativeSetTimeout(() => {
    run.flushTimer = null;
    flushEvents(run);
  }, FLUSH_INTERVAL_MS);
}

function flushEvents(run: Run): void {
  if (run.flushTimer) {
    nativeClearTimeout(run.flushTimer);
    run.flushTimer = null;
  }
  if (run.pendingEvents.length === 0) return;
  const events = run.pendingEvents;
  run.pendingEvents = [];
  send({ type: "events", id: run.id, events });
}

function reportSyntaxError(run: Run, error: EasyLogSyntaxError): void {
  const title = `SyntaxError: ${error.message}`;
  const text = error.codeFrame ? `${title}\n\n${error.codeFrame}` : title;
  queueEvent(run, {
    kind: "error",
    line: error.line,
    column: error.column,
    endLine: error.line,
    endColumn: error.column + 1,
    preview: title,
    text,
  });
}

function reportError(run: Run, error: unknown): void {
  if (!run || run.cancelled || run.finished) return;
  const normalized = normalizeError(error);
  const location = locateError(run, normalized.stack);
  const line = location ? location.line : 0;
  const column = location ? location.column : 0;
  queueEvent(run, {
    kind: "error",
    line,
    column,
    endLine: line,
    endColumn: column + 1,
    preview: normalized.title,
    text: cleanStack(run, normalized.stack),
  });
}

/**
 * Value type for dialog headers, e.g. `Number`, `Array`, `Map`, or a custom
 * `Symbol.toStringTag` like `Custom`. Uses `Object.prototype.toString` so
 * every JavaScript value (primitives, null/undefined, built-ins, and tagged
 * objects) is classified without relying on `typeof` or constructor quirks.
 */
function valueTypeOf(value: unknown): string {
  try {
    const tag = Object.prototype.toString.call(value);
    if (tag.startsWith("[object ") && tag.endsWith("]")) return tag.slice(8, -1);
    return tag;
  } catch {
    return "Unknown";
  }
}

function describeValueTypes(values: unknown[]): string | undefined {
  return mergeDataTypes(...values.map(valueTypeOf));
}

function emitLog(
  run: Run,
  method: string,
  line: number,
  column: number,
  args: unknown[],
  options: { formattedText?: string } = {},
): void {
  if (!run || run.cancelled || run.finished) return;
  // Output emitted while evaluating an imported module (e.g. its top-level
  // console.log calls) is not attributed to lines in the active document.
  if (run.moduleDepth > 0) return;

  const dataType = describeValueTypes(args);
  let raw: string;
  let expanded: FormattedValue;
  try {
    if (options.formattedText !== undefined) {
      raw = options.formattedText;
      expanded = { text: raw, language: "text" };
    } else if (method === "dir") {
      raw = args.length > 0 ? formatValue(args[0]) : "undefined";
      expanded = args.length > 0 ? formatValueExpanded(args[0]) : { text: "undefined", language: "text" };
    } else {
      raw = formatConsoleArgs(args);
      expanded = formatConsoleArgsExpanded(args);
    }
  } catch (error) {
    const message =
      error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message)
        : String(error);
    raw = `[Could not format output: ${message}]`;
    expanded = { text: raw, language: "text" };
  }

  let display = raw === "" ? "(empty log)" : raw;
  let detail = expanded.text === "" ? display : expanded.text;
  let detailLanguage: DialogLanguage = expanded.language;
  if (method === "trace") {
    const stack = cleanStack(run, new Error().stack || `Trace: ${display}`);
    const header = stack.split("\n")[0];
    display = raw ? `${raw}\n${stack.slice(header.length).trimStart()}` : stack;
    detail = display;
    detailLanguage = "text";
  }

  const prefix = logPrefix(method);
  queueEvent(run, {
    kind: "log",
    line,
    column,
    method,
    preview: prefix + display,
    text: detail,
    textLanguage: detailLanguage,
    dataType,
  });
}

function emitValue(run: Run, line: number, column: number, name: string, value: unknown): void {
  if (!run || run.cancelled || run.finished) return;
  if (run.moduleDepth > 0) return;
  if (!name && value === undefined) return;

  const formatted = formatValue(value);
  const expanded = formatValueExpanded(value);
  const preview = name ? `${name} = ${formatted}` : formatted;
  queueEvent(run, {
    kind: "value",
    line,
    column,
    name,
    preview,
    text: expanded.text,
    textLanguage: expanded.language,
    dataType: valueTypeOf(value),
  });
}

function createConsole(run: Run): Record<string, any> {
  const consoleObject: Record<string, any> = {};
  const timeLabels = new Map<string, bigint>();
  const counts = new Map<string, number>();

  for (const method of ["log", "info", "warn", "error", "debug", "dir", "table", "trace"]) {
    consoleObject[method] = (...args: unknown[]) => {
      const location = callsiteLocation(run);
      emitLog(run, method, location.line, location.column, args);
    };
  }

  consoleObject.assert = (condition: unknown, ...args: unknown[]) => {
    if (condition) return;
    const location = callsiteLocation(run);
    const message = args.length > 0 ? formatConsoleArgs(args) : "Assertion failed";
    emitLog(run, "assert", location.line, location.column, args, {
      formattedText: args.length > 0 ? message : "Assertion failed",
    });
  };

  consoleObject.time = (label: unknown = "default") => {
    timeLabels.set(String(label), process.hrtime.bigint());
  };

  consoleObject.timeLog = (label: unknown = "default", ...args: unknown[]) => {
    const key = String(label);
    const start = timeLabels.get(key);
    const location = callsiteLocation(run);
    if (start === undefined) {
      emitLog(run, "timeLog", location.line, location.column, [], {
        formattedText: `Timer '${key}' does not exist`,
      });
      return;
    }
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    const suffix = args.length > 0 ? ` ${formatConsoleArgs(args)}` : "";
    emitLog(run, "timeLog", location.line, location.column, [], {
      formattedText: `${key}: ${elapsed.toFixed(3)}ms${suffix}`,
    });
  };

  consoleObject.timeEnd = (label: unknown = "default") => {
    const key = String(label);
    const start = timeLabels.get(key);
    const location = callsiteLocation(run);
    if (start === undefined) {
      emitLog(run, "timeEnd", location.line, location.column, [], {
        formattedText: `Timer '${key}' does not exist`,
      });
      return;
    }
    timeLabels.delete(key);
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    emitLog(run, "timeEnd", location.line, location.column, [], {
      formattedText: `${key}: ${elapsed.toFixed(3)}ms`,
    });
  };

  consoleObject.count = (label: unknown = "default") => {
    const key = String(label);
    const next = (counts.get(key) || 0) + 1;
    counts.set(key, next);
    const location = callsiteLocation(run);
    emitLog(run, "count", location.line, location.column, [], {
      formattedText: `${key}: ${next}`,
    });
  };

  consoleObject.countReset = (label: unknown = "default") => {
    counts.delete(String(label));
  };

  // Less common console methods are no-ops so scratchpads that reference
  // them do not crash.
  for (const method of [
    "group",
    "groupCollapsed",
    "groupEnd",
    "clear",
    "profile",
    "profileEnd",
    "timeStamp",
  ]) {
    consoleObject[method] = () => {};
  }

  return consoleObject;
}

function createProcessProxy(run: Run): typeof process {
  const makeStream = (streamName: "stdout" | "stderr"): NodeJS.WriteStream =>
    new Proxy(process[streamName], {
      get(target, property) {
        if (property === "write") {
          return (chunk: unknown, encoding?: unknown, callback?: unknown) => {
            let actualEncoding: BufferEncoding | undefined;
            let actualCallback: (() => void) | undefined;
            if (typeof encoding === "function") {
              actualCallback = encoding as () => void;
            } else {
              if (typeof encoding === "string") actualEncoding = encoding as BufferEncoding;
              if (typeof callback === "function") actualCallback = callback as () => void;
            }
            const text = Buffer.isBuffer(chunk)
              ? chunk.toString(actualEncoding || "utf8")
              : String(chunk);
            const location = callsiteLocation(run);
            emitLog(run, streamName, location.line, location.column, [], {
              formattedText: text,
            });
            if (typeof actualCallback === "function") {
              nativeQueueMicrotask(() => actualCallback?.());
            }
            return true;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as NodeJS.WriteStream;

  const stdout = makeStream("stdout");
  const stderr = makeStream("stderr");

  return new Proxy(process, {
    get(target, property) {
      if (property === "cwd") return () => process.cwd();
      if (property === "argv") return [process.execPath, run.filename];
      if (property === "stdout") return stdout;
      if (property === "stderr") return stderr;
      if (property === "exit" || property === "reallyExit" || property === "abort") {
        return () => {
          throw new Error(`process.${String(property)}() is disabled in EasyLog.`);
        };
      }
      if (property === "chdir") {
        return () => {
          throw new Error("process.chdir() is disabled in EasyLog.");
        };
      }
      if (property === "mainModule") return run.mainModule;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
}

function removeTimer(run: Run, handle: unknown, clearNative = true): boolean {
  const entry = run.timers.get(handle);
  if (!entry) return false;
  run.timers.delete(handle);
  if (clearNative) {
    if (entry.kind === "interval") nativeClearInterval(handle as NodeJS.Timeout);
    else if (entry.kind === "immediate") nativeClearImmediate(handle as NodeJS.Immediate);
    else nativeClearTimeout(handle as NodeJS.Timeout);
  }
  run.pending = Math.max(0, run.pending - 1);
  return true;
}

function timerDelay(delay: unknown): number {
  const ms = Math.trunc(Number(delay));
  return Number.isFinite(ms) ? Math.min(2147483647, Math.max(0, ms)) : 0;
}

function makeTimer(run: Run, kind: TimerKind): (callback: unknown, delay?: unknown, ...args: unknown[]) => unknown {
  return function easylogTimer(callback: unknown, delay?: unknown, ...args: unknown[]) {
    if (typeof callback !== "function") {
      throw new TypeError(`The "callback" argument must be of type function. Received ${typeof callback}`);
    }
    if (run.cancelled || run.finished) {
      // Return an inert handle shaped like a Node timer.
      return kind === "immediate" ? nativeSetImmediate(() => {}) : nativeSetTimeout(() => {}, 0);
    }

    const wait = kind === "immediate" ? undefined : timerDelay(delay);

    const entry: TimerEntry = { kind, interval: kind === "interval" ? wait : undefined };
    let handle: NodeJS.Timeout | NodeJS.Immediate;
    const invoke = () => {
      if (run.cancelled || run.finished) return;

      if (kind !== "interval" && run.timers.get(handle) === entry) {
        run.timers.delete(handle);
        run.pending = Math.max(0, run.pending - 1);
      }

      try {
        const result = (callback as (...callbackArgs: unknown[]) => unknown)(...args);
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          Promise.resolve(result).catch((error) => reportError(run, error));
        }
      } catch (error) {
        reportError(run, error);
      }

      if (kind !== "interval") maybeSettle(run);
    };

    if (kind === "interval") {
      handle = nativeSetInterval(invoke, wait ?? 0);
    } else if (kind === "immediate") {
      handle = nativeSetImmediate(invoke);
    } else {
      handle = nativeSetTimeout(invoke, wait ?? 0);
    }

    if (run.cancelled || run.finished) {
      if (kind === "interval") nativeClearInterval(handle as NodeJS.Timeout);
      else if (kind === "immediate") nativeClearImmediate(handle as NodeJS.Immediate);
      else nativeClearTimeout(handle as NodeJS.Timeout);
      return handle;
    }

    run.timers.set(handle, entry);
    run.pending += 1;
    return handle;
  };
}

function clearTimer(run: Run, handle: unknown, kind: TimerKind): void {
  if (handle === undefined || handle === null) return;
  const entry = run.timers.get(handle);
  if (entry) {
    removeTimer(run, handle, true);
    maybeSettle(run);
    return;
  }
  if (kind === "immediate") nativeClearImmediate(handle as NodeJS.Immediate);
  else nativeClearTimeout(handle as NodeJS.Timeout);
}

function makeFetch(run: Run): (input: any, init?: any) => Promise<any> {
  return function easylogFetch(input: any, init?: any): Promise<any> {
    if (!nativeFetch) {
      return Promise.reject(new Error("fetch() is not available in this Node runtime"));
    }
    if (run.cancelled || run.finished) {
      return Promise.reject(new Error("EasyLog run is no longer active"));
    }

    const controller = new AbortController();
    const item: FetchEntry = { controller, cleanup: null };
    run.fetches.add(item);
    run.pending += 1;

    const finalInit: any = { ...(init || {}), signal: controller.signal };
    const userSignal: any = init && init.signal;
    if (userSignal) {
      if (userSignal.aborted) {
        controller.abort(userSignal.reason);
      } else {
        const onAbort = () => controller.abort(userSignal.reason);
        userSignal.addEventListener("abort", onAbort, { once: true });
        item.cleanup = () => userSignal.removeEventListener("abort", onAbort);
      }
    }

    const finish = () => {
      if (!run.fetches.delete(item)) return;
      if (item.cleanup) item.cleanup();
      run.pending = Math.max(0, run.pending - 1);
      maybeSettle(run);
    };

    let promise: Promise<any>;
    try {
      promise = nativeFetch(input, finalInit);
    } catch (error) {
      finish();
      return Promise.reject(error);
    }
    promise.then(finish, finish);
    return promise;
  };
}

function executeLocalModule(run: Run, resolvedPath: string): any {
  const extension = path.extname(resolvedPath).toLowerCase();
  if (extension === ".json") {
    const raw = fs.readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  }
  if (extension === ".node") {
    return createRequireFor(resolvedPath)(resolvedPath);
  }

  const source = fs.readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
  const stats = fs.statSync(resolvedPath);
  const cached = moduleTransformCache.get(resolvedPath);
  let transformed: string;
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    transformed = cached.code;
  } else {
    transformed = transformModule(source, resolvedPath).code;
    moduleTransformCache.set(resolvedPath, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      code: transformed,
    });
  }

  const moduleObject: ModuleObject = {
    id: resolvedPath,
    filename: resolvedPath,
    exports: {},
    loaded: false,
    paths: nodeModulePaths(path.dirname(resolvedPath)),
  };
  run.moduleCache.set(resolvedPath, moduleObject);
  run.localFiles.add(resolvedPath);

  try {
    const wrapper = `(function (exports, require, module, __filename, __dirname, __easylog_import) {${transformed}\n})`;
    const compiled = vm.runInContext(wrapper, run.context as vm.Context, { filename: resolvedPath });
    const moduleRequire = makeRequire(run, resolvedPath);
    const dynamicImport = makeDynamicImport(run, resolvedPath);
    run.moduleDepth += 1;
    try {
      compiled.call(
        moduleObject.exports,
        moduleObject.exports,
        moduleRequire,
        moduleObject,
        resolvedPath,
        path.dirname(resolvedPath),
        dynamicImport,
      );
    } finally {
      run.moduleDepth = Math.max(0, run.moduleDepth - 1);
    }
    moduleObject.loaded = true;
    return moduleObject.exports;
  } catch (error) {
    run.moduleCache.delete(resolvedPath);
    throw error;
  }
}

function createRequireFor(filename: string): NodeRequire {
  try {
    return Module.createRequire(filename);
  } catch {
    return Module.createRequire(path.join(process.cwd(), "__easylog_entry__.js"));
  }
}

function nodeModulePaths(directory: string): string[] {
  const moduleWithPrivatePaths = Module as unknown as {
    _nodeModulePaths(path: string): string[];
  };
  return moduleWithPrivatePaths._nodeModulePaths(directory);
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const LOCAL_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function resolveFileBase(base: string): string | null {
  const candidates: string[] = [];

  const add = (candidate: string) => {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };

  add(base);
  // TypeScript's NodeNext resolution uses `./foo.js` for a real `foo.ts`.
  if (/\.(?:js|mjs|cjs)$/i.test(base)) {
    const stem = base.replace(/\.(?:js|mjs|cjs)$/i, "");
    add(`${stem}.ts`);
    add(`${stem}.tsx`);
    add(`${stem}.mts`);
    add(`${stem}.cts`);
  }
  for (const extension of LOCAL_EXTENSIONS) add(`${base}${extension}`);

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }

  if (isDirectory(base)) {
    try {
      const packageJsonPath = path.join(base, "package.json");
      if (isFile(packageJsonPath)) {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
        for (const field of ["module", "main"]) {
          if (typeof packageJson[field] === "string" && packageJson[field].length > 0) {
            const entry = path.resolve(base, packageJson[field]);
            const entryCandidates = [entry];
            for (const extension of LOCAL_EXTENSIONS) entryCandidates.push(`${entry}${extension}`);
            for (const suffix of LOCAL_EXTENSIONS) entryCandidates.push(path.join(entry, `index${suffix}`));
            for (const candidate of entryCandidates) {
              if (isFile(candidate)) return candidate;
            }
          }
        }
      }
    } catch {
      // Fall through to index resolution.
    }
    for (const extension of LOCAL_EXTENSIONS) {
      const indexFile = path.join(base, `index${extension}`);
      if (isFile(indexFile)) return indexFile;
    }
  }

  return null;
}

function resolveLocalFile(request: string, fromFile: string): string | null {
  return resolveFileBase(path.resolve(path.dirname(fromFile), request));
}

// ---------------------------------------------------------------------------
// tsconfig / jsconfig `paths` and `baseUrl` resolution
// ---------------------------------------------------------------------------

interface TsconfigDocument {
  extends: string[];
  compilerOptions: Record<string, unknown>;
}

interface TsconfigPathRule {
  pattern: string;
  targets: string[];
}

interface ResolutionConfig {
  baseUrl: string | null;
  paths: TsconfigPathRule[];
}

interface TsconfigDocumentCacheEntry {
  mtimeMs: number;
  size: number;
  document: TsconfigDocument;
}

interface TsconfigPatternMatch {
  rule: TsconfigPathRule;
  captured: string;
  exact: boolean;
  prefixLength: number;
}

const tsconfigDocumentCache = new Map<string, TsconfigDocumentCacheEntry>();

function emptyResolutionConfig(): ResolutionConfig {
  return { baseUrl: null, paths: [] };
}

/** tsconfig files allow `//` and block comments plus trailing commas. */
function stripJsonComments(text: string): string {
  let result = "";
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      result += char;
      if (char === "\\" && next !== undefined) {
        result += next;
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      index += 2;
      while (index < text.length && text[index] !== "\n" && text[index] !== "\r") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

function stripTrailingCommas(text: string): string {
  let result = "";
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const char = text[index];
    if (inString) {
      result += char;
      if (char === "\\" && index + 1 < text.length) {
        result += text[index + 1];
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === ",") {
      let lookahead = index + 1;
      while (lookahead < text.length && /\s/.test(text[lookahead])) lookahead += 1;
      if (text[lookahead] === "}" || text[lookahead] === "]") {
        index += 1;
        continue;
      }
    }
    result += char;
    index += 1;
  }
  return result;
}

function parseTsconfigJson(text: string): Record<string, unknown> | null {
  try {
    const cleaned = stripTrailingCommas(stripJsonComments(text.replace(/^\uFEFF/, "")));
    const parsed: unknown = JSON.parse(cleaned);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resolveExtendsPath(specifier: string, configDir: string): string | null {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.resolve(configDir, specifier);
    for (const candidate of [base, `${base}.json`, path.join(base, "tsconfig.json")]) {
      if (isFile(candidate)) return candidate;
    }
    return null;
  }
  const requireFromConfig = createRequireFor(path.join(configDir, "tsconfig.json"));
  for (const request of [specifier, `${specifier}/tsconfig.json`]) {
    try {
      return requireFromConfig.resolve(request);
    } catch {
      // Try the next form.
    }
  }
  return null;
}

function readTsconfigDocument(configPath: string): TsconfigDocument {
  const stats = fs.statSync(configPath);
  const cached = tsconfigDocumentCache.get(configPath);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.document;
  }

  const parsed = parseTsconfigJson(fs.readFileSync(configPath, "utf8"));
  const compilerOptions =
    parsed && isPlainRecord(parsed.compilerOptions) ? parsed.compilerOptions : {};
  const extended: string[] = [];
  const rawExtends = parsed ? parsed.extends : undefined;
  if (typeof rawExtends === "string") extended.push(rawExtends);
  else if (Array.isArray(rawExtends)) {
    for (const entry of rawExtends) {
      if (typeof entry === "string") extended.push(entry);
    }
  }

  const document: TsconfigDocument = { extends: extended, compilerOptions };
  tsconfigDocumentCache.set(configPath, { mtimeMs: stats.mtimeMs, size: stats.size, document });
  return document;
}

function buildResolutionConfig(configPath: string, seen = new Set<string>()): ResolutionConfig {
  const absolute = path.resolve(configPath);
  if (seen.has(absolute)) return emptyResolutionConfig();
  seen.add(absolute);
  let merged = emptyResolutionConfig();
  let document: TsconfigDocument;
  try {
    document = readTsconfigDocument(absolute);
  } catch {
    seen.delete(absolute);
    return merged;
  }

  try {
    for (const specifier of document.extends) {
      const basePath = resolveExtendsPath(specifier, path.dirname(absolute));
      if (!basePath) continue;
      const baseConfig = buildResolutionConfig(basePath, seen);
      merged = {
        baseUrl: baseConfig.baseUrl ?? merged.baseUrl,
        paths: baseConfig.paths.length > 0 ? baseConfig.paths : merged.paths,
      };
    }
  } finally {
    seen.delete(absolute);
  }

  const compilerOptions = document.compilerOptions;
  const configDir = path.dirname(absolute);
  let baseUrl = merged.baseUrl;
  if (typeof compilerOptions.baseUrl === "string" && compilerOptions.baseUrl.trim() !== "") {
    baseUrl = path.resolve(configDir, compilerOptions.baseUrl);
  }

  let paths = merged.paths;
  const rawPaths = compilerOptions.paths;
  if (isPlainRecord(rawPaths)) {
    const root = baseUrl ?? configDir;
    const rules: TsconfigPathRule[] = [];
    for (const [pattern, value] of Object.entries(rawPaths)) {
      if (pattern.length === 0) continue;
      const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      const targets: string[] = [];
      for (const item of values) {
        if (typeof item === "string" && item.length > 0) targets.push(path.resolve(root, item));
      }
      if (targets.length > 0) rules.push({ pattern, targets });
    }
    paths = rules;
  }

  return { baseUrl, paths };
}

function findTsconfig(startDirectory: string): string | null {
  let directory = path.resolve(startDirectory);
  for (;;) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const candidate = path.join(directory, name);
      if (isFile(candidate)) return candidate;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function matchTsconfigPattern(pattern: string, specifier: string): string | null {
  const star = pattern.indexOf("*");
  if (star === -1) return specifier === pattern ? "" : null;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (specifier.length < prefix.length + suffix.length) return null;
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function resolveTsconfigSpecifier(specifier: string, fromFile: string): string | null {
  const configPath = findTsconfig(path.dirname(fromFile));
  if (!configPath) return null;
  const config = buildResolutionConfig(configPath);

  if (config.paths.length > 0) {
    const matches: TsconfigPatternMatch[] = [];
    for (const rule of config.paths) {
      const captured = matchTsconfigPattern(rule.pattern, specifier);
      if (captured === null) continue;
      const star = rule.pattern.indexOf("*");
      matches.push({
        rule,
        captured,
        exact: star === -1,
        prefixLength: star === -1 ? rule.pattern.length : star,
      });
    }
    matches.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.prefixLength !== b.prefixLength) return b.prefixLength - a.prefixLength;
      return b.rule.pattern.length - a.rule.pattern.length;
    });
    for (const match of matches) {
      for (const target of match.rule.targets) {
        const substituted = target.includes("*") ? target.replace("*", match.captured) : target;
        const resolved = resolveFileBase(substituted);
        if (resolved) return resolved;
      }
    }
  }

  if (config.baseUrl && !specifier.startsWith("#")) {
    const resolved = resolveFileBase(path.resolve(config.baseUrl, specifier));
    if (resolved) return resolved;
  }

  return null;
}

function loadResolvedModule(run: Run, resolved: string): unknown {
  const cached = run.moduleCache.get(resolved);
  if (cached) return cached.exports;

  if (resolved.endsWith(".json") || resolved.endsWith(".node")) {
    const moduleObject: ModuleObject = {
      id: resolved,
      filename: resolved,
      exports: executeLocalModule(run, resolved),
      loaded: true,
    };
    run.moduleCache.set(resolved, moduleObject);
    return moduleObject.exports;
  }

  return executeLocalModule(run, resolved);
}

function makeRequire(run: Run, fromFile: string): NodeRequire {
  const hostRequire = createRequireFor(fromFile);

  const easylogRequire: any = (request: unknown): unknown => {
    if (typeof request !== "string") {
      throw new TypeError('The "id" argument must be of type string.');
    }
    if (Module.isBuiltin(request) || request.startsWith("node:")) {
      return hostRequire(request);
    }

    const isPathRequest = request.startsWith(".") || path.isAbsolute(request);
    if (!isPathRequest) {
      const aliased = resolveTsconfigSpecifier(request, fromFile);
      if (aliased) return loadResolvedModule(run, aliased);
      return hostRequire(request);
    }

    const resolved = resolveLocalFile(request, fromFile);
    if (!resolved) {
      const error = new Error(`Cannot find module '${request}' imported from ${fromFile}`) as Error & {
        code?: string;
      };
      error.code = "MODULE_NOT_FOUND";
      throw error;
    }

    return loadResolvedModule(run, resolved);
  };

  easylogRequire.resolve = (request: unknown, options?: { paths?: string[] }) => {
    if (typeof request === "string") {
      if (request.startsWith(".") || path.isAbsolute(request)) {
        const resolved = resolveLocalFile(request, fromFile);
        if (resolved) return resolved;
      } else {
        const aliased = resolveTsconfigSpecifier(request, fromFile);
        if (aliased) return aliased;
      }
    }
    return hostRequire.resolve(String(request), options);
  };
  easylogRequire.cache = run.moduleCache;
  easylogRequire.main = run.mainModule;
  easylogRequire.extensions = hostRequire.extensions;
  return easylogRequire as NodeRequire;
}

function moduleNamespace(exportsValue: unknown): Record<string, unknown> {
  const namespace: Record<string, unknown> = {};
  const isObject =
    exportsValue !== null && (typeof exportsValue === "object" || typeof exportsValue === "function");
  if (isObject && (exportsValue as { __esModule?: unknown }).__esModule === true) {
    for (const key of Object.keys(exportsValue as object)) {
      if (key === "__esModule") continue;
      Object.defineProperty(namespace, key, {
        enumerable: true,
        get: () => (exportsValue as Record<string, unknown>)[key],
      });
    }
    return namespace;
  }
  Object.defineProperty(namespace, "default", {
    enumerable: true,
    get: () => exportsValue,
  });
  if (isObject) {
    for (const key of Object.keys(exportsValue as object)) {
      if (key === "default") continue;
      Object.defineProperty(namespace, key, {
        enumerable: true,
        get: () => (exportsValue as Record<string, unknown>)[key],
      });
    }
  }
  return namespace;
}

function makeDynamicImport(run: Run, fromFile: string): (specifier: unknown) => Promise<unknown> {
  const hostRequire = createRequireFor(fromFile);
  return (specifier: unknown): Promise<unknown> => {
    try {
      const request = String(specifier);
      if (Module.isBuiltin(request) || request.startsWith("node:")) {
        return nativeDynamicImport(request);
      }

      const isPathRequest = request.startsWith(".") || path.isAbsolute(request);
      let resolvedLocal: string | null = null;
      if (isPathRequest) {
        resolvedLocal = resolveLocalFile(request, fromFile);
        if (!resolvedLocal) {
          const error = new Error(`Cannot find module '${request}' imported from ${fromFile}`) as Error & {
            code?: string;
          };
          error.code = "MODULE_NOT_FOUND";
          return Promise.reject(error);
        }
      } else {
        resolvedLocal = resolveTsconfigSpecifier(request, fromFile);
      }

      if (resolvedLocal) {
        const exportsValue = executeLocalModule(run, resolvedLocal);
        return Promise.resolve(moduleNamespace(exportsValue));
      }

      let resolvedPackage: string | null = null;
      try {
        resolvedPackage = hostRequire.resolve(request);
      } catch {
        // The package may only expose an `import` condition, which
        // createRequire cannot see; resolve it relative to the user's file.
      }
      if (resolvedPackage) {
        if (Module.isBuiltin(resolvedPackage) || resolvedPackage.startsWith("node:")) {
          return nativeDynamicImport(resolvedPackage);
        }
        return nativeDynamicImport(pathToFileURL(resolvedPackage).href);
      }
      return importBareFromProject(request, fromFile);
    } catch (error) {
      return Promise.reject(error);
    }
  };
}

function createSandbox(run: Run): vm.Context {
  const sandbox: Record<string, any> = {};
  const mainModule: ModuleObject = {
    id: ".",
    filename: run.filename,
    exports: {},
    loaded: false,
    paths: [],
  };
  run.mainModule = mainModule;

  sandbox.__easylog_log = (method: unknown, line: unknown, column: unknown, ...args: unknown[]) => {
    emitLog(run, String(method), Number(line), Number(column), args);
  };
  sandbox.__easylog_value = (line: unknown, column: unknown, name: unknown, value: unknown) => {
    emitValue(run, Number(line), Number(column), String(name || ""), value);
  };

  sandbox.console = createConsole(run);
  sandbox.process = createProcessProxy(run);
  sandbox.require = makeRequire(run, run.filename);
  sandbox.__easylog_import = makeDynamicImport(run, run.filename);
  sandbox.module = mainModule;
  sandbox.exports = mainModule.exports;
  sandbox.__filename = run.filename;
  sandbox.__dirname = path.dirname(run.filename);

  sandbox.Buffer = Buffer;
  sandbox.URL = URL;
  sandbox.URLSearchParams = URLSearchParams;
  sandbox.TextEncoder = TextEncoder;
  sandbox.TextDecoder = TextDecoder;
  sandbox.AbortController = AbortController;
  sandbox.AbortSignal = AbortSignal;
  sandbox.structuredClone = structuredClone;
  sandbox.atob = atob;
  sandbox.btoa = btoa;
  sandbox.performance = performance;
  if (globalThis.crypto) sandbox.crypto = globalThis.crypto;
  if (typeof globalThis.WebSocket === "function") sandbox.WebSocket = globalThis.WebSocket;
  if (typeof globalThis.Headers === "function") {
    sandbox.Headers = globalThis.Headers;
    sandbox.Request = globalThis.Request;
    sandbox.Response = globalThis.Response;
    sandbox.FormData = globalThis.FormData;
    sandbox.Blob = globalThis.Blob;
  }

  const setTimeoutWrapper = makeTimer(run, "timeout");
  const setIntervalWrapper = makeTimer(run, "interval");
  const setImmediateWrapper = makeTimer(run, "immediate");
  sandbox.setTimeout = setTimeoutWrapper;
  sandbox.setInterval = setIntervalWrapper;
  sandbox.setImmediate = setImmediateWrapper;
  sandbox.clearTimeout = (handle: unknown) => clearTimer(run, handle, "timeout");
  sandbox.clearInterval = (handle: unknown) => clearTimer(run, handle, "interval");
  sandbox.clearImmediate = (handle: unknown) => clearTimer(run, handle, "immediate");
  sandbox.queueMicrotask = (callback: unknown) => {
    if (typeof callback !== "function") {
      throw new TypeError('The "callback" argument must be of type function.');
    }
    nativeQueueMicrotask(() => {
      if (run.cancelled || run.finished) return;
      try {
        (callback as () => void)();
      } catch (error) {
        reportError(run, error);
      }
    });
  };
  sandbox.fetch = makeFetch(run);

  sandbox.global = sandbox;
  sandbox.self = sandbox;

  return vm.createContext(sandbox, { name: `easylog:${path.basename(run.filename)}` });
}

function clearRunResources(run: Run): void {
  for (const handle of Array.from(run.timers.keys())) {
    removeTimer(run, handle, true);
  }
  run.timers.clear();

  for (const item of Array.from(run.fetches)) {
    try {
      item.controller.abort(new Error("EasyLog run finished"));
    } catch {
      // Ignore abort errors.
    }
    if (item.cleanup) item.cleanup();
  }
  run.fetches.clear();
  run.pending = 0;
}

function clearRunInternalTimers(run: Run): void {
  if (run.settleTimer) {
    nativeClearTimeout(run.settleTimer);
    run.settleTimer = null;
  }
  if (run.asyncDeadline) {
    nativeClearTimeout(run.asyncDeadline);
    run.asyncDeadline = null;
  }
  if (run.topLevelDeadline) {
    nativeClearTimeout(run.topLevelDeadline);
    run.topLevelDeadline = null;
  }
  if (run.flushTimer) {
    nativeClearTimeout(run.flushTimer);
    run.flushTimer = null;
  }
}

function startTopLevelDeadline(run: Run): void {
  if (run.topLevelDeadline || run.cancelled || run.finished) return;
  const timeout = Number.isFinite(run.asyncTimeoutMs)
    ? Math.max(50, run.asyncTimeoutMs)
    : DEFAULT_ASYNC_TIMEOUT_MS;
  run.topLevelDeadline = nativeSetTimeout(() => {
    run.topLevelDeadline = null;
    if (run.cancelled || run.finished || run.topLevelDone) return;
    const duration = formatDuration(timeout);
    queueEvent(run, {
      kind: "error",
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 1,
      preview: `Execution timed out after ${duration} — top-level code did not finish`,
      text:
        `EasyLog stopped this run after ${duration} because top-level code (including any top-level await) did not finish. ` +
        `Pending timers and requests were cancelled. Raise the limit with the "timeoutMs" setting if your code needs longer.`,
    });
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
  }, timeout);
}

function cancelActiveRun(): void {
  const run = activeRun;
  if (!run) return;
  activeRun = null;
  run.cancelled = true;
  run.finished = true;
  clearRunInternalTimers(run);
  clearRunResources(run);
  run.pendingEvents = [];
}

function startAsyncDeadline(run: Run): void {
  if (run.asyncDeadline || run.cancelled || run.finished) return;
  const timeout = Number.isFinite(run.asyncTimeoutMs)
    ? Math.max(50, run.asyncTimeoutMs)
    : DEFAULT_ASYNC_TIMEOUT_MS;
  run.asyncDeadline = nativeSetTimeout(() => {
    run.asyncDeadline = null;
    if (run.cancelled || run.finished || activeRun !== run) return;
    const duration = formatDuration(timeout);
    queueEvent(run, {
      kind: "info",
      line: 0,
      column: 0,
      preview: `EasyLog stopped waiting after ${duration} — background tasks were still running`,
      text: `EasyLog stopped waiting after ${duration}. Background timers and requests started by this file were cancelled.`,
    });
    finishRun(run);
  }, timeout);
}

function scheduleSettle(run: Run): void {
  if (run.settleTimer || run.cancelled || run.finished) return;
  run.settleTimer = nativeSetTimeout(() => {
    run.settleTimer = null;
    if (run.cancelled || run.finished || !run.topLevelDone) return;
    if (run.pending > 0) {
      startAsyncDeadline(run);
      return;
    }
    finishRun(run);
  }, SETTLE_QUIET_MS);
}

function maybeSettle(run: Run): void {
  if (!run || run.cancelled || run.finished || !run.topLevelDone) return;
  if (run.pending > 0) {
    if (!run.asyncDeadline) startAsyncDeadline(run);
    return;
  }
  if (run.asyncDeadline) {
    nativeClearTimeout(run.asyncDeadline);
    run.asyncDeadline = null;
  }
  scheduleSettle(run);
}

function finishRun(run: Run): void {
  if (!run || run.finished) return;
  run.finished = true;
  clearRunInternalTimers(run);
  clearRunResources(run);
  flushEvents(run);
  send({ type: "settled", id: run.id });
  if (activeRun === run) activeRun = null;
}

function finishTopLevel(run: Run): void {
  if (run.cancelled || run.finished || run.topLevelDone) return;
  run.topLevelDone = true;
  if (run.topLevelDeadline) {
    nativeClearTimeout(run.topLevelDeadline);
    run.topLevelDeadline = null;
  }
  flushEvents(run);
  send({ type: "topLevelSettled", id: run.id });
  maybeSettle(run);
}

function runMain(run: Run, source: string): void {
  let compiled;
  try {
    compiled = transformMain(source, run.filename, { showValues: run.showValues });
  } catch (error) {
    if (error instanceof EasyLogSyntaxError) reportSyntaxError(run, error);
    else reportError(run, error);
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
    return;
  }

  run.context = createSandbox(run);
  const wrapper = `(async()=>{${compiled.code}\n})()`;

  let result: unknown;
  try {
    result = vm.runInContext(wrapper, run.context, {
      filename: run.filename,
      displayErrors: true,
    });
  } catch (error) {
    reportError(run, error);
    finishTopLevel(run);
    return;
  }

  Promise.resolve(result).then(
    () => finishTopLevel(run),
    (error) => {
      reportError(run, error);
      finishTopLevel(run);
    },
  );
}

function startRun(message: RunMessage): void {
  cancelActiveRun();

  const run: Run = {
    id: typeof message.id === "number" ? message.id : 0,
    filename:
      typeof message.filename === "string" && message.filename.length > 0
        ? message.filename
        : path.join(process.cwd(), "__easylog_scratch__.js"),
    showValues: message.showValues === true,
    asyncTimeoutMs: Number.isFinite(Number(message.asyncTimeoutMs))
      ? Math.max(50, Number(message.asyncTimeoutMs))
      : DEFAULT_ASYNC_TIMEOUT_MS,
    cancelled: false,
    finished: false,
    topLevelDone: false,
    pendingEvents: [],
    timers: new Map(),
    fetches: new Set(),
    pending: 0,
    lineCounts: new Map(),
    lineOverflow: new Set(),
    totalEvents: 0,
    totalOverflowNotice: false,
    moduleCache: new Map(),
    localFiles: new Set(),
    moduleDepth: 0,
    settleTimer: null,
    asyncDeadline: null,
    topLevelDeadline: null,
    flushTimer: null,
    context: null,
    mainModule: null,
  };
  activeRun = run;
  startTopLevelDeadline(run);

  const source = typeof message.code === "string" ? message.code : "";
  try {
    runMain(run, source);
  } catch (error) {
    reportError(run, error);
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
  }
}

process.on("message", (message: unknown) => {
  if (!message || typeof message !== "object") return;
  const msg = message as RunMessage;
  if (msg.type === "run") {
    startRun(msg);
  } else if (msg.type === "cancel") {
    if (activeRun && (msg.id === undefined || activeRun.id === msg.id)) {
      cancelActiveRun();
    }
  } else if (msg.type === "shutdown") {
    cancelActiveRun();
    process.exit(0);
  }
});

process.on("disconnect", () => {
  cancelActiveRun();
  process.exit(0);
});

process.on("unhandledRejection", (reason: unknown) => {
  if (activeRun) reportError(activeRun, reason);
});

process.on("uncaughtException", (error: Error) => {
  if (activeRun) {
    reportError(activeRun, error);
    if (!activeRun.finished) {
      if (!activeRun.topLevelDone) finishTopLevel(activeRun);
      else maybeSettle(activeRun);
    }
    return;
  }
  try {
    process.stderr.write(
      `[easylog-runner] uncaught exception: ${error && error.stack ? error.stack : String(error)}\n`,
    );
  } catch {
    // Nothing else we can do here.
  }
});

// Tell the parent that modules are loaded and the IPC channel is ready.
send({ type: "ready" });
