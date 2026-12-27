/**
 * Turns Yaegi (`@browserrun/go`) output into EasyLog events.
 *
 * Yaegi reports the first compile error on stderr as
 * `run: /w/main.go:LINE:COL: message`. Runtime panics start with
 * `/w/main.go:LINE:COL: panic: main.main(...)`, followed by `run: <message>`
 * and a long Yaegi interpreter stack that is noise for the user. `os.Exit` is
 * implemented by panicking too (`run: os.Exit(3)`), so it is folded back into
 * a clean exit status. A file without `func main()` exits 0 silently, which is
 * reported as the error the real Go toolchain would print.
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

export interface GoResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  trap?: string | null;
  source?: string;
}

const FILE_DIAGNOSTIC = /^(?:run:\s*)?\/w\/main\.go:(\d+):(\d+):\s*(.*)$/;
const PANIC_PREFIX = /^panic:/;
const RUN_PREFIX = /^run:\s*/;

export function goEvents(result: GoResult): RunnerEvent[] {
  const events: RunnerEvent[] = markedLogEvents(result.stdout);
  const stderr = stripAnsi(result.stderr).replace(/\s+$/, "");
  const lines = stderr.length > 0 ? stderr.split("\n") : [];
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;
  let handled = false;

  for (let index = 0; index < lines.length; index += 1) {
    const diag = FILE_DIAGNOSTIC.exec(lines[index]);
    if (!diag) continue;
    const sourceLine = Math.max(1, Number.parseInt(diag[1], 10) || 1);
    const column = Math.max(1, Number.parseInt(diag[2], 10) || 1);
    const message = diag[3];

    if (PANIC_PREFIX.test(message)) {
      const runLine = lines.slice(index + 1).find((line) => RUN_PREFIX.test(line)) ?? "";
      const panicText = runLine.replace(RUN_PREFIX, "") || message.replace(PANIC_PREFIX, "").trim();
      const exitMatch = /^os\.Exit\((-?\d+)\)$/.exec(panicText);
      if (exitMatch) {
        const code = Number.parseInt(exitMatch[1], 10);
        if (code !== 0) {
          events.push(
            errorEvent(
              sourceLine - 1,
              `Program exited with code ${code}`,
              `The Go program called os.Exit(${code}).`,
              column - 1,
            ),
          );
        }
      } else {
        events.push(
          errorEvent(
            sourceLine - 1,
            `panic: ${panicText}`,
            `panic: ${panicText}\n    at main.go:${sourceLine}:${column}`,
            column - 1,
          ),
        );
      }
      handled = true;
      break;
    }

    events.push(
      errorEvent(sourceLine - 1, message, `main.go:${sourceLine}:${column}: ${message}`, column - 1),
    );
    handled = true;
    break;
  }

  if (!handled) {
    const genericRun = lines.find((line) => RUN_PREFIX.test(line));
    if (genericRun) {
      const message = genericRun.replace(RUN_PREFIX, "");
      events.push(errorEvent(0, message, stderr.trim()));
      handled = true;
    }
  }

  if (!handled) {
    if (result.trap) {
      events.push(
        errorEvent(
          0,
          `Go runtime error: ${firstNonEmptyLine(String(result.trap))}`,
          stderr.trim() || String(result.trap),
        ),
      );
    } else {
      const exitEvent = exitErrorEvent(stderr, exitCode);
      if (exitEvent) events.push(exitEvent);
    }
  }

  if (!handled && exitCode === 0 && stderr.length === 0 && !hasMain(result.source)) {
    events.push(
      errorEvent(
        0,
        "function main is undeclared in the main package",
        "Go programs run with `package main` and `func main()`. Add a `func main()` entry point.",
      ),
    );
  }

  return limitEvents(events);
}

/** True when the source declares a `func main(...)`. */
export function hasMain(source: unknown): boolean {
  if (typeof source !== "string" || source.length === 0) return true;
  return /\bfunc\s+main\s*\(/.test(source);
}
