/**
 * Source instrumentation for the Kotlin runtime.
 *
 * `println(...)`, `print(...)`, and `System.out.print*` calls are rewritten to
 * `__easylog_*` helper calls that carry the call's source line as an extra
 * first argument. Small helper functions are appended after the user's code,
 * so user line numbers for compiler diagnostics stay untouched.
 */

import { applyEdits, blankSpan, lineNumberAt } from "./console-instrument";
import type { TextEdit } from "./console-instrument";

/** Skip `${ ... }` starting at the `{`; returns index after the closing `}`. */
function skipKotlinTemplate(source: string, start: number): number {
  let depth = 1;
  let index = start + 1;
  while (index < source.length && depth > 0) {
    const char = source[index];
    if (char === '"' && source.startsWith('"""', index)) {
      index = skipKotlinRawString(source, index);
      continue;
    }
    if (char === '"') {
      index = skipKotlinString(source, index);
      continue;
    }
    if (char === "'") {
      index = skipKotlinChar(source, index);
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
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return index;
}

function skipKotlinRawString(source: string, start: number): number {
  let index = start + 3;
  while (index < source.length) {
    if (source[index] === "$" && source[index + 1] === "{") {
      index = skipKotlinTemplate(source, index + 1);
      continue;
    }
    if (source.startsWith('"""', index)) return index + 3;
    index += 1;
  }
  return source.length;
}

function skipKotlinString(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "$" && source[index + 1] === "{") {
      index = skipKotlinTemplate(source, index + 1);
      continue;
    }
    if (char === '"') return index + 1;
    if (char === "\n") return index;
    index += 1;
  }
  return source.length;
}

function skipKotlinChar(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === "\\") {
      index += 2;
      continue;
    }
    if (source[index] === "'") return index + 1;
    if (source[index] === "\n") return index;
    index += 1;
  }
  return source.length;
}

function maskKotlin(source: string): string {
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
    if (char === '"' && source.startsWith('"""', index)) {
      const start = index;
      index = skipKotlinRawString(source, index);
      blankSpan(masked, start, index);
      continue;
    }
    if (char === '"') {
      const start = index;
      index = skipKotlinString(source, index);
      blankSpan(masked, start, index);
      continue;
    }
    if (char === "'") {
      const start = index;
      index = skipKotlinChar(source, index);
      blankSpan(masked, start, index);
      continue;
    }
    index += 1;
  }
  return masked.join("");
}

const HELPER_BLOCK = `
fun __easylog_mark(line: Int) { kotlin.io.print("\\u001eL" + line + "\\n") }
fun __easylog_println(line: Int, message: Any?) { __easylog_mark(line); kotlin.io.println(message) }
fun __easylog_println(line: Int) { __easylog_mark(line); kotlin.io.println() }
fun __easylog_print(line: Int, message: Any?) { __easylog_mark(line); kotlin.io.print(message) }
`;

const CALL = /\b(?:System[ \t]*\.[ \t]*out[ \t]*\.[ \t]*)?(println|print)[ \t]*\(/g;

export function instrumentKotlin(source: string): string {
  const masked = maskKotlin(source);
  const edits: TextEdit[] = [];
  CALL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CALL.exec(masked))) {
    const qualified = /^System/.test(match[0]);
    const before = match.index > 0 ? masked[match.index - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(before)) continue;
    if (!qualified) {
      if (before === ":") continue;
      const prefix = masked.slice(Math.max(0, match.index - 32), match.index);
      if (/(?:^|[^A-Za-z0-9_$])fun[ \t]+$/.test(prefix)) continue;
    }
    const name = match[1];
    const openParen = match.index + match[0].length - 1;
    let next = openParen + 1;
    while (next < source.length && /\s/.test(source[next])) next += 1;
    const empty = source[next] === ")";
    const line = lineNumberAt(source, match.index);
    const helper = name === "println" ? "__easylog_println" : "__easylog_print";
    if (empty) {
      edits.push({
        start: match.index,
        end: next + 1,
        text: `${helper}(${line})`,
      });
    } else {
      edits.push({
        start: match.index,
        end: openParen + 1,
        text: `${helper}(${line}, `,
      });
    }
  }
  if (edits.length === 0) return source;
  const body = applyEdits(source, edits);
  return body + (body.endsWith("\n") ? "" : "\n") + HELPER_BLOCK;
}
