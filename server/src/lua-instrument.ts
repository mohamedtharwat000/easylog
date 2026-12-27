/**
 * Source instrumentation for Lua value probes.
 *
 * Lua executes a source file as a sequence of statements without a separate
 * compile API we can hook, so `showValues` is implemented by appending
 * `__easylog_probe(line, name, value)` calls after assignments and by wrapping
 * expression statements. The inserted text never contains a newline, so line
 * numbers in errors and probes stay identical to the user's file.
 *
 * The scanner below understands Lua's statement grammar (blocks, functions,
 * local declarations, assignments, calls, labels) but deliberately treats
 * expressions as token runs; that is enough to find statement ends and probe
 * targets without a full expression AST.
 */

type TokenKind = "name" | "keyword" | "number" | "string" | "symbol";

interface LuaToken {
  kind: TokenKind;
  value: string;
  start: number;
  end: number;
  /** 0-based line on which the token starts. */
  line: number;
  newlineBefore: boolean;
}

interface Insertion {
  offset: number;
  text: string;
}

const KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
  "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then",
  "true", "until", "while",
]);

const EXPRESSION_KEYWORDS = new Set(["and", "or", "not", "true", "false", "nil"]);
const CONTINUATION_KEYWORDS = new Set(["and", "or"]);
const CONTINUATION_SYMBOLS = new Set([
  "+", "-", "*", "/", "//", "%", "^", "..", "==", "~=", "<", "<=", ">", ">=",
  "#", "~", "&", "|", "<<", ">>", "(", "[", ".", ":", "{", ",",
]);
const MULTI_SYMBOLS = [
  "...", "..", "==", "~=", "<=", ">=", "//", "<<", ">>", "::",
];
const SINGLE_SYMBOLS = "+-*/%^#&~|<>=(){}[];:,.";

function isNameStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isNamePart(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function longBracketLevel(source: string, index: number): number {
  // `[`, zero or more `=`, `[` -> level (number of `=`), else -1.
  if (source[index] !== "[") return -1;
  let cursor = index + 1;
  while (source[cursor] === "=") cursor += 1;
  return source[cursor] === "[" ? cursor - index - 1 : -1;
}

/** Close index (after the closing bracket) for a long bracket opened at `index`. */
function longBracketEnd(source: string, index: number, level: number): number {
  const close = `]${"=".repeat(level)}]`;
  const found = source.indexOf(close, index + level + 2);
  return found === -1 ? source.length : found + close.length;
}

function tokenizeLua(source: string): LuaToken[] {
  const tokens: LuaToken[] = [];
  let index = 0;
  let line = 0;
  let sawNewline = false;

  const push = (kind: TokenKind, start: number, end: number, startLine: number) => {
    tokens.push({
      kind,
      value: source.slice(start, end),
      start,
      end,
      line: startLine,
      newlineBefore: sawNewline,
    });
    sawNewline = false;
  };

  while (index < source.length) {
    const char = source[index];
    if (char === "\n") {
      line += 1;
      sawNewline = true;
      index += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }
    if (char === "-" && source[index + 1] === "-") {
      const level = longBracketLevel(source, index + 2);
      if (level >= 0) {
        const end = longBracketEnd(source, index + 2, level);
        for (let cursor = index + 2; cursor < end; cursor += 1) {
          if (source[cursor] === "\n") {
            line += 1;
            sawNewline = true;
          }
        }
        index = end;
      } else {
        while (index < source.length && source[index] !== "\n") index += 1;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      const start = index;
      const startLine = line;
      index += 1;
      while (index < source.length) {
        const current = source[index];
        if (current === "\\") {
          if (source[index + 1] === "\n") line += 1;
          index += 2;
          continue;
        }
        if (current === "\n") line += 1;
        index += 1;
        if (current === char) break;
      }
      push("string", start, Math.min(index, source.length), startLine);
      continue;
    }
    if (char === "[") {
      const level = longBracketLevel(source, index);
      if (level >= 0) {
        const start = index;
        const startLine = line;
        const end = longBracketEnd(source, index, level);
        for (let cursor = index; cursor < end; cursor += 1) {
          if (source[cursor] === "\n") line += 1;
        }
        index = end;
        push("string", start, end, startLine);
        continue;
      }
    }
    if (isNameStart(char)) {
      const start = index;
      index += 1;
      while (index < source.length && isNamePart(source[index])) index += 1;
      const value = source.slice(start, index);
      push(KEYWORDS.has(value) ? "keyword" : "name", start, index, line);
      continue;
    }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] || ""))) {
      const start = index;
      if (char === "0" && (source[index + 1] === "x" || source[index + 1] === "X")) {
        index += 2;
        while (index < source.length && /[0-9A-Fa-f]/.test(source[index])) index += 1;
        if (source[index] === "." && source[index + 1] !== ".") {
          index += 1;
          while (index < source.length && /[0-9A-Fa-f]/.test(source[index])) index += 1;
        }
        if (source[index] === "p" || source[index] === "P") {
          index += 1;
          if (source[index] === "+" || source[index] === "-") index += 1;
          while (index < source.length && /[0-9]/.test(source[index])) index += 1;
        }
      } else {
        while (index < source.length && /[0-9]/.test(source[index])) index += 1;
        if (source[index] === "." && source[index + 1] !== ".") {
          index += 1;
          while (index < source.length && /[0-9]/.test(source[index])) index += 1;
        }
        if (source[index] === "e" || source[index] === "E") {
          index += 1;
          if (source[index] === "+" || source[index] === "-") index += 1;
          while (index < source.length && /[0-9]/.test(source[index])) index += 1;
        }
      }
      push("number", start, index, line);
      continue;
    }
    const multi = MULTI_SYMBOLS.find((symbol) => source.startsWith(symbol, index));
    if (multi) {
      push("symbol", index, index + multi.length, line);
      index += multi.length;
      continue;
    }
    if (SINGLE_SYMBOLS.includes(char)) {
      push("symbol", index, index + 1, line);
      index += 1;
      continue;
    }
    // Unknown character: skip so scanning always advances.
    index += 1;
  }
  return tokens;
}

