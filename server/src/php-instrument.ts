/**
 * Source instrumentation for the PHP runtime.
 *
 * PHP has no source-line hook for output, but `declare(ticks=1)` invokes a
 * registered tick function after every tickable statement. The tick function
 * reads the statement's line from `debug_backtrace()` and echoes a
 * `\x1eL<line>` marker, so output produced by a statement appears directly
 * before that statement's marker. The prelude is emitted without any newline
 * and injected on the existing opening-tag line, leaving every user line
 * number unchanged.
 */

/** One-line PHP prelude: enable ticks, register the marker callback. */
export const PHP_PRELUDE =
  'declare(ticks=1);function __easylog_tick(){ $__el_frame=debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS,1); $__el_line=isset($__el_frame[0]["line"])?(int)$__el_frame[0]["line"]:0; echo "\\x1eL".$__el_line."\\n"; }register_tick_function("__easylog_tick");';

/** Skip whitespace and PHP comments starting at `start`; returns the next offset. */
function skipPhpTrivia(source: string, start: number): number {
  let index = start;
  while (index < source.length) {
    const char = source[index];
    if (char === " " || char === "\t" || char === "\r" || char === "\n") {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n" && source[index] !== "?") {
        index += 1;
      }
      continue;
    }
    if (char === "#") {
      index += 1;
      while (index < source.length && source[index] !== "\n" && source[index] !== "?") {
        index += 1;
      }
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        index += 1;
      }
      index = Math.min(source.length, index + 2);
      continue;
    }
    break;
  }
  return index;
}

/**
 * Instrument a source that already has a PHP opening tag (see
 * `preparePhpSource`). Snippets without a tag must be prepared first.
 */
export function instrumentPhpSource(source: string): string {
  const open = /<\?(php|=)/i.exec(source);
  if (!open) return source;
  const tag = open[1].toLowerCase();
  if (tag === "=") {
    // No `<?php` block comes first; add one before the template. The block
    // contains no newlines, so template line numbers stay identical.
    return `<?php ${PHP_PRELUDE} ?>` + source;
  }

  const tagEnd = open.index + open[0].length;
  const triviaEnd = skipPhpTrivia(source, tagEnd);
  const strict = /^declare[ \t]*\([ \t]*strict_types[ \t]*=[ \t]*1[ \t]*\)[ \t]*;/i.exec(
    source.slice(triviaEnd),
  );
  const insertAt = strict ? triviaEnd + strict[0].length : tagEnd;
  // `strict_types` must remain the first statement, so the prelude goes after
  // it; otherwise it goes directly after the opening tag.
  const before = source.slice(0, insertAt);
  const after = source.slice(insertAt);
  return `${before} ${PHP_PRELUDE}${after}`;
}
