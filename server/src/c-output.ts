/**
 * Turns C/C++ program output and compiler diagnostics into EasyLog events.
 *
 * Instrumented C/C++ programs print sentinel records to stdout (`\x1eL<line>`
 * before statements and `\x1eV<line>\t...` after probed statements). Plain
 * stdout between sentinels is console output; its line attribution comes from
 * the most recent statement marker. The same parser serves the native
 * compiler transport and the Clang WASM worker.
 */

import type { CLanguage } from "./c-runtime-script";
import { EventLimiter, singleLinePreview } from "./event-limiter";
import type { RunnerEvent } from "./event-limiter";

export interface ProgramOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal?: NodeJS.Signals | null;
  language?: CLanguage;
}

const RECORD_PREFIX = "\x1e";
const DIAGNOSTIC = /^(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function unescapeField(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length) {
      const next = text[index + 1];
      index += 1;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "\\") out += "\\";
      else out += next;
    } else {
      out += char;
    }
  }
  return out;
}

function limit(events: RunnerEvent[]): RunnerEvent[] {
  const limiter = new EventLimiter();
  const output: RunnerEvent[] = [];
  for (const event of events) output.push(...limiter.process(event));
  return output;
}

function errorEvent(line: number, preview: string, text: string): RunnerEvent {
  return {
    kind: "error",
    line,
    column: 0,
    endLine: line,
    endColumn: 1_000_000,
    preview: singleLinePreview(preview),
    text,
  };
}

function stderrEvent(stderr: string, line: number): RunnerEvent | null {
  const text = stderr.replace(/\s+$/, "");
  if (!text.trim()) return null;
  const firstLine = text.split(/\r?\n/).find((candidate) => candidate.trim()) ?? text;
  return errorEvent(line, firstLine, text);
}

/**
 * Convert stdout sentinels and plain output into events. Plain stderr and a
 * non-zero exit status become error events attributed to the last executed
 * statement.
 */
export function programEvents(output: ProgramOutput): RunnerEvent[] {
  const language: CLanguage = output.language === "cpp" ? "cpp" : "c";
  const events: RunnerEvent[] = [];
  let currentLine = 0;
  let pending = "";

  const emitLogLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, "");
    if (line.length === 0) return;
    events.push({
      kind: "log",
      line: currentLine,
      column: 0,
      method: "log",
      preview: singleLinePreview(line),
      text: line,
      textLanguage: "text",
    });
  };

  const consumeRaw = (chunk: string) => {
    if (!chunk) return;
    pending += chunk;
    for (;;) {
      const newline = pending.indexOf("\n");
      if (newline === -1) return;
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      emitLogLine(line);
    }
  };

  const flushPending = () => {
    if (pending.length === 0) return;
    const line = pending;
    pending = "";
    emitLogLine(line);
  };

  const handleRecord = (record: string) => {
    if (record.startsWith("L")) {
      const value = Number.parseInt(record.slice(1), 10);
      if (Number.isFinite(value) && value >= 1) currentLine = value - 1;
      return;
    }
    if (record.startsWith("V")) {
      const fields = record.slice(1).split("\t");
      const rawLine = Number.parseInt(fields[0] ?? "", 10);
      if (!Number.isFinite(rawLine) || rawLine < 1) return;
      const name = unescapeField(fields[1] ?? "");
      const compact = unescapeField(fields[2] ?? "");
      const detail = unescapeField(fields[3] ?? "");
      const preview = name ? `${name} = ${compact}` : compact;
      events.push({
        kind: "value",
        line: rawLine - 1,
        column: 0,
        ...(name ? { name } : {}),
        preview: singleLinePreview(preview),
        text: detail,
        textLanguage: language,
      });
    }
  };

  let offset = 0;
  const stdout = output.stdout;
  for (;;) {
    const marker = stdout.indexOf(RECORD_PREFIX, offset);
    if (marker === -1) {
      consumeRaw(stdout.slice(offset));
      break;
    }
    consumeRaw(stdout.slice(offset, marker));
    flushPending();
    const newline = stdout.indexOf("\n", marker + 1);
    const record = stdout.slice(marker + 1, newline === -1 ? stdout.length : newline);
    offset = newline === -1 ? stdout.length : newline + 1;
    handleRecord(record.replace(/\r$/, ""));
  }
  flushPending();

  const stderr = stderrEvent(output.stderr, currentLine);
  if (stderr) events.push(stderr);

  if (output.signal) {
    events.push(
      errorEvent(
        currentLine,
        `Program terminated by signal ${output.signal}`,
        `The program was terminated by signal ${output.signal} (for example, a crash or segmentation fault).`,
      ),
    );
  } else if (output.exitCode !== null && output.exitCode !== 0) {
    events.push(
      errorEvent(
        currentLine,
        `Program exited with code ${output.exitCode}`,
        `The program finished with exit code ${output.exitCode}.`,
      ),
    );
  }

  return limit(events);
}

