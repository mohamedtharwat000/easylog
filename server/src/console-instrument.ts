/**
 * Small helpers shared by the console-only source instrumenters.
 *
 * Each instrumenter rewrites print calls on their original line into marker
 * calls that emit `\x1eL<line>` records before the printed text. Rewrites never
 * add or remove source lines, so compiler diagnostics keep pointing at the
 * user's own lines. Where a prelude must be added (Bash, PHP, Kotlin helpers)
 * the backend records the line offset or appends helpers after user code.
 */

import { LINE_MARKER_PREFIX } from "./console-events";

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** Apply non-overlapping edits; an outer edit wins over edits nested inside it. */
export function applyEdits(source: string, edits: readonly TextEdit[]): string {
  if (edits.length === 0) return source;
  const ordered = [...edits].sort((a, b) => a.start - b.start || b.end - a.end);
  let output = "";
  let cursor = 0;
  for (const edit of ordered) {
    if (edit.start < cursor) continue;
    output += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return output + source.slice(cursor);
}

/** 1-based line number for a source offset. */
export function lineNumberAt(source: string, offset: number): number {
  let line = 1;
  const end = Math.min(Math.max(0, offset), source.length);
  for (let index = 0; index < end; index += 1) {
    if (source.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

/** Replace a span in a mutable mask copy with spaces, keeping line breaks. */
export function blankSpan(chars: string[], start: number, end: number): void {
  const last = Math.min(chars.length, end);
  for (let index = Math.max(0, start); index < last; index += 1) {
    if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
  }
}

/** Build the marker expression used inside generated source. */
export function markerLiteral(line: number): string {
  return `${LINE_MARKER_PREFIX}${line}`;
}
