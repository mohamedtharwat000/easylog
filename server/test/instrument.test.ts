import test from "node:test";
import assert from "node:assert/strict";

import {
  EasyLogSyntaxError,
  transformMain as transformMainRaw,
  transformModule,
} from "../src/instrument";
import type { TransformResult } from "../src/instrument";

const TS_FILE = "/project/example.ts";
const JS_FILE = "/project/example.js";
const TSX_FILE = "/project/example.tsx";

/** Most tests exercise the opt-in value probes, so enable showValues by default. */
function transformMain(code: string, filename: string): TransformResult {
  return transformMainRaw(code, filename, { showValues: true });
}

/** Collapse generator line-wrapping so assertions stay readable. */
function flat(code: string): string {
  return code.replace(/\s*\n\s*/g, "");
}

test("instruments variable declarations and console calls", () => {
  const source = [
    "const a = 1;",
    "let b = 'two';",
    'console.log("a is", a);',
    "a + b.length;",
    "setTimeout(() => {}, 10);",
  ].join("\n");

  const { code } = transformMain(source, JS_FILE);
  const compact = flat(code);

  assert.match(compact, /__easylog_value\(0,0,"a",a\)/);
  assert.match(compact, /__easylog_value\(1,0,"b",b\)/);
  assert.match(compact, /__easylog_log\("log",2,0,"a is",a\)/);
  assert.match(compact, /__easylog_value\(3,0,"",a\+b\.length\)/);
  // Timer calls are side-effect calls; they must not gain a value probe.
  assert.doesNotMatch(compact, /__easylog_value\(4,0,"",setTimeout/);
  assert.match(compact, /setTimeout\(/);
});

test("skips probes in for-loop heads and single-statement blocks", () => {
  const source = [
    "for (let i = 0; i < 3; i++) {",
    "  const squared = i * i;",
    "  console.log(squared);",
    "}",
    "if (true) {",
    "  let inside = 5;",
    "}",
    "if (false)",
    "  var skipped = 1;",
  ].join("\n");

  const { code } = transformMain(source, JS_FILE);
  const compact = flat(code);

  assert.doesNotMatch(compact, /__easylog_value\(0,0,"i"/);
  assert.match(compact, /__easylog_value\(1,2,"squared",squared\)/);
  assert.match(compact, /__easylog_log\("log",2,2,squared\)/);
  assert.match(compact, /__easylog_value\(5,2,"inside",inside\)/);
  assert.doesNotMatch(compact, /"skipped"/);
});

test("handles destructuring declarations", () => {
  const source = [
    "const { x, nested: { y }, ...rest } = { x: 1, nested: { y: 2 }, z: 3 };",
    "const [first, , third = 9] = [4, 5];",
  ].join("\n");

  const { code } = transformMain(source, JS_FILE);
  const compact = flat(code);

  assert.match(compact, /__easylog_value\(0,0,"x",x\)/);
  assert.match(compact, /__easylog_value\(0,0,"y",y\)/);
  assert.match(compact, /__easylog_value\(0,0,"rest",rest\)/);
  assert.match(compact, /__easylog_value\(1,0,"first",first\)/);
  assert.match(compact, /__easylog_value\(1,0,"third",third\)/);
});

test("strips TypeScript types and keeps probes", () => {
  const source = [
    "interface User { name: string; age?: number }",
    "type Pair<T> = [T, T];",
    "enum Color { Red, Green }",
    "class Greeter {",
    "  constructor(private prefix: string) {}",
    "  greet(name: string): string { return `${this.prefix}, ${name}!`; }",
    "}",
    'const user: User = { name: "Ada", age: 36 };',
    "const pair: Pair<number> = [1, 2];",
    'const greeting = new Greeter("Hello").greet(user.name);',
    "console.log(greeting, Color.Green, pair);",
  ].join("\n");

  const { code } = transformMain(source, TS_FILE);
  const compact = flat(code);

  assert.doesNotMatch(code, /interface User/);
  assert.doesNotMatch(code, /: string/);
  assert.doesNotMatch(code, /: Pair<number>/);
  assert.match(compact, /__easylog_value\(7,0,"user",user\)/);
  assert.match(compact, /__easylog_value\(8,0,"pair",pair\)/);
  assert.match(compact, /__easylog_value\(9,0,"greeting",greeting\)/);
  assert.match(compact, /__easylog_log\("log",10,0,greeting,Color\.Green,pair\)/);
  assert.match(compact, /Greeter/);
});

test("transforms TSX with the automatic JSX runtime", () => {
  const source = [
    'const name: string = "Zed";',
    'const element = <h1 className="title">Hello {name}</h1>;',
    "console.log(element);",
  ].join("\n");

  const { code } = transformMain(source, TSX_FILE);
  const compact = flat(code);

  assert.match(compact, /react\/jsx-runtime/);
  assert.match(compact, /__easylog_value\(0,0,"name",name\)/);
  assert.match(compact, /__easylog_value\(1,0,"element",element\)/);
  assert.match(compact, /__easylog_log\("log",2,0,element\)/);
  assert.doesNotMatch(code, /<h1/);
});

test("converts ES module syntax to CommonJS", () => {
  const source = [
    'import { distance } from "./math";',
    "export const unit = 5;",
    "export function twice(n: number) { return n * 2; }",
    "const result = twice(unit);",
    "distance(result, result);",
  ].join("\n");

  const { code } = transformMain(source, TS_FILE);
  const compact = flat(code);

  assert.match(compact, /require\("\.\/math"\)/);
  assert.match(compact, /exports\.unit/);
  assert.match(compact, /__easylog_value\(3,0,"result",result\)/);
  assert.match(compact, /__easylog_value\(4,0,"",\(0,_math\.distance\)\(result,result\)\)/);
});

test("preserves console methods other than log", () => {
  const source = [
    "console.warn('careful');",
    "console.error('bad');",
    "console.table([1, 2]);",
  ].join("\n");
  const { code } = transformMain(source, JS_FILE);
  const compact = flat(code);
  assert.match(compact, /__easylog_log\("warn",0,0,'careful'\)/);
  assert.match(compact, /__easylog_log\("error",1,0,'bad'\)/);
  assert.match(compact, /__easylog_log\("table",2,0,\[1,2\]\)/);
});

test("does not probe module imports or plain expression wrappers in dependencies", () => {
  const source = [
    'import thing from "./thing";',
    "export function useThing() { return thing.value; }",
  ].join("\n");

  const { code } = transformModule(source, TS_FILE);

  assert.match(code, /require\("\.\/thing"\)/);
  assert.doesNotMatch(code, /__easylog_/);
});

test("returns a helpful syntax error with one-based locations and a code frame", () => {
  assert.throws(
    () => transformMainRaw("const ok = 1;\nconst broken = ;\n", JS_FILE),
    (error) => {
      assert.ok(error instanceof EasyLogSyntaxError);
      assert.equal(error.message, "SyntaxError: Unexpected token");
      assert.equal(error.line, 1);
      assert.equal(error.column, 15);
      assert.match(error.codeFrame, /const broken = ;/);
      assert.match(error.codeFrame, />\s*2 \|/);
      return true;
    },
  );
});

test("supports #! shebangs", () => {
  const { code } = transformMain("#!/usr/bin/env node\nconst value = 3;\n", JS_FILE);
  assert.doesNotMatch(code, /^#!/);
  assert.match(flat(code), /__easylog_value\(1,0,"value",value\)/);
});

test("does not double-wrap probes when called twice", () => {
  const { code } = transformMain("const value = 3;\n", JS_FILE);
  assert.equal((code.match(/__easylog_value/g) || []).length, 1);
});

test("keeps one generated line per source line", () => {
  const source = [
    "console.warn('careful');",
    "console.error('bad');",
    "const x = 1; console.log(x);",
    "if (true) {",
    "  throw new Error('line5');",
    "}",
  ].join("\n");
  const { code } = transformMain(source, JS_FILE);
  assert.equal(code.split("\n").length, source.split("\n").length);
});

test("top-level return and await are accepted in scripts", () => {
  const { code } = transformMain("const x = await Promise.resolve(1);\nreturn x;\n", JS_FILE);
  const compact = flat(code);
  assert.match(compact, /__easylog_value\(0,0,"x",x\)/);
  assert.match(compact, /return x;/);
});

test("is console-only by default: no value probes unless showValues is enabled", () => {
  const source = [
    "const hidden = 1;",
    "let other = 2;",
    'console.log("only this is logged", hidden);',
    "hidden + other;",
  ].join("\n");

  const consoleOnly = transformMainRaw(source, JS_FILE);
  assert.doesNotMatch(consoleOnly.code, /__easylog_value|__easylog_log/);
  assert.match(consoleOnly.code, /console\.log\("only this is logged",hidden\)/);

  // TypeScript stripping, module conversion and syntax errors still work.
  const ts = transformMainRaw(
    'import { x } from "./x";\nconst n: number = 1;\nconsole.log(x, n);\n',
    TS_FILE,
  );
  assert.doesNotMatch(ts.code, /: number/);
  assert.match(ts.code, /require\("\.\/x"\)/);
  assert.doesNotMatch(ts.code, /__easylog_/);
  assert.throws(
    () => transformMainRaw("const broken = ;\n", JS_FILE),
    (error) => error instanceof EasyLogSyntaxError,
  );
});
