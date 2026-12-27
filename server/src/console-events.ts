/**
 * Shared event helpers for console-only package runtimes (Java, Go, Swift,
 * Rust, Bash, PHP, Kotlin). These languages emit plain stdout/stderr and
 * compiler diagnostics without EasyLog value probes, so the helpers turn text
 * into the same log and error events the instrumented runtimes produce.
 *
 * Their instrumentation writes `\x1eL<line>` marker records into stdout (the
 * same sentinel format C/C++ uses). `markedLogEvents` strips the records and
 * attributes each output line to the most recent executed print statement.
 */

import { EventLimiter, singleLinePreview } from "./event-limiter";
import type { RunnerEvent } from "./event-limiter";

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Record prefix used by the console-only source instrumenters (1-based line). */
export const LINE_MARKER_PREFIX = "\x1eL";

export function stripAnsi(text: unknown): string {
  return String(text ?? "")
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n");
}

/** Strip ANSI escapes and normalize line endings. */
export function normalizeConsoleText(text: unknown): string {
  return stripAnsi(text);
}

/** Cap a run's events with the same limits as the other runtimes. */
export function limitEvents(events: RunnerEvent[]): RunnerEvent[] {
  const limiter = new EventLimiter();
  const output: RunnerEvent[] = [];
  for (const event of events) output.push(...limiter.process(event));
  return output;
}

export function errorEvent(line: number, preview: string, text: string, column = 0): RunnerEvent {
  return {
    kind: "error",
    line: Math.max(0, line),
    column: Math.max(0, column),
    endLine: Math.max(0, line),
    endColumn: 1_000_000,
    preview: singleLinePreview(preview),
    text,
  };
}

/** A plain stdout text line becomes one log event on `line` (0-based). */
export function logEvent(line: number, text: string): RunnerEvent {
  return {
    kind: "log",
    line: Math.max(0, line),
    column: 0,
    method: "log",
    preview: singleLinePreview(text),
    text,
    textLanguage: "text",
  };
}

/** Plain stdout becomes one log event per non-empty line, on `line`. */
export function logEvents(stdout: unknown, line = 0): RunnerEvent[] {
  const events: RunnerEvent[] = [];
  for (const raw of stripAnsi(stdout).split("\n")) {
    const text = raw.replace(/\r$/, "");
    if (text.length === 0) continue;
    events.push(logEvent(line, text));
  }
  return events;
}

/**
 * Convert stdout containing `\x1eL<line>\n` records into log events.
 *
 * Each record sets the current source line (1-based in the record) for the
 * plain output that follows. Output that appears before the first record, or
 * when a runtime is used without instrumentation, falls back to `fallbackLine`.
 * Partial lines are flushed before a marker so every print statement keeps its
 * own attribution even when it does not end with a newline.
 */
export function markedLogEvents(stdout: unknown, fallbackLine = 0): RunnerEvent[] {
  const text = stripAnsi(stdout);
  const events: RunnerEvent[] = [];
  let currentLine = Math.max(0, fallbackLine);
  let pending = "";

  const emitLine = (raw: string) => {
    const line = raw.replace(/\r$/, "");
    if (line.length === 0) return;
    events.push(logEvent(currentLine, line));
  };

  const consumeRaw = (chunk: string) => {
    if (!chunk) return;
    pending += chunk;
    for (;;) {
      const newline = pending.indexOf("\n");
      if (newline === -1) return;
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      emitLine(line);
    }
  };

  const flushPending = () => {
    if (pending.length === 0) return;
    const line = pending;
    pending = "";
    emitLine(line);
  };

  let offset = 0;
  for (;;) {
    const marker = text.indexOf(LINE_MARKER_PREFIX, offset);
    if (marker === -1) {
      consumeRaw(text.slice(offset));
      break;
    }
    consumeRaw(text.slice(offset, marker));
    flushPending();
    const newline = text.indexOf("\n", marker + LINE_MARKER_PREFIX.length);
    const record = text.slice(marker + LINE_MARKER_PREFIX.length, newline === -1 ? text.length : newline);
    const value = Number.parseInt(record, 10);
    if (Number.isFinite(value) && value >= 1) currentLine = value - 1;
    offset = newline === -1 ? text.length : newline + 1;
  }
  flushPending();
  return events;
}

export function firstNonEmptyLine(text: string): string {
  return text.split("\n").find((line) => line.trim().length > 0) ?? "";
}

/**
 * Zero-based index of the last source line, ignoring a trailing newline.
 * Used to clamp diagnostics that point one line past the end of the file
 * (for example "unexpected end of file" on an unclosed block).
 */
export function lastSourceLine(source: unknown): number {
  if (typeof source !== "string" || source.length === 0) return 0;
  const lines = stripAnsi(source).split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return Math.max(0, lines.length - 1);
}

/**
 * Plain stderr plus a non-zero exit status become one error event on `line`.
 * Empty stderr with exit 0 produces nothing, matching the C/C++ parser.
 */
export function exitErrorEvent(
  stderr: unknown,
  exitCode: number | null | undefined,
  line = 0,
): RunnerEvent | null {
  const text = stripAnsi(stderr).replace(/\s+$/, "");
  const code = typeof exitCode === "number" && Number.isFinite(exitCode) ? exitCode : null;
  const failed = code !== null && code !== 0;
  if (!text.trim() && !failed) return null;

  let preview = firstNonEmptyLine(text) || `Program exited with code ${code}`;
  let detail = text;
  if (failed) {
    detail = detail
      ? `${detail}\n\nProgram finished with exit code ${code}.`
      : `The program finished with exit code ${code}.`;
    if (!text.trim()) preview = `Program exited with code ${code}`;
  }
  return errorEvent(line, preview, detail);
}

/** A neutral note that is not an error, shown on `line`. */
export function infoEvent(line: number, text: string): RunnerEvent {
  return {
    kind: "info",
    line: Math.max(0, line),
    column: 0,
    preview: singleLinePreview(text),
    text,
  };
}
