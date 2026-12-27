/**
 * Source instrumentation for the Bash runtime.
 *
 * A three-line prelude duplicates stdout on file descriptor 9, enables
 * function tracing (`set -T`), and installs an inline DEBUG trap. Before every
 * command the trap writes `\x1eL<user line>` to descriptor 9; because
 * descriptor 9 points at the original stdout it bypasses command-substitution
 * capture, and ignoring subshells (`BASH_SUBSHELL != 0`) keeps pipeline and
 * subshell internals from overriding the top-level line attribution. The trap
 * stays inline so the interpreter's `bash: line N:` diagnostics keep counting
 * the prelude lines, which the parser subtracts with `BASH_PRELUDE_LINES`.
 */

/** Number of lines prepended to user scripts by `instrumentBash`. */
export const BASH_PRELUDE_LINES = 3;

export const BASH_PRELUDE = [
  "exec 9>&1",
  "set -T",
  `trap 'if [ "$BASH_SUBSHELL" = "0" ]; then builtin printf "\\\\036L%s\\\\n" "$((LINENO - ${BASH_PRELUDE_LINES}))" >&9; fi' DEBUG`,
  "",
].join("\n");

export function instrumentBash(source: string): string {
  return BASH_PRELUDE + source;
}