function canEndExpression(token: LuaToken): boolean {
  if (token.kind === "name" || token.kind === "number" || token.kind === "string") return true;
  if (token.kind === "keyword") {
    return token.value === "true" || token.value === "false" || token.value === "nil" || token.value === "end";
  }
  return token.value === ")" || token.value === "]" || token.value === "}" || token.value === "...";
}

function continuesExpression(token: LuaToken): boolean {
  if (token.kind === "keyword") return CONTINUATION_KEYWORDS.has(token.value);
  if (token.kind === "symbol") return CONTINUATION_SYMBOLS.has(token.value);
  return false;
}

/** Quote text as a Lua double-quoted string literal. */
function luaString(value: string): string {
  let out = '"';
  for (const char of value) {
    if (char === "\\") out += "\\\\";
    else if (char === '"') out += '\\"';
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else out += char;
  }
  return `${out}"`;
}

class LuaInstrumenter {
  private readonly source: string;
  private readonly tokens: LuaToken[];
  private readonly insertions: Insertion[] = [];
  private index = 0;
  private readonly showValues: boolean;

  constructor(source: string, showValues: boolean) {
    this.source = source;
    this.tokens = tokenizeLua(source);
    this.showValues = showValues;
  }

  private peek(offset = 0): LuaToken | undefined {
    return this.tokens[this.index + offset];
  }

  private isKeyword(token: LuaToken | undefined, value: string): boolean {
    return Boolean(token && token.kind === "keyword" && token.value === value);
  }

  private isSymbol(token: LuaToken | undefined, value: string): boolean {
    return Boolean(token && token.kind === "symbol" && token.value === value);
  }

