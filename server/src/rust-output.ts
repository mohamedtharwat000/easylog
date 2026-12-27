/**
 * Turns Miri (`@live-codes/wasm-rustc`) output into EasyLog events.
 *
 * Compile failures are standard rustc diagnostics (`error[E0308]: ...` with a
 * `--> main.rs:LINE:COL` location). Runtime panics print the normal
 * `thread 'main' panicked at main.rs:LINE:COL:` block and then a long tail of
 * Miri internals (`unsupported Miri functionality`, unwind aborts, library
 * paths); only the user-facing panic block is kept.
 */

import {
  errorEvent,
  exitErrorEvent,
  firstNonEmptyLine,
  limitEvents,
  markedLogEvents,
  stripAnsi,
} from "./console-events";
import type { RunnerEvent } from "./event-limiter";

export interface RustResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  trap?: string | null;
  /** The snippet had no `fn main` and was wrapped in one (shifts lines by 1). */
  wrapped?: boolean;
}

interface CompileGroup {
  preview: string;
  line: number;
  column: number;
  detail: string;
}

const DIAGNOSTIC_HEADER = /^(error(?:\[[A-Z0-9]+\])?):\s*(.*)$/;
const LOCATION = /^\s*-->\s+(?:\.\/)?main\.rs:(\d+):(\d+)/;
const PANIC_HEADER = /^thread '[^']*' panicked at (?:\.\/)?main\.rs:(\d+):(\d+):\n([\s\S]*?)(?=\n(?:note: run with `RUST_BACKTRACE=1`|thread '[^']*' panicked at|$))/m;

function isSummaryHeader(message: string): boolean {
  return (
    message.startsWith("aborting due to") ||
    message.startsWith("could not compile") ||
    message.startsWith("For more information") ||
    message.startsWith("this error originates")
  );
}

function parseCompileGroups(stderr: string, offset: number): CompileGroup[] {
  const lines = stderr.split("\n");
  const groups: CompileGroup[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const header = DIAGNOSTIC_HEADER.exec(lines[index]);
    if (!header || isSummaryHeader(header[2])) continue;
    const body: string[] = [lines[index]];
    let cursor = index + 1;
    for (; cursor < lines.length; cursor += 1) {
      if (lines[cursor].trim().length === 0) break;
      body.push(lines[cursor]);
    }
    const location = body.map((line) => LOCATION.exec(line)).find(Boolean);
    if (!location) continue;
    const rawLine = Math.max(1, Number.parseInt(location[1], 10) || 1);
    const column = Math.max(1, Number.parseInt(location[2], 10) || 1);
    groups.push({
      preview: `${header[1]}: ${header[2]}`,
      line: Math.max(0, rawLine - 1 - offset),
      column: column - 1,
      detail: body.join("\n").replace(/\s+$/, ""),
    });
    index = cursor;
  }
  return groups;
}

export function rustEvents(result: RustResult): RunnerEvent[] {
  const events: RunnerEvent[] = markedLogEvents(result.stdout);
  const stderr = stripAnsi(result.stderr).replace(/\s+$/, "");
  const offset = result.wrapped ? 1 : 0;
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;

  // Check for a runtime panic before compile diagnostics: Miri's unwind tail
  // contains `error: abnormal termination` and paths under its own library,
  // which must not be mistaken for a rustc compile error.
  const panic = PANIC_HEADER.exec(stderr);
  if (panic) {
    const rawLine = Math.max(1, Number.parseInt(panic[1], 10) || 1);
    const column = Math.max(1, Number.parseInt(panic[2], 10) || 1);
    const sourceLine = Math.max(1, rawLine - offset);
    const message = panic[3].trim();
    const firstLine = firstNonEmptyLine(message) || "panic";
    events.push(
      errorEvent(
        sourceLine - 1,
        `panic: ${firstLine}`,
        `thread 'main' panicked at main.rs:${sourceLine}:${column}:\n${message}`,
        column - 1,
      ),
    );
    return limitEvents(events);
  }

  const groups = parseCompileGroups(stderr, offset);
  if (groups.length > 0) {
    for (const group of groups) {
      events.push(errorEvent(group.line, group.preview, group.detail, group.column));
    }
    return limitEvents(events);
  }

  if (result.trap && exitCode !== 0) {
    events.push(
      errorEvent(
        0,
        `Rust runtime error: ${firstNonEmptyLine(String(result.trap))}`,
        stderr.trim() || String(result.trap),
      ),
    );
    return limitEvents(events);
  }

  const exitEvent = exitErrorEvent(stderr, exitCode);
  if (exitEvent) events.push(exitEvent);
  return limitEvents(events);
}
