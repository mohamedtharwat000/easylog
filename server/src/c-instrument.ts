/**
 * Source instrumentation for C and C++ value probes and output attribution.
 *
 * The prelude is prepended first and ends with `#line 1`, so compiler
 * diagnostics and probe line numbers keep matching the user's file. Inside
 * function bodies this pass inserts, on the same line as each statement:
 *
 *   - `__easylog_line(N);` before the statement, so plain stdout can be
 *     attributed to the executed source line, and
 *   - when `showValues` is on, `__easylog_probe(N, "name", (target));` after
 *     declarations with initializers and after assignments / increments.
 *
 * Inserted text never contains a newline. Single-statement control bodies
 * (`if (c) x = 1;`) are wrapped in braces so probes and markers stay valid
 * and dangling `else` bindings do not change. The parser understands C/C++
 * statements, preprocessor lines, comments, strings and template argument
 * lists; it deliberately skips class/struct bodies and lambda bodies.
 */

import { cRuntimePrelude, type CLanguage } from "./c-runtime-script";

type TokenKind = "ident" | "keyword" | "number" | "string" | "char" | "punct" | "preproc";

interface Token {
  kind: TokenKind;
  value: string;
  start: number;
  end: number;
  /** 0-based line on which the token starts. */
  line: number;
}

interface Insertion {
  offset: number;
  text: string;
  order: number;
}

const KEYWORDS = new Set([
  "alignas", "alignof", "and", "and_eq", "asm", "atomic_cancel", "atomic_commit",
  "atomic_noexcept", "auto", "bitand", "bitor", "bool", "break", "case", "catch", "char",
  "char8_t", "char16_t", "char32_t", "class", "compl", "concept", "const", "consteval",
  "constexpr", "constinit", "const_cast", "continue", "co_await", "co_return", "co_yield",
  "decltype", "default", "delete", "do", "double", "dynamic_cast", "else", "enum",
  "explicit", "export", "extern", "false", "float", "for", "friend", "goto", "if", "inline",
  "int", "long", "mutable", "namespace", "new", "noexcept", "not", "not_eq", "nullptr",
  "operator", "or", "or_eq", "private", "protected", "public", "register", "reinterpret_cast",
  "requires", "return", "short", "signed", "sizeof", "static", "static_assert", "static_cast",
  "struct", "switch", "synchronized", "template", "this", "thread_local", "throw", "true",
  "try", "typedef", "typeid", "typename", "union", "unsigned", "using", "virtual", "void",
  "volatile", "wchar_t", "while", "xor", "xor_eq", "_Alignas", "_Alignof", "_Atomic",
  "_Bool", "_Complex", "_Generic", "_Imaginary", "_Noreturn", "_Static_assert",
  "_Thread_local", "restrict", "__restrict", "__restrict__", "__inline", "__inline__",
  "__attribute__", "__attribute", "__declspec", "__asm__", "__asm", "__volatile__",
]);

/** Keywords that start a type or declaration specifier. */
const SPECIFIER_KEYWORDS = new Set([
  "const", "volatile", "static", "extern", "register", "auto", "inline", "constexpr",
  "consteval", "constinit", "mutable", "thread_local", "signed", "unsigned", "short", "long",
  "void", "char", "int", "float", "double", "bool", "_Bool", "wchar_t", "char8_t", "char16_t",
  "char32_t", "struct", "class", "union", "enum", "typename", "friend", "explicit", "virtual",
  "decltype", "typeof", "__typeof__", "restrict", "__restrict", "__restrict__", "_Atomic",
  "_Complex", "_Imaginary", "__inline", "__inline__",
]);

const TAG_KEYWORDS = new Set(["struct", "class", "union", "enum"]);

/** Statements that never receive value probes. */
const SKIP_KEYWORDS = new Set([
  "return", "break", "continue", "goto", "throw", "using", "typedef", "namespace",
  "static_assert", "_Static_assert", "asm", "__asm__", "__asm", "if", "else", "for", "while",
  "do", "switch", "case", "default", "try", "catch", "template", "friend", "co_return",
  "co_yield", "public", "private", "protected",
]);

const ATTRIBUTE_KEYWORDS = new Set([
  "__attribute__", "__attribute", "__declspec", "alignas", "_Alignas",
]);

const ASSIGN_OPS = new Set([
  "=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=",
]);

const MULTI_PUNCT = [
  ">>=", "<<=", "<=>", "->*", "...", "::", "->", "++", "--", "<<", ">>", "<=", ">=", "==",
  "!=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", ".*", "##",
];
const SINGLE_PUNCT = "{}[]()<>;:,.+-*/%&|^~!=?#";

function isIdentStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

function isIdentPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

const RAW_STRING_PREFIXES = new Set(["R", "LR", "u8R", "uR", "UR"]);

function tokenizeC(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let index = 0;
  let line = 0;
  let lineHasToken = false;

  const push = (kind: TokenKind, start: number, end: number, startLine: number) => {
    tokens.push({ kind, value: source.slice(start, end), start, end, line: startLine });
    lineHasToken = true;
  };

  while (index < length) {
    const char = source[index];
    if (char === "\n") {
      line += 1;
      lineHasToken = false;
      index += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }
    if (char === "\\" && source[index + 1] === "\n") {
      line += 1;
      index += 2;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < length) {
        if (source[index] === "\n") {
          line += 1;
          lineHasToken = false;
        }
        if (source[index] === "*" && source[index + 1] === "/") {
          index += 2;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (char === "#" && !lineHasToken) {
      const start = index;
      const startLine = line;
      index += 1;
      while (index < length) {
        if (source[index] === "\\" && source[index + 1] === "\n") {
          line += 1;
          index += 2;
          continue;
        }
        if (source[index] === "\\" && source[index + 1] === "\r" && source[index + 2] === "\n") {
          line += 1;
          index += 3;
          continue;
        }
        if (source[index] === "\n") break;
        index += 1;
      }
      push("preproc", start, index, startLine);
      continue;
    }
    if (char === '"' || (char === "'" && source[index + 1] !== "'")) {
      const start = index;
      const startLine = line;
      const quote = char;
      index += 1;
      while (index < length) {
        const current = source[index];
        if (current === "\\") {
          if (source[index + 1] === "\n") line += 1;
          index += 2;
          continue;
        }
        if (current === "\n") {
          line += 1;
          index += 1;
          break;
        }
        index += 1;
        if (current === quote) break;
      }
      push(quote === '"' ? "string" : "char", start, Math.min(index, length), startLine);
      continue;
    }
    if (isIdentStart(char)) {
      const start = index;
      const startLine = line;
      index += 1;
      while (index < length && isIdentPart(source[index])) index += 1;
      const ident = source.slice(start, index);
      if (RAW_STRING_PREFIXES.has(ident) && source[index] === '"') {
        index += 1;
        const delimiterStart = index;
        while (index < length && source[index] !== "(" && source[index] !== "\n") index += 1;
        if (source[index] === "(") {
          const delimiter = source.slice(delimiterStart, index);
          const closing = `)${delimiter}"`;
          const found = source.indexOf(closing, index + 1);
          const end = found === -1 ? length : found + closing.length;
          for (let cursor = index; cursor < end; cursor += 1) {
            if (source[cursor] === "\n") line += 1;
          }
          index = end;
          push("string", start, index, startLine);
          continue;
        }
        push("string", start, index, startLine);
        continue;
      }
      push(KEYWORDS.has(ident) ? "keyword" : "ident", start, index, startLine);
      continue;
    }
    if (isDigit(char) || (char === "." && isDigit(source[index + 1] || ""))) {
      const start = index;
      index += 1;
      while (index < length) {
        const current = source[index];
        if (/[0-9A-Za-z_.]/.test(current)) {
          if (
            (current === "e" || current === "E" || current === "p" || current === "P") &&
            (source[index + 1] === "+" || source[index + 1] === "-")
          ) {
            index += 2;
            continue;
          }
          index += 1;
          continue;
        }
        if (current === "'" && isIdentPart(source[index + 1] || "")) {
          index += 1;
          continue;
        }
        break;
      }
      push("number", start, index, line);
      continue;
    }
    const multi = MULTI_PUNCT.find((symbol) => source.startsWith(symbol, index));
    if (multi) {
      push("punct", index, index + multi.length, line);
      index += multi.length;
      continue;
    }
    if (SINGLE_PUNCT.includes(char)) {
      push("punct", index, index + 1, line);
      index += 1;
      continue;
    }
    index += 1;
  }
  return tokens;
}

function cStringLiteral(value: string): string {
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

interface Probe {
  name: string;
  target: string;
  /** Arrays get element-wise probes; pointers print their address (C only). */
  array: boolean;
  pointer: boolean;
}

interface Lvalue {
  text: string;
}

class CInstrumenter {
  private readonly source: string;
  private readonly language: CLanguage;
  private readonly showValues: boolean;
  private readonly tokens: Token[];
  private readonly insertions: Insertion[] = [];
  private index = 0;
  private order = 0;

  constructor(source: string, language: CLanguage, showValues: boolean) {
    this.source = source;
    this.language = language;
    this.showValues = showValues;
    this.tokens = tokenizeC(source);
  }

  run(): string {
    this.parseTopLevel(this.tokens.length);
    return this.applyInsertions();
  }

  // -- token helpers --------------------------------------------------------

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.index + offset];
  }

  private tokenAt(index: number): Token | undefined {
    return this.tokens[index];
  }

  private isPunct(index: number, value: string): boolean {
    const token = this.tokens[index];
    return Boolean(token && token.kind === "punct" && token.value === value);
  }

  private isKeyword(index: number, value: string): boolean {
    const token = this.tokens[index];
    return Boolean(token && token.kind === "keyword" && token.value === value);
  }

  private add(offset: number, text: string): void {
    this.insertions.push({ offset, text, order: this.order++ });
  }

  private applyInsertions(): string {
    if (this.insertions.length === 0) return this.source;
    const ordered = [...this.insertions].sort(
      (a, b) => a.offset - b.offset || a.order - b.order,
    );
    let output = "";
    let cursor = 0;
    for (const insertion of ordered) {
      const offset = Math.max(cursor, Math.min(this.source.length, insertion.offset));
      output += this.source.slice(cursor, offset) + insertion.text;
      cursor = offset;
    }
    return output + this.source.slice(cursor);
  }

  private lastEnd(): number {
    const token = this.tokens[Math.min(this.index, this.tokens.length) - 1];
    return token ? token.end : 0;
  }

  /** Index of the `}` matching the `{` at `openIndex`, or tokens.length. */
  private findMatchingBrace(openIndex: number): number {
    let depth = 0;
    for (let cursor = openIndex; cursor < this.tokens.length; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "punct") continue;
      if (token.value === "{") depth += 1;
      else if (token.value === "}") {
        depth -= 1;
        if (depth === 0) return cursor;
      }
    }
    return this.tokens.length;
  }

  /** Index after the bracket matching `openIndex` (which is `open` or `close`). */
  private skipBalanced(openIndex: number, open: string, close: string): number {
    let depth = 0;
    for (let cursor = openIndex; cursor < this.tokens.length; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "punct") continue;
      if (token.value === open) depth += 1;
      else if (token.value === close) {
        depth -= 1;
        if (depth === 0) return cursor + 1;
      }
    }
    return this.tokens.length;
  }

  // -- top level ------------------------------------------------------------

  private isNamespaceStart(index: number): boolean {
    if (this.isKeyword(index, "namespace")) return true;
    return this.isKeyword(index, "inline") && this.isKeyword(index + 1, "namespace");
  }

  private parseNamespace(end: number): void {
    let cursor = this.index;
    while (cursor < end) {
      const token = this.tokens[cursor];
      if (!token) break;
      if (token.kind === "punct" && token.value === "{") {
        const close = this.findMatchingBrace(cursor);
        this.index = cursor + 1;
        this.parseTopLevel(Math.min(close, end));
        this.index = Math.min(this.tokens.length, close + 1);
        return;
      }
      if (token.kind === "punct" && token.value === ";") {
        this.index = cursor + 1;
        return;
      }
      cursor += 1;
    }
    this.index = Math.max(this.index + 1, cursor);
  }

  private isParenOwner(prev: Token | undefined): boolean {
    if (!prev) return false;
    if (prev.kind === "ident") return true;
    if (prev.kind === "keyword") return prev.value === "operator";
    if (prev.kind !== "punct") return false;
    return ["(", "[", "{", ",", ";", ":", "=", "?", "!"].indexOf(prev.value) === -1;
  }

  private parseTopLevel(end: number): void {
    while (this.index < end) {
      const token = this.tokens[this.index];
      if (!token) break;
      if (token.kind === "preproc" || (token.kind === "punct" && token.value === ";")) {
        this.index += 1;
        continue;
      }
      if (token.kind === "punct" && token.value === "}") {
        this.index += 1;
        continue;
      }
      if (this.language === "cpp" && this.isNamespaceStart(this.index)) {
        this.parseNamespace(end);
        continue;
      }
      if (
        this.isKeyword(this.index, "extern") &&
        this.tokens[this.index + 1]?.kind === "string" &&
        this.isPunct(this.index + 2, "{")
      ) {
        const open = this.index + 2;
        const close = this.findMatchingBrace(open);
        this.index = open + 1;
        this.parseTopLevel(Math.min(close, end));
        this.index = Math.min(this.tokens.length, close + 1);
        continue;
      }

      let cursor = this.index;
      let paren = 0;
      let bracket = 0;
      let hasOwnerParen = false;
      let sawEquals = false;
      const ownerStack: boolean[] = [];
      let handled = false;

      while (cursor < this.tokens.length) {
        const current = this.tokens[cursor];
        if (current.kind === "preproc") {
          cursor += 1;
          continue;
        }
        if (current.kind === "keyword" && ATTRIBUTE_KEYWORDS.has(current.value)) {
          cursor += 1;
          if (this.isPunct(cursor, "(")) cursor = this.skipBalanced(cursor, "(", ")");
          continue;
        }
        if (current.kind === "punct") {
          const value = current.value;
          if (value === "(") {
            const owner = paren === 0 && bracket === 0 && this.isParenOwner(this.tokens[cursor - 1]);
            ownerStack.push(owner);
            paren += 1;
            cursor += 1;
            continue;
          }
          if (value === ")") {
            if (paren > 0) {
              paren -= 1;
              const owner = ownerStack.pop();
              if (paren === 0 && bracket === 0 && owner) hasOwnerParen = true;
            }
            cursor += 1;
            continue;
          }
          if (value === "[") {
            bracket += 1;
            cursor += 1;
            continue;
          }
          if (value === "]") {
            bracket = Math.max(0, bracket - 1);
            cursor += 1;
            continue;
          }
          if (paren === 0 && bracket === 0) {
            if (value === "=") sawEquals = true;
            else if (value === ";") {
              this.index = cursor + 1;
              handled = true;
              break;
            } else if (value === "{") {
              const close = this.findMatchingBrace(cursor);
              if (hasOwnerParen && !sawEquals) {
                this.parseBlock(cursor);
                handled = true;
                break;
              }
              cursor = Math.min(this.tokens.length, close + 1);
              continue;
            } else if (value === "}") {
              this.index = cursor + 1;
              handled = true;
              break;
            }
          }
        }
        cursor += 1;
      }
      if (!handled) {
        if (cursor <= this.index) cursor = this.index + 1;
        this.index = Math.min(cursor, this.tokens.length);
      }
    }
  }

  // -- blocks and statements ------------------------------------------------

  /** Parse the statements inside `{ ... }` at `openIndex`; leaves index after `}`. */
  private parseBlock(openIndex: number): void {
    const close = this.findMatchingBrace(openIndex);
    this.index = openIndex + 1;
    this.parseStatementList(close);
    this.index = Math.min(this.tokens.length, close + 1);
  }

  private parseStatementList(end: number): void {
    while (this.index < end) {
      const token = this.tokens[this.index];
      if (!token) break;
      if (token.kind === "preproc") {
        this.index += 1;
        continue;
      }
      if (token.kind === "punct" && (token.value === ";" || token.value === "}")) {
        this.index += 1;
        continue;
      }
      if (token.kind === "keyword" && (token.value === "case" || token.value === "default")) {
        this.consumeLabel(end);
        continue;
      }
      if (token.kind === "ident" && this.isPunct(this.index + 1, ":")) {
        this.index += 2;
        continue;
      }
      const before = this.index;
      this.parseStatement(end);
      if (this.index === before) this.index += 1;
    }
  }

  /** Consume a `case`/`default` label including the separating colon. */
  private consumeLabel(end: number): void {
    this.index += 1;
    let depth = 0;
    let ternary = 0;
    while (this.index < end) {
      const token = this.tokens[this.index];
      if (token.kind === "punct") {
        if (token.value === "(" || token.value === "[" || token.value === "{") depth += 1;
        else if (token.value === ")" || token.value === "]" || token.value === "}") depth -= 1;
        else if (depth === 0 && token.value === "?") ternary += 1;
        else if (depth === 0 && token.value === ":") {
          if (ternary > 0) ternary -= 1;
          else {
            this.index += 1;
            return;
          }
        }
      }
      this.index += 1;
    }
  }

  /** Skip a `(...)` group at the current index, if present. */
  private skipParenGroup(end: number): void {
    if (this.index >= end || !this.isPunct(this.index, "(")) return;
    this.index = Math.min(end, this.skipBalanced(this.index, "(", ")"));
  }

  private isBoundaryKeyword(value: string): boolean {
    return (
      value === "if" || value === "else" || value === "for" || value === "while" ||
      value === "do" || value === "switch" || value === "try" || value === "catch"
    );
  }

  /**
   * Parse one statement and return the source offset where it ends. Inserts
   * the line marker (and probes) for simple statements.
   */
  private parseStatement(end: number): number {
    while (this.index < end && this.tokens[this.index]?.kind === "preproc") this.index += 1;
    const startToken = this.tokens[this.index];
    if (!startToken || this.index >= end) return this.lastEnd();
    const startOffset = startToken.start;

    if (startToken.kind === "punct" && startToken.value === "{") {
      this.parseBlock(this.index);
      return this.lastEnd();
    }

    if (startToken.kind === "keyword") {
      switch (startToken.value) {
        case "if": {
          this.add(startOffset, `__easylog_line(${startToken.line + 1}); `);
          this.index += 1;
          this.skipParenGroup(end);
          this.parseSubStatement(end);
          if (this.index < end && this.isKeyword(this.index, "else")) {
            this.index += 1;
            if (this.isKeyword(this.index, "if")) this.parseStatement(end);
            else this.parseSubStatement(end);
          }
          return this.lastEnd();
        }
        case "for":
        case "while": {
          this.add(startOffset, `__easylog_line(${startToken.line + 1}); `);
          this.index += 1;
          this.skipParenGroup(end);
          this.parseSubStatement(end);
          return this.lastEnd();
        }
        case "switch": {
          this.add(startOffset, `__easylog_line(${startToken.line + 1}); `);
          this.index += 1;
          this.skipParenGroup(end);
          if (this.isPunct(this.index, "{")) this.parseBlock(this.index);
          else this.parseSubStatement(end);
          return this.lastEnd();
        }
        case "do": {
          this.add(startOffset, `__easylog_line(${startToken.line + 1}); `);
          this.index += 1;
          this.parseSubStatement(end);
          if (this.index < end && this.isKeyword(this.index, "while")) {
            this.index += 1;
            this.skipParenGroup(end);
            if (this.isPunct(this.index, ";")) this.index += 1;
          }
          return this.lastEnd();
        }
        case "try": {
          this.add(startOffset, `__easylog_line(${startToken.line + 1}); `);
          this.index += 1;
          if (this.isPunct(this.index, "{")) this.parseBlock(this.index);
          else this.parseSubStatement(end);
          while (this.index < end && this.isKeyword(this.index, "catch")) {
            this.index += 1;
            this.skipParenGroup(end);
            if (this.isPunct(this.index, "{")) this.parseBlock(this.index);
            else this.parseSubStatement(end);
          }
          return this.lastEnd();
        }
        default:
          break;
      }
    }

    const semi = this.scanSimpleStatement(this.index, end);
    if (semi < 0) {
      this.index += 1;
      return startToken.end;
    }
    const line1 = startToken.line + 1;
    this.add(startOffset, `__easylog_line(${line1}); `);
    if (this.showValues) {
      const probes = this.collectProbes(this.index, semi);
      if (probes.length > 0) {
        const semiEnd = this.tokens[semi].end;
        let text = "";
        for (const probe of probes) {
          const label = cStringLiteral(probe.name);
          if (this.language === "c" && probe.array) {
            text += ` __easylog_probe_array(${line1}, ${label}, ${probe.target});`;
          } else if (this.language === "c" && probe.pointer) {
            text += ` __easylog_probe_ptr(${line1}, ${label}, (${probe.target}));`;
          } else {
            text += ` __easylog_probe(${line1}, ${label}, (${probe.target}));`;
          }
        }
        this.add(semiEnd, text);
      }
    }
    this.index = semi + 1;
    return this.tokens[semi].end;
  }

  /** A statement used as the body of `if`/`for`/`while`/`do`/`else`/`catch`. */
  private parseSubStatement(end: number): number {
    while (this.index < end && this.tokens[this.index]?.kind === "preproc") this.index += 1;
    const token = this.tokens[this.index];
    if (!token || this.index >= end) return this.lastEnd();
    if (token.kind === "punct" && token.value === "{") {
      this.parseBlock(this.index);
      return this.lastEnd();
    }
    this.add(token.start, "{ ");
    const endOffset = this.parseStatement(end);
    this.add(endOffset, " }");
    return endOffset;
  }

  /** Find the terminating `;` of a simple statement at bracket depth zero. */
  private scanSimpleStatement(start: number, end: number): number {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    for (let cursor = start; cursor < end; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "punct") continue;
      switch (token.value) {
        case "(":
          paren += 1;
          break;
        case ")":
          if (paren === 0) return -1;
          paren -= 1;
          break;
        case "[":
          bracket += 1;
          break;
        case "]":
          if (bracket === 0) return -1;
          bracket -= 1;
          break;
        case "{":
          brace += 1;
          break;
        case "}":
          if (brace === 0) return -1;
          brace -= 1;
          break;
        case ";":
          if (paren === 0 && bracket === 0 && brace === 0) return cursor;
          break;
        default:
          break;
      }
    }
    return -1;
  }

  // -- probe extraction -----------------------------------------------------

  private collectProbes(start: number, semi: number): Probe[] {
    for (let cursor = start; cursor < semi; cursor += 1) {
      if (this.tokens[cursor].kind === "preproc") return [];
    }
    const first = this.skipLeadingAttributes(start, semi);
    if (first >= semi) return [];
    const firstToken = this.tokens[first];
    if (firstToken.kind === "keyword" && SKIP_KEYWORDS.has(firstToken.value)) return [];
    const declaration = this.parseDeclarationProbes(first, semi);
    if (declaration !== null) return declaration;
    const assignment = this.parseAssignmentProbe(first, semi);
    return assignment ? [assignment] : [];
  }

  private skipLeadingAttributes(start: number, semi: number): number {
    let cursor = start;
    while (cursor < semi) {
      const token = this.tokens[cursor];
      if (token.kind === "punct" && token.value === "[" && this.isPunct(cursor + 1, "[")) {
        cursor += 2;
        while (cursor < semi && !(this.isPunct(cursor, "]") && this.isPunct(cursor + 1, "]"))) {
          cursor += 1;
        }
        cursor = Math.min(semi, cursor + 2);
        continue;
      }
      if (token.kind === "keyword" && ATTRIBUTE_KEYWORDS.has(token.value)) {
        cursor += 1;
        if (cursor < semi && this.isPunct(cursor, "(")) {
          cursor = Math.min(semi, this.skipBalanced(cursor, "(", ")"));
        }
        continue;
      }
      break;
    }
    return cursor;
  }

  /** Skip `<...>` template arguments at `openIndex`; returns index after `>` or -1. */
  private skipTemplateArgs(openIndex: number, semi: number): number {
    let depth = 0;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    for (let cursor = openIndex; cursor < semi; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "punct") continue;
      const value = token.value;
      if (value === "(") paren += 1;
      else if (value === ")" && paren > 0) paren -= 1;
      else if (value === "[") bracket += 1;
      else if (value === "]" && bracket > 0) bracket -= 1;
      else if (value === "{") brace += 1;
      else if (value === "}" && brace > 0) brace -= 1;
      else if (paren === 0 && bracket === 0 && brace === 0) {
        if (value === "<") depth += 1;
        else if (value === ">") {
          depth -= 1;
          if (depth === 0) return cursor + 1;
          if (depth < 0) return -1;
        } else if (value === ">>") {
          depth -= 2;
          if (depth === 0) return cursor + 1;
          if (depth < 0) return -1;
        } else if (value === ";" || value === "{" || value === "}") {
          return -1;
        }
      }
    }
    return -1;
  }

  /** Consume a qualified (and possibly templated) type name starting at `start`. */
  private consumeQualifiedName(start: number, semi: number): number {
    let cursor = start;
    if (this.isPunct(cursor, "::")) cursor += 1;
    if (this.tokens[cursor]?.kind !== "ident") return -1;
    cursor += 1;
    for (;;) {
      if (this.isPunct(cursor, "<")) {
        const next = this.skipTemplateArgs(cursor, semi);
        if (next < 0) return -1;
        cursor = next;
      }
      if (this.isPunct(cursor, "::")) {
        cursor += 1;
        if (this.tokens[cursor]?.kind !== "ident") return -1;
        cursor += 1;
        continue;
      }
      return cursor;
    }
  }

  /**
   * Parse a declaration statement and return probes for declarators that have
   * an initializer, or null when the statement is not a declaration.
   */
  private parseDeclarationProbes(start: number, semi: number): Probe[] | null {
    let cursor = start;
    let sawType = false;
    let sawTypeKeyword = false;

    while (cursor < semi) {
      const token = this.tokens[cursor];
      if (token.kind === "keyword") {
        if (!SPECIFIER_KEYWORDS.has(token.value)) break;
        sawTypeKeyword = true;
        if (TAG_KEYWORDS.has(token.value)) {
          cursor += 1;
          cursor = this.skipLeadingAttributes(cursor, semi);
          if (this.tokens[cursor]?.kind === "ident" && cursor < semi) cursor += 1;
          if (this.isKeyword(cursor, "final")) cursor += 1;
          if (this.isPunct(cursor, ":")) {
            while (cursor < semi && !this.isPunct(cursor, "{") && !this.isPunct(cursor, ";")) {
              cursor += 1;
            }
          }
          if (this.isPunct(cursor, "{")) {
            cursor = Math.min(semi, this.skipBalanced(cursor, "{", "}"));
          }
          sawType = true;
          continue;
        }
        if (
          token.value === "decltype" || token.value === "typeof" || token.value === "__typeof__" ||
          token.value === "alignas" || token.value === "_Alignas"
        ) {
          cursor += 1;
          if (this.isPunct(cursor, "(")) cursor = Math.min(semi, this.skipBalanced(cursor, "(", ")"));
          sawType = true;
          continue;
        }
        sawType = true;
        cursor += 1;
        continue;
      }
      if (token.kind === "ident" || (token.kind === "punct" && token.value === "::")) {
        if (sawType) break;
        const next = this.consumeQualifiedName(cursor, semi);
        if (next < 0 || next > semi) return null;
        cursor = next;
        sawType = true;
        continue;
      }
      break;
    }

    if (!sawType || cursor >= semi) return null;
    // A bare identifier followed by `=`, `[`, `->`, a call, etc. is an
    // assignment or expression statement, not a declaration (`x = 1;`).
    const declarator = this.tokens[cursor];
    if (declarator.kind === "ident") {
      // `Type name ...`
    } else if (declarator.kind === "punct" && (declarator.value === "*" || declarator.value === "&" || declarator.value === "&&")) {
      // `Type *name`, `Type &name`, `Type &&name`
    } else if (declarator.kind === "punct" && declarator.value === "(" && sawTypeKeyword) {
      // `Type (*name)(...)`
    } else {
      return null;
    }

    const probes: Probe[] = [];
    while (cursor < semi) {
      // Skip pointer/reference/qualifier prefixes before the declared name.
      let isPointer = false;
      let progressed = true;
      while (progressed && cursor < semi) {
        progressed = false;
        const token = this.tokens[cursor];
        if (token.kind === "punct" && (token.value === "*" || token.value === "&" || token.value === "&&")) {
          if (token.value === "*") isPointer = true;
          cursor += 1;
          progressed = true;
        } else if (token.kind === "keyword" && (token.value === "const" || token.value === "volatile" || token.value === "restrict" || token.value === "__restrict" || token.value === "__restrict__" || token.value === "_Atomic")) {
          cursor += 1;
          progressed = true;
        } else if (token.kind === "keyword" && ATTRIBUTE_KEYWORDS.has(token.value)) {
          cursor += 1;
          if (this.isPunct(cursor, "(")) cursor = Math.min(semi, this.skipBalanced(cursor, "(", ")"));
          progressed = true;
        } else if (token.kind === "punct" && token.value === "[" && this.isPunct(cursor + 1, "[")) {
          cursor = Math.min(semi, this.skipLeadingAttributes(cursor, semi));
          progressed = true;
        }
      }
      if (cursor >= semi) break;

      const nameToken = this.tokens[cursor];
      if (nameToken.kind !== "ident") {
        cursor = this.skipDeclarator(cursor, semi);
        if (this.isPunct(cursor, ",")) cursor += 1;
        continue;
      }

      const name = nameToken.value;
      cursor += 1;
      let hasInitializer = false;
      let functionLike = false;
      let isArray = false;
      let paren = 0;
      let bracket = 0;
      let brace = 0;
      while (cursor < semi) {
        const token = this.tokens[cursor];
        const value = token.kind === "punct" ? token.value : "";
        if (paren === 0 && bracket === 0 && brace === 0) {
          if (value === ",") break;
          if (value === "=") hasInitializer = true;
          else if (value === "{") hasInitializer = true;
          else if (value === "(") functionLike = true;
          else if (value === "[" && !hasInitializer) isArray = true;
        }
        if (value === "(") paren += 1;
        else if (value === ")" && paren > 0) paren -= 1;
        else if (value === "[") bracket += 1;
        else if (value === "]" && bracket > 0) bracket -= 1;
        else if (value === "{") brace += 1;
        else if (value === "}" && brace > 0) brace -= 1;
        cursor += 1;
        if (paren === 0 && bracket === 0 && brace === 0 && this.isPunct(cursor, ",")) break;
      }
      if (cursor < semi && this.isPunct(cursor, ",")) cursor += 1;
      if (hasInitializer && !functionLike) {
        probes.push({ name, target: name, array: isArray, pointer: isPointer && !isArray });
      }
    }
    return probes;
  }

  /** Advance to the next top-level comma (or `semi`) for a malformed declarator. */
  private skipDeclarator(start: number, semi: number): number {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let cursor = start;
    while (cursor < semi) {
      const token = this.tokens[cursor];
      if (token.kind === "punct") {
        const value = token.value;
        if (value === "(") paren += 1;
        else if (value === ")" && paren > 0) paren -= 1;
        else if (value === "[") bracket += 1;
        else if (value === "]" && bracket > 0) bracket -= 1;
        else if (value === "{") brace += 1;
        else if (value === "}" && brace > 0) brace -= 1;
        else if (value === "," && paren === 0 && bracket === 0 && brace === 0) return cursor;
      }
      cursor += 1;
    }
    return semi;
  }

  /** Parse `[&*]ident(.|->ident|[pure])*` covering tokens [first, last]. */
  private parseLvalue(first: number, last: number): Lvalue | null {
    if (first > last) return null;
    let cursor = first;
    while (cursor <= last && this.isPunct(cursor, "*")) cursor += 1;
    if (cursor > last) return null;
    const head = this.tokens[cursor];
    if (!head || (head.kind !== "ident" && !(head.kind === "keyword" && head.value === "this"))) {
      return null;
    }
    cursor += 1;
    while (cursor <= last) {
      const token = this.tokens[cursor];
      if (token.kind === "punct" && (token.value === "." || token.value === "->")) {
        cursor += 1;
        if (cursor > last || this.tokens[cursor].kind !== "ident") return null;
        cursor += 1;
        continue;
      }
      if (token.kind === "punct" && token.value === "[") {
        let depth = 0;
        let safe = true;
        let closed = false;
        for (; cursor <= last; cursor += 1) {
          const inner = this.tokens[cursor];
          if (inner.kind === "punct") {
            if (inner.value === "[") depth += 1;
            else if (inner.value === "]") {
              depth -= 1;
              if (depth === 0) {
                cursor += 1;
                closed = true;
                break;
              }
            } else if (
              inner.value === "(" || inner.value === ")" || inner.value === "++" ||
              inner.value === "--" || ASSIGN_OPS.has(inner.value)
            ) {
              safe = false;
            }
          }
        }
        if (!closed || depth !== 0 || !safe) return null;
        continue;
      }
      return null;
    }
    const text = this.source.slice(this.tokens[first].start, this.tokens[last].end).trim();
    return text ? { text } : null;
  }

  private parseAssignmentProbe(start: number, semi: number): Probe | null {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    for (let cursor = start; cursor < semi; cursor += 1) {
      const token = this.tokens[cursor];
      if (token.kind !== "punct") continue;
      const value = token.value;
      if (value === "(") paren += 1;
      else if (value === ")" && paren > 0) paren -= 1;
      else if (value === "[") bracket += 1;
      else if (value === "]" && bracket > 0) bracket -= 1;
      else if (value === "{") brace += 1;
      else if (value === "}" && brace > 0) brace -= 1;
      else if (paren === 0 && bracket === 0 && brace === 0 && ASSIGN_OPS.has(value)) {
        const target = this.parseLvalue(start, cursor - 1);
        return target ? { name: target.text, target: target.text, array: false, pointer: false } : null;
      }
    }
    // `x++`, `x--`, `++x`, `--x`
    if (semi - start >= 2) {
      const first = this.tokens[start];
      const last = this.tokens[semi - 1];
      if (first.kind === "punct" && (first.value === "++" || first.value === "--")) {
        const target = this.parseLvalue(start + 1, semi - 1);
        return target ? { name: target.text, target: target.text, array: false, pointer: false } : null;
      }
      if (last.kind === "punct" && (last.value === "++" || last.value === "--")) {
        const target = this.parseLvalue(start, semi - 2);
        return target ? { name: target.text, target: target.text, array: false, pointer: false } : null;
      }
    }
    return null;
  }
}

/**
 * Instrument C/C++ source: prepend the runtime prelude, add statement line
 * markers, and (when `showValues` is true) value probes. On any unexpected
 * parser failure the prelude plus untouched source is returned so the code
 * still compiles and error lines stay correct.
 */
export function instrumentC(source: string, language: CLanguage, showValues: boolean): string {
  const prelude = cRuntimePrelude(language);
  try {
    return prelude + new CInstrumenter(source, language, showValues).run();
  } catch {
    return prelude + source;
  }
}
