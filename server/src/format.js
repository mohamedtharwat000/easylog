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

/** Format console.log-style arguments much like Node's console does. */
function formatConsoleArgs(args) {
  if (args.length === 0) return "";
  try {
    return util.formatWithOptions(INSPECT_OPTIONS, ...args);
  } catch (error) {
    return args.map((value) => safeInspect(value)).join(" ");
  }
}

/** Inspect a value, quoting strings (used for value probes). */
function formatValue(value) {
  return safeInspect(value);
}

function safeInspect(value) {
  try {
    // Timers return opaque handles; show them compactly instead of internals.
    if (
      value &&
      typeof value === "object" &&
      value.constructor &&
      value.constructor.name === "Timeout" &&
      "_idleTimeout" in value
    ) {
      return `Timeout(${value._idleTimeout}ms)`;
    }
    return util.inspect(value, INSPECT_OPTIONS);
  } catch (error) {
    return `[Uninspectable value: ${error && error.message ? error.message : String(error)}]`;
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
function capText(text, maxLength = 6000) {
  if (typeof text !== "string") text = String(text);
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(0, maxLength - 1)) + "…";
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
  formatDuration,
  formatValue,
  logPrefix,
  singleLine,
};
