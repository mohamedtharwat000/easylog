/**
 * Source instrumentation for the Swift runtime.
 *
 * Swift has no runtime hook for `print`, so each `print(...)` call is wrapped
 * in an immediately invoked closure on the same line:
 *
 *   ({ print("\u{1e}L3"); print("hello") })()
 *
 * The first statement emits the `\x1eL<line>` marker and the original call is
 * preserved verbatim, including separators and terminators. The wrapper adds
 * no newlines, so compiler diagnostics keep their lines and code frames.
 */

import { applyEdits, blankSpan, lineNumberAt } from "./console-instrument";
import type { TextEdit } from "./console-instrument";

/** Skip a Swift string starting at the opening quote; returns index after it. */
function skipSwiftString(source: string, start: number): number {
  const multiline = source.startsWith('"""', start);
  let index = start + (multiline ? 3 : 1);
  while (index < source.length) {
    if (source[index] === "\\") {
      if (source[index + 1] === "(") {
        index = skipSwiftInterpolation(source, index + 2);
        continue;
      }
      index += 2;
      continue;
    }
    if (multiline) {
      if (source.startsWith('"""', index)) return index + 3;
      index += 1;
      continue;
    }
    if (source[index] === '"') return index + 1;
    if (source[index] === "\n") return index;
    index += 1;
  }
  return source.length;
}

/** Skip the code inside `\(` ... `)` starting after `(`, respecting nesting. */
function skipSwiftInterpolation(source: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < source.length && depth > 0) {
    const char = source[index];
    if (char === '"') {
      index = skipSwiftString(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2;
      let commentDepth = 1;
      while (index < source.length && commentDepth > 0) {
        if (source[index] === "/" && source[index + 1] === "*") {
          commentDepth += 1;
          index += 2;
        } else if (source[index] === "*" && source[index + 1] === "/") {
          commentDepth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return index;
}

function maskSwift(source: string): string {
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
      index = skipSwiftString(source, index);
      blankSpan(masked, start, index);
      continue;
    }
    index += 1;
  }
  return masked.join("");
}

function findMatchingParen(masked: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const CALL = /(?:\bSwift[ \t]*\.[ \t]*)?\bprint[ \t]*\(/g;

export function instrumentSwift(source: string): string {
  const masked = maskSwift(source);
  const edits: TextEdit[] = [];
  CALL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CALL.exec(masked))) {
    const qualified = /^Swift/.test(match[0]);
    const before = match.index > 0 ? masked[match.index - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(before)) continue;
    if (!qualified) {
      const prefix = masked.slice(Math.max(0, match.index - 32), match.index);
      if (/(?:^|[^A-Za-z0-9_$])func[ \t]+$/.test(prefix)) continue;
    }
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(masked, openIndex);
    if (closeIndex === -1) continue;
    const line = lineNumberAt(source, match.index);
    const callText = source.slice(match.index, closeIndex + 1);
    edits.push({
      start: match.index,
      end: closeIndex + 1,
      text: `({ print("\\u{1e}L${line}"); ${callText} })()`,
    });
  }
  return applyEdits(source, edits);
}
