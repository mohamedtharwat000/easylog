import util from "node:util";
import type { InspectOptions } from "node:util";
import type { DialogLanguage } from "../../shared/dialog";

const INSPECT_OPTIONS: InspectOptions = {
  colors: false,
  depth: 5,
  compact: true,
  breakLength: Infinity,
  maxArrayLength: 60,
  maxStringLength: 500,
  sorted: false,
};

// The dialog has room to breathe: no item/string cutoff, indented nesting and
// wrapped lines so long arrays and JSON are readable inside the scrollable
// popup. Syntax coloring comes from the Markdown code fence language.
const PRETTY_INSPECT_OPTIONS: InspectOptions = {
  colors: false,
  depth: null,
  compact: false,
  breakLength: 80,
  maxArrayLength: null,
  maxStringLength: null,
  sorted: false,
};

export interface FormattedValue {
  text: string;
  language: DialogLanguage;
}

function errorMessage(error: unknown): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message)
    : String(error);
}

/** Format console.log-style arguments compactly for inline previews. */
export function formatConsoleArgs(args: unknown[]): string {
  if (args.length === 0) return "";
  try {
    return util.formatWithOptions(INSPECT_OPTIONS, ...args);
  } catch {
    return args.map((value) => safeInspect(value)).join(" ");
  }
}

/** Inspect a value compactly, quoting strings (used for previews). */
export function formatValue(value: unknown): string {
  return safeInspect(value);
}

function isTimeout(value: unknown): value is { _idleTimeout: number } {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { constructor?: { name?: string } }).constructor?.name === "Timeout" &&
      "_idleTimeout" in value,
  );
}

function safeInspect(value: unknown): string {
  try {
    // Timers return opaque handles; show them compactly instead of internals.
    if (isTimeout(value)) return `Timeout(${value._idleTimeout}ms)`;
    return util.inspect(value, INSPECT_OPTIONS);
  } catch (error) {
    return `[Uninspectable value: ${errorMessage(error)}]`;
  }
}

function safeInspectPretty(value: unknown): string {
  try {
    if (isTimeout(value)) return `Timeout(${value._idleTimeout}ms)`;
    return util.inspect(value, PRETTY_INSPECT_OPTIONS);
  } catch (error) {
    return `[Uninspectable value: ${errorMessage(error)}]`;
  }
}

/**
 * True for values that JSON represents faithfully (plain objects, arrays and
 * JSON primitives). Class instances, dates, Maps, BigInts, functions etc. use
 * Node's inspector instead so their type information is not lost.
 */
function isJsonData(value: unknown, seen = new Set<object>()): boolean {
  if (value === null) return true;
  const type = typeof value;
  if (type === "string" || type === "boolean") return true;
  if (type === "number") return Number.isFinite(value);
  if (type !== "object") return false;
  const object = value as object;
  if (seen.has(object)) return false;

  const isArray = Array.isArray(object);
  const proto = Object.getPrototypeOf(object);
  if (!isArray && proto !== Object.prototype && proto !== null) return false;

  seen.add(object);
  try {
    for (const key of Object.keys(object)) {
      let child: unknown;
      try {
        child = (object as Record<string, unknown>)[key];
      } catch {
        return false;
      }
      if (!isJsonData(child, seen)) return false;
    }
    return true;
  } finally {
    seen.delete(object);
  }
}

function prettyJson(value: unknown): string | null {
  if (!isJsonData(value)) return null;
  try {
    const text = JSON.stringify(value, null, 2);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/** Parse a string that looks like a JSON object/array so it can be beautified. */
function parseJsonContainer(text: unknown): object | null {
  const trimmed = String(text).trim();
  if (trimmed.length < 2) return null;
  const first = trimmed[0];
  if (first !== "{" && first !== "[") return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value !== null && typeof value === "object" ? (value as object) : null;
  } catch {
    return null;
  }
}

/**
 * Expanded, syntax-highlightable text for the dialog. Returns the code fence
 * language ("json", "js" or "text") alongside the value.
 */
export function formatValueExpanded(value: unknown): FormattedValue {
  if (value !== null && typeof value === "object") {
    let json: string | null = null;
    try {
      json = prettyJson(value);
    } catch {
      // Deeply nested or exotic objects fall back to Node's inspector.
    }
    if (json !== null) return { text: json, language: "json" };
    return { text: safeInspectPretty(value), language: "js" };
  }
  if (typeof value === "function") return { text: safeInspectPretty(value), language: "js" };
  return { text: safeInspectPretty(value), language: "text" };
}

/** Expanded dialog formatting for console.* arguments. */
export function formatConsoleArgsExpanded(
  args: unknown[] | null | undefined,
): FormattedValue {
  if (!args || args.length === 0) return { text: "", language: "text" };

  if (args.length === 1) {
    const value = args[0];
    if (typeof value === "string") {
      const parsed = parseJsonContainer(value);
      if (parsed !== null) return { text: JSON.stringify(parsed, null, 2), language: "json" };
      return { text: value, language: "text" };
    }
    if (value !== null && typeof value === "object") {
      return formatValueExpanded(value);
    }
    return { text: formatConsoleArgs(args), language: "text" };
  }

  const language: DialogLanguage = args.every((arg) => typeof arg === "string") ? "text" : "js";
  try {
    return {
      text: util.formatWithOptions(PRETTY_INSPECT_OPTIONS, ...args),
      language,
    };
  } catch {
    return {
      text: args.map((value) => safeInspectPretty(value)).join(" "),
      language,
    };
  }
}

/** Collapse a value to one line and cap its length for inline display. */
export function singleLine(text: unknown, maxLength = 240): string {
  if (typeof text !== "string") text = String(text);
  let output = (text as string)
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .replace(/\t/g, "  ")
    .trim();
  if (output.length > maxLength) {
    output = output.slice(0, Math.max(0, maxLength - 1)) + "…";
  }
  return output;
}

/** Keep full output reasonably sized before sending it over IPC. */
export function capText(text: unknown, maxLength = 6000, suffix = "…"): string {
  if (typeof text !== "string") text = String(text);
  const value = text as string;
  if (value.length <= maxLength) return value;
  const tail = suffix.length < maxLength ? suffix : "…";
  return value.slice(0, Math.max(0, maxLength - tail.length)) + tail;
}

/** Prefix used for non-default console methods in full output. */
export function logPrefix(method: unknown): string {
  if (method === "warn") return "[warn] ";
  if (method === "error") return "[error] ";
  if (method === "assert") return "[assert] ";
  if (method === "trace") return "[trace] ";
  return "";
}

export function formatDuration(ms: number): string {
  if (ms >= 1000) {
    const seconds = ms / 1000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  }
  return `${ms}ms`;
}