  /** Index just after the `)` matching the `(` at `openIndex`. */
  private skipBalanced(openIndex: number, open: string, close: string): number {
    let depth = 0;
    for (let cursor = openIndex; cursor < this.tokens.length; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "symbol") continue;
      if (token.value === open) depth += 1;
      else if (token.value === close) {
        depth -= 1;
        if (depth === 0) return cursor + 1;
      }
    }
    return this.tokens.length;
  }

  /** Index after the `end` that closes a `function` keyword starting at `start`. */
  private skipFunctionExpression(start: number): number {
    let cursor = start + 1;
    while (cursor < this.tokens.length && !this.isSymbol(this.tokens[cursor], "(")) cursor += 1;
    if (cursor >= this.tokens.length) return this.tokens.length;
    cursor = this.skipBalanced(cursor, "(", ")");
    const stack: Array<"end" | "until"> = ["end"];
    while (cursor < this.tokens.length && stack.length > 0) {
      const token = this.tokens[cursor];
      cursor += 1;
      if (token.kind !== "keyword") continue;
      if (token.value === "function" || token.value === "if" || token.value === "do") {
        stack.push("end");
      } else if (token.value === "repeat") {
        stack.push("until");
      } else if (token.value === "end") {
        if (stack[stack.length - 1] === "end") stack.pop();
      } else if (token.value === "until") {
        if (stack[stack.length - 1] === "until") stack.pop();
      }
    }
    return cursor;
  }

  /** Advance from `start` to the keyword `value` at bracket depth zero. */
  private skipToKeyword(start: number, value: string): number {
    let cursor = start;
    let depth = 0;
    while (cursor < this.tokens.length) {
      const token = this.tokens[cursor];
      if (token.kind === "keyword" && token.value === "function") {
        cursor = this.skipFunctionExpression(cursor);
        continue;
      }
      if (token.kind === "symbol") {
        if (token.value === "(" || token.value === "[" || token.value === "{") depth += 1;
        else if (token.value === ")" || token.value === "]" || token.value === "}") depth = Math.max(0, depth - 1);
      }
      if (depth === 0 && token.kind === "keyword" && token.value === value) return cursor;
      cursor += 1;
    }
    return cursor;
  }

  /**
   * Scan one expression list (or an assignment including its `=`) starting at
   * `start` until the statement ends by Lua's newline/grammar rules.
   */
  private scanExpression(start: number): { end: number; last: number; assignment: number | null } {
    let cursor = start;
    let depth = 0;
    let last = -1;
    let assignment: number | null = null;
    while (cursor < this.tokens.length) {
      const token = this.tokens[cursor];
      if (depth === 0 && cursor > start && token.newlineBefore && last >= 0) {
        const previous = this.tokens[last];
        if (canEndExpression(previous) && !continuesExpression(token)) break;
        if (!canEndExpression(previous) && token.kind === "keyword" && !EXPRESSION_KEYWORDS.has(token.value) && token.value !== "function") {
          break;
        }
      }
      if (token.kind === "keyword") {
        if (token.value === "function") {
          const next = this.skipFunctionExpression(cursor);
          last = next - 1;
          cursor = next;
          continue;
        }
        if (depth === 0 && !EXPRESSION_KEYWORDS.has(token.value)) break;
      }
      if (token.kind === "symbol") {
        if (token.value === "(" || token.value === "[" || token.value === "{") {
          depth += 1;
        } else if (token.value === ")" || token.value === "]" || token.value === "}") {
          if (depth === 0) break;
          depth -= 1;
        } else if (depth === 0 && token.value === ";") {
          break;
        } else if (depth === 0 && token.value === "=" && assignment === null) {
          assignment = cursor;
        }
      }
      last = cursor;
      cursor += 1;
    }
    return { end: cursor, last, assignment };
  }

  private addInsertion(offset: number, text: string): void {
    this.insertions.push({ offset, text });
  }

  private addProbe(line0: number, name: string, expression: string, afterOffset: number): void {
    if (!this.showValues || name === "_") return;
    // Multiple probes inserted at the same offset (for example `local a, b = 1, 2`)
    // share one terminating `;` after the statement.
    const alreadyTerminated = this.insertions.some(
      (insertion) => insertion.offset === afterOffset && insertion.text.startsWith(";"),
    );
    this.addInsertion(
      afterOffset,
      `${alreadyTerminated ? " " : "; "}__easylog_probe(${line0}, ${luaString(name)}, ${expression});`,
    );
  }

  /** Parse a Lua name chain (`a.b[1]`) and return its source text, or null. */
  private assignmentTarget(startIndex: number, endIndex: number): string | null {
    if (startIndex > endIndex) return null;
    let cursor = startIndex;
    const first = this.tokens[cursor];
    if (first.kind !== "name") return null;
    cursor += 1;
    while (cursor <= endIndex) {
      const token = this.tokens[cursor];
      if (this.isSymbol(token, ".") && this.tokens[cursor + 1]?.kind === "name" && cursor + 1 <= endIndex) {
        cursor += 2;
      } else if (this.isSymbol(token, "[")) {
        let depth = 0;
        for (; cursor <= endIndex; cursor += 1) {
          const inner = this.tokens[cursor];
          if (this.isSymbol(inner, "[")) depth += 1;
          else if (this.isSymbol(inner, "]")) {
            depth -= 1;
            if (depth === 0) {
              cursor += 1;
              break;
            }
          }
        }
        if (depth !== 0) return null;
      } else {
        return null;
      }
    }
    return this.source.slice(this.tokens[startIndex].start, this.tokens[endIndex].end);
  }

  private probeTargets(lhsStart: number, lhsEnd: number): string[] {
    const targets: string[] = [];
    let segmentStart = lhsStart;
    let depth = 0;
    for (let cursor = lhsStart; cursor <= lhsEnd + 1; cursor += 1) {
      const token = cursor <= lhsEnd ? this.tokens[cursor] : undefined;
      if (token?.kind === "symbol") {
        if (token.value === "(" || token.value === "[" || token.value === "{") depth += 1;
        else if (token.value === ")" || token.value === "]" || token.value === "}") depth -= 1;
      }
      const atSeparator = cursor === lhsEnd + 1 || (token && depth === 0 && this.isSymbol(token, ","));
      if (!atSeparator) continue;
      const target = this.assignmentTarget(segmentStart, cursor - 1);
      if (target) targets.push(target);
      segmentStart = cursor + 1;
    }
    return targets;
  }

  private parseLocal(): void {
    const localToken = this.tokens[this.index];
    const line0 = localToken.line;
    let cursor = this.index + 1;
    const names: Array<{ name: string; end: number }> = [];
    while (cursor < this.tokens.length) {
      const token = this.tokens[cursor];
      if (token.kind !== "name") break;
      names.push({ name: token.value, end: token.end });
      cursor += 1;
      if (this.isSymbol(this.tokens[cursor], "<")) {
        const close = this.tokens.findIndex((candidate, at) => at > cursor && this.isSymbol(candidate, ">"));
        if (close !== -1) cursor = close + 1;
      }
      if (!this.isSymbol(this.tokens[cursor], ",")) break;
      cursor += 1;
    }
    if (names.length === 0) {
      this.index += 1;
      return;
    }
    if (this.isSymbol(this.tokens[cursor], "=")) {
      const scanned = this.scanExpression(cursor + 1);
      const anchor = scanned.last >= cursor + 1 ? this.tokens[scanned.last] : this.tokens[cursor];
      if (scanned.last >= cursor + 1) {
        for (const entry of names) this.addProbe(line0, entry.name, entry.name, anchor.end);
      }
      this.index = Math.max(scanned.end, cursor + 1);
      return;
    }
    for (const entry of names) this.addProbe(line0, entry.name, entry.name, entry.end);
    this.index = cursor;
  }

  private parseFunctionBody(): void {
    // Current token is `function`; skip the name and parameter list.
    let cursor = this.index + 1;
    while (cursor < this.tokens.length && !this.isSymbol(this.tokens[cursor], "(")) cursor += 1;
    if (cursor < this.tokens.length) cursor = this.skipBalanced(cursor, "(", ")");
    this.index = cursor;
    this.parseBlock(new Set(["end"]));
    if (this.isKeyword(this.peek(), "end")) this.index += 1;
  }

  private parseAssignmentOrCall(): void {
    const startToken = this.tokens[this.index];
    const line0 = startToken.line;
    const scanned = this.scanExpression(this.index);
    let end = scanned.end;
    if (end <= this.index) end = this.index + 1;

    if (scanned.assignment !== null && scanned.last > scanned.assignment) {
      const targets = this.probeTargets(this.index, scanned.assignment - 1);
      const anchor = this.tokens[scanned.last];
      for (const target of targets) {
        this.addProbe(line0, target, target, anchor.end);
      }
      this.index = end;
      return;
    }

    if (scanned.assignment === null && scanned.last >= this.index && this.showValues) {
      const first = this.tokens[this.index];
      const last = this.tokens[scanned.last];
      const isPrintCall =
        first.kind === "name" &&
        (first.value === "print" ||
          (first.value === "io" &&
            this.isSymbol(this.tokens[this.index + 1], ".") &&
            this.tokens[this.index + 2]?.value === "write"));
      if (!isPrintCall) {
        this.addInsertion(first.start, `__easylog_probe(${line0}, "", (`);
        this.addInsertion(last.end, "));");
      }
    }
    this.index = end;
  }

  /** Parse statements until one of the `stop` keywords (left unconsumed). */
  private parseBlock(stop: Set<string>): void {
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === "symbol" && token.value === ";") {
        this.index += 1;
        continue;
      }
      if (token.kind === "keyword") {
        if (stop.has(token.value)) return;
        switch (token.value) {
          case "if": {
            this.index += 1;
            const thenIndex = this.skipToKeyword(this.index, "then");
            this.index = thenIndex + 1;
            this.parseBlock(new Set(["elseif", "else", "end"]));
            while (this.isKeyword(this.peek(), "elseif")) {
              this.index += 1;
              this.index = this.skipToKeyword(this.index, "then") + 1;
              this.parseBlock(new Set(["elseif", "else", "end"]));
            }
            if (this.isKeyword(this.peek(), "else")) {
              this.index += 1;
              this.parseBlock(new Set(["end"]));
            }
            if (this.isKeyword(this.peek(), "end")) this.index += 1;
            continue;
          }
          case "while":
          case "for": {
            this.index += 1;
            this.index = this.skipToKeyword(this.index, "do") + 1;
            this.parseBlock(new Set(["end"]));
            if (this.isKeyword(this.peek(), "end")) this.index += 1;
            continue;
          }
          case "do": {
            this.index += 1;
            this.parseBlock(new Set(["end"]));
            if (this.isKeyword(this.peek(), "end")) this.index += 1;
            continue;
          }
          case "repeat": {
            this.index += 1;
            this.parseBlock(new Set(["until"]));
            if (this.isKeyword(this.peek(), "until")) {
              this.index += 1;
              this.index = Math.max(this.scanExpression(this.index).end, this.index + 1);
            }
            continue;
          }
          case "function": {
            this.parseFunctionBody();
            continue;
          }
          case "local": {
            if (this.isKeyword(this.tokens[this.index + 1], "function")) {
              this.index += 1;
              this.parseFunctionBody();
            } else {
              this.parseLocal();
            }
            continue;
          }
          case "return": {
            this.index = Math.max(this.scanExpression(this.index + 1).end, this.index + 1);
            continue;
          }
          case "break": {
            this.index += 1;
            continue;
          }
          case "goto": {
            this.index = Math.min(this.tokens.length, this.index + 2);
            continue;
          }
          case "end":
          case "else":
          case "elseif":
          case "until":
            // Only reachable for malformed input; stop this block so callers recover.
            return;
          default:
            this.index += 1;
            continue;
        }
      }
      if (token.kind === "symbol" && token.value === "::") {
        this.index += 1;
        while (this.index < this.tokens.length && !this.isSymbol(this.tokens[this.index], "::")) {
          this.index += 1;
        }
        if (this.index < this.tokens.length) this.index += 1;
        continue;
      }
      this.parseAssignmentOrCall();
    }
  }

  run(): string {
    this.parseBlock(new Set());
    return this.applyInsertions();
  }

  private applyInsertions(): string {
    if (this.insertions.length === 0) return this.source;
    const ordered = this.insertions
      .map((insertion, order) => ({ ...insertion, order }))
      .sort((a, b) => a.offset - b.offset || a.order - b.order);
    let output = "";
    let cursor = 0;
    for (const insertion of ordered) {
      const offset = Math.max(cursor, Math.min(this.source.length, insertion.offset));
      output += this.source.slice(cursor, offset) + insertion.text;
      cursor = offset;
    }
    return output + this.source.slice(cursor);
  }
}

/**
 * Add value probes to Lua source when `showValues` is enabled; otherwise
 * return the source unchanged.
 */
export function instrumentLua(source: string, showValues: boolean): string {
  if (!showValues) return source;
  try {
    return new LuaInstrumenter(source, true).run();
  } catch {
    // Instrumentation must never break a run; fall back to unprobed source.
    return source;
  }
}
