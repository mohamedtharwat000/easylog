/**
 * Turns `php-wasm` output into EasyLog events.
 *
 * `php.run()` returns only the runtime status (0 normally, non-zero after a
 * fatal or parse error) and does not return output. Echoes and PHP diagnostics
 * arrive through the `output` event, while `php://stderr` and `error_log()`
 * writes arrive through the `error` event.
 *
 * Instrumented scripts emit `\x1eL<line>` markers after each tickable statement
 * (see `php-instrument.ts`), so output that appears before a marker belongs to
 * that marker's source line. Diagnostics are still recognized by their inline
 * text (`Warning: ... on line N`, `Parse error: ...`, `Fatal error: ...` block)
 * and mapped to their reported line. Plain output without markers falls back
 * to line 0, matching the uninstrumented parser behavior.
 */

import {
  errorEvent,
  exitErrorEvent,
  firstNonEmptyLine,
  lastSourceLine,
  limitEvents,
  logEvent,
  stripAnsi,
} from "./console-events";
import type { RunnerEvent } from "./event-limiter";

export interface PhpResult {
  /** Text captured from the runtime's `output` event (stdout plus diagnostics). */
  output?: string;
  /** Text captured from the runtime's `error` event (`php://stderr`, `error_log`). */
  stderr?: string;
  /** Status returned by `php.run()`: 0 on success, non-zero after a fatal error. */
  exitCode?: number | null;
  source?: string;
}

const DIAGNOSTIC_START =
  /^(Fatal error|Parse error|Recoverable fatal error|Warning|Notice|Deprecated|Strict Standards):\s*(.*)$/;
const STACK_CONTINUATION = /^(?:Stack trace:|#\d+\s|\s+thrown in |\s+)/;
const ON_LINE = /\bon line (\d+)\b/i;
const SCRIPT_LINE = /php-wasm run script:(\d+)/i;
const THROWN_LINE = /\bthrown in php-wasm run script on line (\d+)\b/i;
const LINE_MARKER = /\x1eL(\d+)(?:\n|$)/g;

function diagnosticKind(line: string): string | null {
  const match = DIAGNOSTIC_START.exec(line);
  if (!match) return null;
  // User output that happens to start with "Warning:" is only a PHP
  // diagnostic when PHP actually printed its run-script location.
  if (!/php-wasm run script/i.test(line)) return null;
  return match[1];
}

function diagnosticLine(block: readonly string[], lastLine: number): number {
  const text = block.join("\n");
  const match = ON_LINE.exec(text) ?? SCRIPT_LINE.exec(text);
  if (!match) return 0;
  const raw = Math.max(1, Number.parseInt(match[1], 10) || 1);
  return Math.max(0, Math.min(raw - 1, lastLine));
}

export function phpEvents(result: PhpResult): RunnerEvent[] {
  const events: RunnerEvent[] = [];
  // Clamp to the source length only when the source is known.
  const lastLine =
    typeof result.source === "string" && result.source.length > 0
      ? lastSourceLine(result.source)
      : Number.POSITIVE_INFINITY;
  const output = stripAnsi(result.output);

  const processSegment = (segment: string, fallbackLine: number) => {
    if (!segment) return;
    const lines = segment.split("\n");
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      const kind = diagnosticKind(line);
      if (!kind) {
        if (line.trim().length > 0) events.push(logEvent(fallbackLine, line));
        index += 1;
        continue;
      }

      const block = [line];
      index += 1;
      if (kind === "Fatal error" && index < lines.length && STACK_CONTINUATION.test(lines[index])) {
        while (index < lines.length) {
          const next = lines[index];
          if (DIAGNOSTIC_START.test(next) || !STACK_CONTINUATION.test(next)) break;
          block.push(next);
          index += 1;
          if (THROWN_LINE.test(next)) break;
        }
      }

      const detail = block.join("\n").replace(/\s+$/, "");
      events.push(errorEvent(diagnosticLine(block, lastLine), firstNonEmptyLine(detail), detail));
    }
  };

  let currentLine = 0;
  let cursor = 0;
  LINE_MARKER.lastIndex = 0;
  let marker: RegExpExecArray | null;
  while ((marker = LINE_MARKER.exec(output))) {
    const line = Math.max(1, Number.parseInt(marker[1], 10) || 1);
    // Tick markers are emitted after their statement, so pending output before
    // this marker belongs to the statement on the marker's line.
    processSegment(output.slice(cursor, marker.index), line - 1);
    currentLine = line - 1;
    cursor = marker.index + marker[0].length;
  }
  processSegment(output.slice(cursor), currentLine);

  const stderr = stripAnsi(result.stderr).replace(/\s+$/, "");
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;
  const hasDiagnostic = events.some((event) => event.kind === "error");
  if (stderr.length > 0) {
    const exitEvent = exitErrorEvent(stderr, hasDiagnostic ? 0 : exitCode);
    if (exitEvent) events.push(exitEvent);
  } else if (!hasDiagnostic && exitCode !== 0) {
    const exitEvent = exitErrorEvent("", exitCode);
    if (exitEvent) events.push(exitEvent);
  }

  return limitEvents(events);
}
