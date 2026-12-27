/**
 * Source instrumentation for the Rust runtime.
 *
 * `println!` and `print!` macro invocations are wrapped on their original line
 * in a block that first prints the `\x1eL<line>` marker and then expands the
 * original invocation verbatim:
 *
 *   { print!("\x1eL3\n"); println!("sum = {total}") }
 *
 * Using standard `print!` means no helper macro needs to be prepended, so
 * outer attributes, snippets wrapped in `fn main`, and all diagnostic line
 * numbers stay exactly as before.
 */

import { applyEdits, blankSpan, lineNumberAt } from "./console-instrument";
import type { TextEdit } from "./console-instrument";

function maskRust(source: string): string {
  const masked = source.split("");
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      const start = index;
      index += 2;
      while (index < source.length && source[index] !== "\n") index += 1;
      blankSpan(masked, start, index);
      continue;
    }
    if (char === "/" && next === "*") {
      const start = index;
      index += 2;
      let depth = 1;
      while (index < source.length && depth > 0) {
        if (source[index] === "/" && source[index + 1] === "*") {
          depth += 1;
          index += 2;
        } else if (source[index] === "*" && source[index + 1] === "/") {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      blankSpan(masked, start, index);
      continue;
    }
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      blankSpan(masked, start, index);
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = index;
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      const ident = source.slice(start, end);
      if (ident === "r" || ident === "br" || ident === "cr") {
        let cursor = end;
        let hashes = 0;
        while (source[cursor] === "#") {
          hashes += 1;
          cursor += 1;
        }
        if (source[cursor] === '"') {
          const closing = `"${"#".repeat(hashes)}`;
          const found = source.indexOf(closing, cursor + 1);
          const rawEnd = found === -1 ? source.length : found + closing.length;
          blankSpan(masked, start, rawEnd);
          index = rawEnd;
          continue;
        }
      }
      index = end;
      continue;
    }
    if (char === "'") {
      // A character literal (`'a'`, `'\n'`, `'\u{1F600}'`) vs. a lifetime.
      const start = index;
      if (next === "\\") {
        let cursor = index + 2;
        let steps = 0;
        while (cursor < source.length && source[cursor] !== "'" && source[cursor] !== "\n" && steps < 16) {
          cursor += 1;
          steps += 1;
        }
        if (source[cursor] === "'") {
          blankSpan(masked, start, cursor + 1);
          index = cursor + 1;
          continue;
        }
      } else {
        const codePoint = source.codePointAt(index + 1);
        if (codePoint !== undefined) {
          const width = codePoint > 0xffff ? 2 : 1;
          if (source[index + 1 + width] === "'") {
            blankSpan(masked, start, index + 2 + width);
            index = index + 2 + width;
            continue;
          }
        }
      }
      index += 1;
      continue;
    }
    index += 1;
  }
  return masked.join("");
}

function matchingDelimiter(open: string): string {
  if (open === "(") return ")";
  if (open === "[") return "]";
  return "}";
}

function findMatching(masked: string, openIndex: number, open: string): number {
  const close = matchingDelimiter(open);
  let depth = 0;
  for (let index = openIndex; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const MACRO = /(?:\b(?:std|core)[ \t]*::[ \t]*)?\b(println|print)[ \t]*![ \t]*([(\[{])/g;

export function instrumentRust(source: string): string {
  const masked = maskRust(source);
  const edits: TextEdit[] = [];
  MACRO.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MACRO.exec(masked))) {
    const before = match.index > 0 ? masked[match.index - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(before)) continue;
    if (before === ":") continue;
    const open = match[2];
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatching(masked, openIndex, open);
    if (closeIndex === -1) continue;
    const line = lineNumberAt(source, match.index);
    const invocation = source.slice(match.index, closeIndex + 1);
    edits.push({
      start: match.index,
      end: closeIndex + 1,
      text: `{ print!("\\x1eL${line}\\n"); ${invocation} }`,
    });
  }
  return applyEdits(source, edits);
}