/**
 * Remove injected `__easylog_line(...)` / `__easylog_probe(...)` calls from a
 * compiler's quoted source line so diagnostics show the user's own code.
 */
function stripInstrumentation(line: string): string {
  if (!line.includes("__easylog_")) return line;
  let output = "";
  let index = 0;
  while (index < line.length) {
    const start = line.indexOf("__easylog_", index);
    if (start === -1) return output + line.slice(index);
    const open = line.indexOf("(", start);
    const name = open === -1 ? "" : line.slice(start, open);
    if (name !== "__easylog_line" && name !== "__easylog_probe" && name !== "__easylog_probe_array" && name !== "__easylog_probe_ptr") {
      output += line.slice(index, open === -1 ? start + 10 : open);
      index = open === -1 ? start + 10 : open;
      continue;
    }
    output += line.slice(index, start);
    let depth = 0;
    let cursor = open;
    let quote = "";
    for (; cursor < line.length; cursor += 1) {
      const char = line[cursor];
      if (quote) {
        if (char === "\\") cursor += 1;
        else if (char === quote) quote = "";
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
      } else if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        depth -= 1;
        if (depth === 0) {
          cursor += 1;
          break;
        }
      }
    }
    let after = cursor;
    while (line[after] === " ") after += 1;
    if (line[after] === ";") after += 1;
    while (line[after] === " ") after += 1;
    index = after;
  }
  return output;
}

/** Convert compiler diagnostics (Clang text) into error events. */
export function compileErrorEvents(input: readonly string[] | string): RunnerEvent[] {
  const rawText = Array.isArray(input) ? input.join("\n") : String(input ?? "");
  const text = rawText.replace(ANSI, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");

  interface Group {
    line: number;
    message: string;
    lines: string[];
  }
  const groups: Group[] = [];
  let current: Group | null = null;
  const flush = () => {
    if (current) groups.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.replace(/\s+$/, "");
    const line = trimmed.includes("|") ? stripInstrumentation(trimmed) : trimmed;
    const match = DIAGNOSTIC.exec(line);
    if (match) {
      flush();
      const severity = match[4];
      if (severity === "error" || severity === "fatal error") {
        current = {
          line: Math.max(1, Number.parseInt(match[2], 10) || 1),
          message: match[5],
          lines: [line],
        };
      }
      continue;
    }
    if (current) {
      if (/^\d+ errors? generated\.?$/.test(line) || /^Error: process exited with code/.test(line)) {
        flush();
        continue;
      }
      current.lines.push(line);
    }
  }
  flush();

  if (groups.length === 0) {
    const fallbackText = text.trim() || "The compiler did not produce any diagnostics.";
    return limit([errorEvent(0, "Compilation failed", fallbackText)]);
  }

  return limit(
    groups.map((group) =>
      errorEvent(
        group.line - 1,
        `error: ${group.message}`,
        group.lines.join("\n").replace(/\s+$/, ""),
      ),
    ),
  );
}
