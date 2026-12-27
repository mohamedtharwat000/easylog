/**
 * Source instrumentation for the Java runtime.
 *
 * `@live-codes/java-wasm` prints only through `System.out`. Each
 * `System.out.print*` call is rewritten in place to a helper call that first
 * writes a `\x1eL<line>` marker and then performs the original print. Rewrites
 * stay on the same source line so javac diagnostics keep their line numbers.
 * A package-private helper class is appended after the user's source, leaving
 * the user's line count untouched.
 */

import { applyEdits, blankSpan, lineNumberAt } from "./console-instrument";
import type { TextEdit } from "./console-instrument";

function maskJava(source: string): string {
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
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        index += 1;
      }
      index = Math.min(source.length, index + 2);
      blankSpan(masked, start, index);
      continue;
    }
    if (char === '"' && source.startsWith('"""', index)) {
      const start = index;
      index += 3;
      while (index < source.length && !source.startsWith('"""', index)) {
        if (source[index] === "\\") index += 2;
        else index += 1;
      }
      index = Math.min(source.length, index + 3);
      blankSpan(masked, start, index);
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      const start = index;
      index += 1;
      while (index < source.length) {
        const current = source[index];
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        if (current === "\n") break;
        index += 1;
      }
      blankSpan(masked, start, index);
      continue;
    }
    index += 1;
  }
  return masked.join("");
}

const HELPER_CLASS = `
final class __EasyLog {
    private __EasyLog() {}
    private static void mark(int line) {
        System.out.print("\\u001eL" + line + "\\n");
    }
    static void println(int line) { mark(line); System.out.println(); }
    static void println(int line, Object value) { mark(line); System.out.println(value); }
    static void println(int line, char[] value) { mark(line); System.out.println(value); }
    static void print(int line, Object value) { mark(line); System.out.print(value); }
    static void print(int line, char[] value) { mark(line); System.out.print(value); }
    static void printf(int line, String format, Object... args) { mark(line); System.out.printf(format, args); }
    static void printf(int line, java.util.Locale locale, String format, Object... args) { mark(line); System.out.printf(locale, format, args); }
    static void format(int line, String format, Object... args) { mark(line); System.out.format(format, args); }
    static void format(int line, java.util.Locale locale, String format, Object... args) { mark(line); System.out.format(locale, format, args); }
}
`;

const CALL = /\bSystem[ \t]*\.[ \t]*out[ \t]*\.[ \t]*(println|print|printf|format)[ \t]*\(/g;

export function instrumentJava(source: string): string {
  const masked = maskJava(source);
  const edits: TextEdit[] = [];
  CALL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CALL.exec(masked))) {
    const before = match.index > 0 ? masked[match.index - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(before)) continue;
    const name = match[1];
    const openParen = match.index + match[0].length - 1;
    let next = openParen + 1;
    while (next < source.length && /\s/.test(source[next])) next += 1;
    const empty = source[next] === ")";
    const line = lineNumberAt(source, match.index);
    if (empty) {
      edits.push({
        start: match.index,
        end: next + 1,
        text: `__EasyLog.${name}(${line})`,
      });
    } else {
      edits.push({
        start: match.index,
        end: openParen + 1,
        text: `__EasyLog.${name}(${line}, `,
      });
    }
  }
  if (edits.length === 0) return source;
  const body = applyEdits(source, edits);
  return body + (body.endsWith("\n") ? "" : "\n") + HELPER_CLASS;
}
