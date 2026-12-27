/**
 * Source instrumentation for the Go runtime.
 *
 * Yaegi runs `main.go` with Go's `fmt` print functions. Calls to the imported
 * `fmt` package (`fmt.Println`, `fmt.Print`, `fmt.Printf`) are rewritten to
 * helper functions that print a `\x1eL<line>` marker before delegating to the
 * same `fmt` function. The helpers are appended after the user's code, so
 * line numbers for diagnostics and panics are unchanged. When `fmt` is
 * imported under an alias, that alias is used for both matching and helpers.
 */

import { applyEdits, blankSpan, lineNumberAt } from "./console-instrument";
import type { TextEdit } from "./console-instrument";

function maskGo(source: string, maskStrings: boolean): string {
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
    if (char === "`") {
      const start = index;
      index += 1;
      while (index < source.length && source[index] !== "`") index += 1;
      index = Math.min(source.length, index + 1);
      if (maskStrings) blankSpan(masked, start, index);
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
      if (maskStrings) blankSpan(masked, start, index);
      continue;
    }
    index += 1;
  }
  return masked.join("");
}

/** The local name under which `fmt` is imported, or null when unusable. */
function fmtPrefix(source: string): string | null {
  const code = maskGo(source, false);
  const single = /\bimport[ \t]+(?:([A-Za-z_][A-Za-z0-9_]*)[ \t]+)?"fmt"/.exec(code);
  if (single) {
    const alias = single[1] ?? "fmt";
    return alias === "_" || alias === "." ? null : alias;
  }
  const blocks = /\bimport[ \t]*\(([\s\S]*?)\)/g;
  let block: RegExpExecArray | null;
  while ((block = blocks.exec(code))) {
    const spec = /(?:^|\n)[ \t]*(?:([A-Za-z_][A-Za-z0-9_]*)[ \t]+)?"fmt"[ \t]*(?:\n|$)/.exec(
      block[1],
    );
    if (!spec) continue;
    const alias = spec[1] ?? "fmt";
    return alias === "_" || alias === "." ? null : alias;
  }
  return null;
}

function helperName(name: string): string {
  return `__easylog_${name.toLowerCase()}`;
}

function helperBlock(prefix: string): string {
  const call = (name: string) => `${prefix}.${name}`;
  return `
func __easylog_mark(line int) { ${call("Printf")}("\\x1eL%d\\n", line) }
func __easylog_println(line int, a ...interface{}) { __easylog_mark(line); ${call("Println")}(a...) }
func __easylog_print(line int, a ...interface{}) { __easylog_mark(line); ${call("Print")}(a...) }
func __easylog_printf(line int, format string, a ...interface{}) { __easylog_mark(line); ${call("Printf")}(format, a...) }
`;
}

export function instrumentGo(source: string): string {
  const prefix = fmtPrefix(source);
  if (!prefix) return source;
  const masked = maskGo(source, true);
  const pattern = new RegExp(
    `\\b${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*\\.[ \\t]*(Println|Print|Printf)[ \\t]*\\(`,
    "g",
  );
  const edits: TextEdit[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked))) {
    const before = match.index > 0 ? masked[match.index - 1] : "";
    if (/[A-Za-z0-9_$.]/.test(before)) continue;
    const name = match[1];
    const openParen = match.index + match[0].length - 1;
    let next = openParen + 1;
    while (next < source.length && /\s/.test(source[next])) next += 1;
    const line = lineNumberAt(source, match.index);
    const empty = source[next] === ")";
    if (empty) {
      edits.push({
        start: match.index,
        end: next + 1,
        text: `${helperName(name)}(${line})`,
      });
    } else {
      edits.push({
        start: match.index,
        end: openParen + 1,
        text: `${helperName(name)}(${line}, `,
      });
    }
  }
  if (edits.length === 0) return source;
  const body = applyEdits(source, edits);
  return body + (body.endsWith("\n") ? "" : "\n") + helperBlock(prefix);
}
