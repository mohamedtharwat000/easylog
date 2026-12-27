/**
 * Turns `@everruns/bashkit-wasm` results into EasyLog events.
 *
 * Parser errors reject `execute()` with `parse error at line L, column C: ...`.
 * Errors found while running (and some later syntax errors) appear on stderr
 * as `bash: line L: message`, and `set -e` can exit non-zero with no stderr at
 * all. stdout becomes logs on line 0, `bash: line N:` messages become errors on
 * their source line, and any remaining stderr or non-zero exit becomes an error
 * event.
 */

import {
  errorEvent,
  exitErrorEvent,
  firstNonEmptyLine,
  lastSourceLine,
  limitEvents,
  logEvents,
  stripAnsi,
} from "./console-events";
import type { RunnerEvent } from "./event-limiter";

export interface BashResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  /** Error message thrown by `execute()` (parser errors arrive this way). */
  error?: string | null;
  source?: string;
}

const PARSE_ERROR = /^parse error at line (\d+), column (\d+):\s*(.*)$/;
const LINE_MESSAGE = /^bash: line (\d+):\s?(.*)$/;

function clampLine(line: number, lastLine: number): number {
  return Math.max(0, Math.min(line, lastLine));
}

export function bashEvents(result: BashResult): RunnerEvent[] {
  const events: RunnerEvent[] = logEvents(result.stdout);
  // Clamp to the source length only when the source is known.
  const lastLine =
    typeof result.source === "string" && result.source.length > 0
      ? lastSourceLine(result.source)
      : Number.POSITIVE_INFINITY;
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;
  let diagnosed = false;

  const thrown = stripAnsi(result.error).trim();
  if (thrown) {
    const parse = PARSE_ERROR.exec(firstNonEmptyLine(thrown));
    if (parse) {
      const rawLine = Math.max(1, Number.parseInt(parse[1], 10) || 1);
      const rawColumn = Math.max(1, Number.parseInt(parse[2], 10) || 1);
      const message = parse[3] || "syntax error";
      events.push(
        errorEvent(
          clampLine(rawLine - 1, lastLine),
          message,
          `parse error at line ${rawLine}, column ${rawColumn}: ${message}`,
          rawColumn - 1,
        ),
      );
    } else {
      events.push(errorEvent(0, firstNonEmptyLine(thrown), thrown));
    }
    diagnosed = true;
  }

  const stderr = stripAnsi(result.stderr).replace(/\s+$/, "");
  const lines = stderr.length > 0 ? stderr.split("\n") : [];
  const groups: Array<{ line: number; messages: string[]; raw: string[] }> = [];
  const other: string[] = [];

  for (const line of lines) {
    const match = LINE_MESSAGE.exec(line);
    if (match) {
      const rawLine = Math.max(1, Number.parseInt(match[1], 10) || 1);
      const target = clampLine(rawLine - 1, lastLine);
      const current = groups[groups.length - 1];
      if (current && current.line === target) {
        current.messages.push(match[2]);
        current.raw.push(line);
      } else {
        groups.push({ line: target, messages: [match[2]], raw: [line] });
      }
      continue;
    }
    if (line.trim().length > 0) other.push(line);
  }

  for (const group of groups) {
    const preview = group.messages.find((message) => message.trim().length > 0) ?? "bash error";
    events.push(errorEvent(group.line, preview, group.raw.join("\n")));
    diagnosed = true;
  }

  if (other.length > 0) {
    const exitEvent = exitErrorEvent(other.join("\n"), exitCode);
    if (exitEvent) events.push(exitEvent);
  } else if (!diagnosed && exitCode !== 0) {
    const exitEvent = exitErrorEvent("", exitCode);
    if (exitEvent) events.push(exitEvent);
  }

  return limitEvents(events);
}
