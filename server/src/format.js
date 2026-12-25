"use strict";

const util = require("node:util");

const INSPECT_OPTIONS = {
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
const PRETTY_INSPECT_OPTIONS = {
  colors: false,
  depth: null,
  compact: false,
  breakLength: 80,
  maxArrayLength: null,
  maxStringLength: null,
  sorted: false,
};

/** Format console.log-style arguments compactly for inline previews. */
function formatConsoleArgs(args) {
  if (args.length === 0) return "";
  try {
    return util.formatWithOptions(INSPECT_OPTIONS, ...args);
  } catch (error) {
    return args.map((value) => safeInspect(value)).join(" ");
  }
}

/** Inspect a value compactly, quoting strings (used for previews). */
function formatValue(value) {
  return safeInspect(value);
}

function isTimeout(value) {
  return (
    value &&
    typeof value === "object" &&
    value.constructor &&
    value.constructor.name === "Timeout" &&
    "_idleTimeout" in value
  );
}

function safeInspect(value) {
  try {
    // Timers return opaque handles; show them compactly instead of internals.
    if (isTimeout(value)) return `Timeout(${value._idleTimeout}ms)`;
    return util.inspect(value, INSPECT_OPTIONS);
  } catch (error) {
    return `[Uninspectable value: ${error && error.message ? error.message : String(error)}]`;
  }
}

function safeInspectPretty(value) {
  try {
    if (isTimeout(value)) return `Timeout(${value._idleTimeout}ms)`;
    return util.inspect(value, PRETTY_INSPECT_OPTIONS);
  } catch (error) {
    return `[Uninspectable value: ${error && error.message ? error.message : String(error)}]`;
  }
}

/**
 * True for values that JSON represents faithfully (plain objects, arrays and
 * JSON primitives). Class instances, dates, Maps, BigInts, functions etc. use
 * Node's inspector instead so their type information is not lost.
 */
function isJsonData(value, seen = new Set()) {
  if (value === null) return true;
  const type = typeof value;
  if (type === "string" || type === "boolean") return true;
  if (type === "number") return Number.isFinite(value);
  if (type !== "object") return false;
  if (seen.has(value)) return false;

  const isArray = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!isArray && proto !== Object.prototype && proto !== null) return false;

  seen.add(value);
  try {
    for (const key of Object.keys(value)) {
      let child;
      try {
        child = value[key];
      } catch (error) {
        return false;
      }
      if (!isJsonData(child, seen)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}

function prettyJson(value) {
  if (!isJsonData(value)) return null;
  try {
    const text = JSON.stringify(value, null, 2);
    return typeof text === "string" ? text : null;
  } catch (error) {
    return null;
  }
}

/** Parse a string that looks like a JSON object/array so it can be beautified. */
function parseJsonContainer(text) {
  const trimmed = String(text).trim();
  if (trimmed.length < 2) return null;
  const first = trimmed[0];
  if (first !== "{" && first !== "[") return null;
  try {
    const value = JSON.parse(trimmed);
    return value !== null && typeof value === "object" ? value : null;
  } catch (error) {
    return null;
  }
}

/**
 * Expanded, syntax-highlightable text for the dialog. Returns the code fence
 * language ("json", "js" or "text") alongside the value.
 */
function formatValueExpanded(value) {
  if (value !== null && typeof value === "object") {
    let json = null;
    try {
      json = prettyJson(value);
    } catch (error) {
      // Deeply nested or exotic objects fall back to Node's inspector.
    }
    if (json !== null) return { text: json, language: "json" };
    return { text: safeInspectPretty(value), language: "js" };
  }
  if (typeof value === "function") return { text: safeInspectPretty(value), language: "js" };
  return { text: safeInspectPretty(value), language: "text" };
}

/** Expanded dialog formatting for console.* arguments. */
function formatConsoleArgsExpanded(args) {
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

  const language = args.every((arg) => typeof arg === "string") ? "text" : "js";
  try {
    return {
      text: util.formatWithOptions(PRETTY_INSPECT_OPTIONS, ...args),
      language,
    };
  } catch (error) {
    return {
      text: args.map((value) => safeInspectPretty(value)).join(" "),
      language,
    };
  }
}

/** Collapse a value to one line and cap its length for inline display. */
function singleLine(text, maxLength = 240) {
  if (typeof text !== "string") text = String(text);
  let output = text.replace(/\r\n?/g, "\n").replace(/\s*\n\s*/g, " ⏎ ").replace(/\t/g, "  ").trim();
  if (output.length > maxLength) {
    output = output.slice(0, Math.max(0, maxLength - 1)) + "…";
  }
  return output;
}

/** Keep full output reasonably sized before sending it over IPC. */
function capText(text, maxLength = 6000, suffix = "…") {
  if (typeof text !== "string") text = String(text);
  if (text.length <= maxLength) return text;
  const tail = suffix.length < maxLength ? suffix : "…";
  return text.slice(0, Math.max(0, maxLength - tail.length)) + tail;
}

/** Prefix used for non-default console methods in full output. */
function logPrefix(method) {
  if (method === "warn") return "[warn] ";
  if (method === "error") return "[error] ";
  if (method === "assert") return "[assert] ";
  if (method === "trace") return "[trace] ";
  return "";
}

function formatDuration(ms) {
  if (ms >= 1000) {
    const seconds = ms / 1000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  }
  return `${ms}ms`;
}

module.exports = {
  capText,
  formatConsoleArgs,
  formatConsoleArgsExpanded,
  formatDuration,
  formatValue,
  formatValueExpanded,
  logPrefix,
  singleLine,
};
