/**
 * Turns `@live-codes/java-wasm` results into EasyLog events.
 *
 * `javac` diagnostics arrive as structured entries with 1-based line numbers;
 * runtime failures arrive either as plain stderr (TeaVM traps such as an
 * out-of-bounds access) or as a JavaScript `error` message whose first line is
 * the useful part and whose remainder is a TeaVM/JS stack trace.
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

export interface JavaDiagnostic {
  type?: string;
  severity?: string;
  fileName?: string;
  lineNumber?: number;
  columnNumber?: number;
  message?: string;
}

export interface JavaResult {
  ok?: boolean;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
  diagnostics?: JavaDiagnostic[];
}

function isCompileError(diagnostic: JavaDiagnostic): boolean {
  const severity = String(diagnostic.severity || "error").toLowerCase();
  return severity === "error" || severity === "fatal error";
}

export function javaEvents(result: JavaResult): RunnerEvent[] {
  const events: RunnerEvent[] = markedLogEvents(result.stdout);
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
  const compileErrors = diagnostics.filter(isCompileError);

  if (compileErrors.length > 0 && result.ok !== true) {
    for (const diagnostic of compileErrors) {
      const message = stripAnsi(diagnostic.message).trim();
      const line = Math.max(1, Number(diagnostic.lineNumber) || 1) - 1;
      const column = Math.max(0, (Number(diagnostic.columnNumber) || 1) - 1);
      events.push(
        errorEvent(line, `error: ${firstNonEmptyLine(message)}`, message || "Compilation failed", column),
      );
    }
    return limitEvents(events);
  }

  const runtimeError = stripAnsi(result.error).trim();
  if (runtimeError) {
    const firstLine = firstNonEmptyLine(runtimeError);
    events.push(errorEvent(0, firstLine, firstLine));
    return limitEvents(events);
  }

  const exitEvent = exitErrorEvent(
    result.stderr,
    result.exitCode === undefined || result.exitCode === null
      ? result.ok === false
        ? 1
        : result.exitCode
      : result.exitCode,
  );
  if (exitEvent) events.push(exitEvent);
  return limitEvents(events);
}
