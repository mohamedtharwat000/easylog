/**
 * Turns `@live-codes/kotlin-wasm` results into EasyLog events.
 *
 * Compile failures have `exitCode: null` and `errors[]` entries in
 * `Main.kt:LINE:COLUMN: severity: message` form. Runtime failures and timeouts
 * have a non-zero exit code and put the exception (plus a Wasm stack trace that
 * points at temporary files) into `errors[0]` and `stderr`; only the
 * exception's first line is kept, matching the Java/Go/Rust console-only
 * behavior. stdout becomes logs on line 0.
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

export interface KotlinResult {
  stdout?: string;
  stderr?: string;
  errors?: readonly string[];
  exitCode?: number | null;
  source?: string;
}

const DIAGNOSTIC = /^(.+?):(\d+):(\d+):\s*(error|warning|info):\s*(.*)$/;

/** True when the source declares a `fun main(...)` entry point. */
export function hasMain(source: unknown): boolean {
  if (typeof source !== "string" || source.length === 0) return true;
  return /\bfun\s+main\s*\(/.test(source);
}

export function kotlinEvents(result: KotlinResult): RunnerEvent[] {
  const events: RunnerEvent[] = markedLogEvents(result.stdout);
  const exitCode =
    typeof result.exitCode === "number" ? result.exitCode : result.exitCode === null ? null : 0;
  const errors = (Array.isArray(result.errors) ? result.errors : [])
    .map((entry) => stripAnsi(entry).trim())
    .filter((entry) => entry.length > 0);
  const stderr = stripAnsi(result.stderr).replace(/\s+$/, "");

  if (exitCode === null) {
    let matched = false;
    for (const entry of errors) {
      const diagnostic = DIAGNOSTIC.exec(entry);
      if (!diagnostic || diagnostic[4] !== "error") continue;
      matched = true;
      const line = Math.max(1, Number.parseInt(diagnostic[2], 10) || 1) - 1;
      const column = Math.max(0, (Number.parseInt(diagnostic[3], 10) || 1) - 1);
      const message = diagnostic[5].trim() || "Compilation failed";
      events.push(errorEvent(line, `error: ${message}`, entry, column));
    }
    if (!matched) {
      const detail = errors.join("\n") || stderr || "Compilation failed.";
      events.push(errorEvent(0, firstNonEmptyLine(detail) || "Compilation failed", detail));
    }
    return limitEvents(events);
  }

  const failure = errors[0] ?? "";
  if (failure) {
    const firstLine = firstNonEmptyLine(failure) || "Kotlin runtime error";
    const failureIndex = stderr.indexOf(failure);
    const userStderr = (failureIndex >= 0 ? stderr.slice(0, failureIndex) : stderr).trim();
    if (userStderr) {
      const stderrEvent = exitErrorEvent(userStderr, 0);
      if (stderrEvent) events.push(stderrEvent);
    }
    events.push(errorEvent(0, firstLine, firstLine));
    return limitEvents(events);
  }

  const stderrEvent = exitErrorEvent(stderr, exitCode);
  if (stderrEvent) events.push(stderrEvent);

  // The compiler accepts a file without `fun main()` and then runs nothing;
  // report the missing entry point instead of showing an empty result.
  const printed = events.some((event) => event.kind === "log");
  if (exitCode === 0 && stderr.length === 0 && !printed && !hasMain(result.source)) {
    events.push(
      errorEvent(
        0,
        "Kotlin programs need a fun main() entry point",
        "Kotlin programs run as `Main.kt` and need a top-level `fun main() { ... }` entry point.",
      ),
    );
  }
  return limitEvents(events);
}
