/**
 * Turns `@live-codes/swift-wasm` results into EasyLog events.
 *
 * Compile failures arrive as structured `diagnostics[]` (1-based line and
 * column) plus the raw compiler text, which contains the code frame. A
 * runtime trap (fatalError, failed precondition, force-unwrapped nil,
 * out-of-bounds access) arrives as a separate worker `error` message instead
 * of a result.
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

export interface SwiftDiagnostic {
  file?: string;
  line?: number;
  column?: number;
  severity?: string;
  message?: string;
}

export interface SwiftResult {
  ok?: boolean;
  output?: string;
  error?: string;
  exitCode?: number | null;
  diagnostics?: SwiftDiagnostic[];
}

interface RawDiagnostic {
  line: number;
  column: number;
  severity: string;
  message: string;
  detail: string;
}

const RAW_HEADER = /^(?:\/build\/)?main\.swift:(\d+):(\d+):\s*(fatal error|error|warning|note):\s*(.*)$/;

function parseRawDiagnostics(raw: string): RawDiagnostic[] {
  const blocks: RawDiagnostic[] = [];
  let current: { line: number; column: number; severity: string; message: string; lines: string[] } | null =
    null;
  for (const line of stripAnsi(raw).split("\n")) {
    const match = RAW_HEADER.exec(line);
    if (match) {
      if (current) blocks.push({ ...current, detail: current.lines.join("\n").replace(/\s+$/, "") });
      current = {
        line: Number.parseInt(match[1], 10),
        column: Number.parseInt(match[2], 10),
        severity: match[3],
        message: match[4],
        lines: [line],
      };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) blocks.push({ ...current, detail: current.lines.join("\n").replace(/\s+$/, "") });
  return blocks.filter((block) => block.severity === "error" || block.severity === "fatal error");
}

function isCompileError(diagnostic: SwiftDiagnostic): boolean {
  const severity = String(diagnostic.severity || "error").toLowerCase();
  return severity === "error" || severity === "fatal error";
}

export function swiftEvents(result: SwiftResult): RunnerEvent[] {
  const events: RunnerEvent[] = markedLogEvents(result.output);
  const raw = stripAnsi(result.error).replace(/\s+$/, "");
  const rawDiagnostics = parseRawDiagnostics(raw);
  const structured = (Array.isArray(result.diagnostics) ? result.diagnostics : []).filter(
    isCompileError,
  );

  const compileErrors =
    structured.length > 0
      ? structured.map((diagnostic) => {
          const line = Math.max(1, Number(diagnostic.line) || 1);
          const column = Math.max(1, Number(diagnostic.column) || 1);
          const message = String(diagnostic.message ?? "").trim();
          const rawMatch = rawDiagnostics.find(
            (candidate) => candidate.line === line && candidate.column === column,
          );
          return {
            line,
            column,
            message: message || rawMatch?.message || "Compilation failed",
            detail: rawMatch?.detail || `main.swift:${line}:${column}: error: ${message}`,
          };
        })
      : rawDiagnostics.map((diagnostic) => ({
          line: diagnostic.line,
          column: diagnostic.column,
          message: diagnostic.message,
          detail: diagnostic.detail,
        }));

  if (compileErrors.length > 0) {
    for (const diagnostic of compileErrors) {
      events.push(
        errorEvent(
          diagnostic.line - 1,
          `error: ${diagnostic.message}`,
          diagnostic.detail,
          diagnostic.column - 1,
        ),
      );
    }
    return limitEvents(events);
  }

  const exitEvent = exitErrorEvent(
    raw,
    result.exitCode === undefined || result.exitCode === null
      ? result.ok === false
        ? 1
        : result.exitCode
      : result.exitCode,
  );
  if (exitEvent) events.push(exitEvent);
  return limitEvents(events);
}

/** A Swift runtime trap arrives as a worker `error` message, not a result. */
export function swiftTrapEvents(message: unknown): RunnerEvent[] {
  const reason = firstNonEmptyLine(stripAnsi(message).trim()) || "unreachable";
  const detail =
    `The Swift program stopped at runtime (${reason}). This usually means fatalError(), ` +
    "a failed precondition, a force-unwrapped nil, or an out-of-bounds access.";
  return [errorEvent(0, `Swift runtime error: ${reason}`, detail)];
}
