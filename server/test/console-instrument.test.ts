import test from "node:test";
import assert from "node:assert/strict";

import { BASH_PRELUDE_LINES, instrumentBash } from "../src/bash-instrument";
import { markedLogEvents } from "../src/console-events";
import { instrumentGo } from "../src/go-instrument";
import { instrumentJava } from "../src/java-instrument";
import { instrumentKotlin } from "../src/kotlin-instrument";
import { instrumentPhpSource } from "../src/php-instrument";
import { instrumentRust } from "../src/rust-instrument";
import { instrumentSwift } from "../src/swift-instrument";
import { preparePhpSource } from "../src/worker/php-backend";
import type { RunnerEvent } from "../src/event-limiter";

function summary(events: RunnerEvent[]): Array<[string, number, string]> {
  return events.map((event) => [event.kind, event.line, event.preview]);
}

function lineCount(text: string): number {
  return text.split("\n").length;
}

test("markedLogEvents: attributes output to marker lines and flushes partial lines", () => {
  assert.deepEqual(summary(markedLogEvents("boot\n\x1eL3\nfirst\n\x1eL5\npart\x1eL6\nial\n\x1eL8\nlast")), [
    ["log", 0, "boot"],
    ["log", 2, "first"],
    ["log", 4, "part"],
    ["log", 5, "ial"],
    ["log", 7, "last"],
  ]);
  assert.deepEqual(summary(markedLogEvents("\x1eL2\n\x1eL4\nhello\n")), [["log", 3, "hello"]]);
  assert.deepEqual(summary(markedLogEvents("plain\n", 7)), [["log", 7, "plain"]]);
  assert.deepEqual(summary(markedLogEvents("")), []);
});

test("Java instrumenter: rewrites prints on their line without touching comments or strings", () => {
  const source = [
    "public class Main {",
    "    static void run() {",
    '        // System.out.println("skip");',
    '        String s = "System.out.println(\\"skip\\")";',
    '        System.out.println("a");',
    '        System.out.print("b");',
    "        System.out.println();",
    '        System.out.printf("c=%d%n", 3);',
    "    }",
    "}",
    "",
  ].join("\n");
  const output = instrumentJava(source);
  const body = output.slice(0, output.indexOf("\nfinal class __EasyLog"));
  assert.equal(lineCount(body), lineCount(source));
  assert.ok(body.includes("// System.out.println(\"skip\");"));
  assert.ok(body.includes('String s = "System.out.println(\\"skip\\")";'));
  assert.ok(body.includes('__EasyLog.println(5, "a");'));
  assert.ok(body.includes('__EasyLog.print(6, "b");'));
  assert.ok(body.includes("__EasyLog.println(7);"), "empty println consumes its closing paren");
  assert.ok(body.includes('__EasyLog.printf(8, "c=%d%n", 3);'));
  assert.ok(output.includes('System.out.print("\\u001eL" + line + "\\n");'));
  assert.equal(instrumentJava('class Main { String s = "System.out.println(1)"; }\n'), 'class Main { String s = "System.out.println(1)"; }\n');
});

test("Go instrumenter: rewrites fmt prints and handles aliases and empty calls", () => {
  const source = [
    "package main",
    "",
    'import "fmt"',
    "",
    "func main() {",
    '    fmt.Println("a", 1)',
    '    fmt.Print("b")',
    "    fmt.Println()",
    '    _ = "fmt.Println(\\"skip\\")" // fmt.Println("skip")',
    "}",
    "",
  ].join("\n");
  const output = instrumentGo(source);
  const body = output.slice(0, output.indexOf("\nfunc __easylog_mark"));
  assert.equal(lineCount(body), lineCount(source));
  assert.ok(body.includes('__easylog_println(6, "a", 1)'));
  assert.ok(body.includes('__easylog_print(7, "b")'));
  assert.ok(body.includes("__easylog_println(8)\n"), "empty Println takes only the line");
  assert.ok(body.includes('_ = "fmt.Println(\\"skip\\")" // fmt.Println("skip")'));
  assert.ok(output.includes('func __easylog_mark(line int) { fmt.Printf("\\x1eL%d\\n", line) }'));

  const aliased = instrumentGo('package main\n\nimport f "fmt"\n\nfunc main() {\n\tf.Println("x")\n}\n');
  assert.ok(aliased.includes('__easylog_println(6, "x")'));
  assert.ok(aliased.includes("f.Printf"));
  assert.ok(aliased.includes("f.Println(a...)"));

  const grouped = instrumentGo('package main\n\nimport (\n\t"fmt"\n\t"strings"\n)\n\nfunc main() {\n\tfmt.Println(strings.Repeat("-", 3))\n}\n');
  assert.ok(grouped.includes("__easylog_println(9, strings.Repeat"));
  assert.ok(grouped.includes("fmt.Printf"));

  const noFmt = 'package main\n\nfunc main() {\n\tprintln("builtin")\n}\n';
  assert.equal(instrumentGo(noFmt), noFmt);
});

test("Kotlin instrumenter: rewrites println/print and appends helpers after user code", () => {
  const source = [
    "fun main() {",
    '    // println("skip")',
    '    val s = "println(\\"skip\\")"',
    '    println("a")',
    '    print("b")',
    "    println()",
    '    System.out.println("c")',
    '    val sb = StringBuilder(); sb.println("member")',
    "}",
    "",
  ].join("\n");
  const output = instrumentKotlin(source);
  const body = output.slice(0, output.indexOf("\nfun __easylog_mark"));
  assert.equal(lineCount(body), lineCount(source));
  assert.ok(body.includes("// println(\"skip\")"));
  assert.ok(body.includes('val s = "println(\\"skip\\")"'));
  assert.ok(body.includes('__easylog_println(4, "a")'));
  assert.ok(body.includes('__easylog_print(5, "b")'));
  assert.ok(body.includes("__easylog_println(6)\n"), "empty println consumes its closing paren");
  assert.ok(body.includes('__easylog_println(7, "c")'));
  assert.ok(body.includes('sb.println("member")'), "member calls are untouched");
  assert.ok(output.includes('fun __easylog_mark(line: Int) { kotlin.io.print("\\u001eL" + line + "\\n") }'));
  assert.equal(instrumentKotlin('fun main() { val s = "println(1)" }\n'), 'fun main() { val s = "println(1)" }\n');
});

test("Swift instrumenter: wraps print calls on the same line and skips declarations", () => {
  const source = [
    '// print("skip")',
    'let text = "print(\\"skip\\")"',
    'print("a")',
    'print("b", terminator: "")',
    "print()",
    'func print(_ value: String) { }',
    'debugPrint("skip")',
    "",
  ].join("\n");
  const output = instrumentSwift(source);
  assert.equal(lineCount(output), lineCount(source));
  assert.ok(output.includes('// print("skip")'));
  assert.ok(output.includes('let text = "print(\\"skip\\")"'));
  assert.ok(output.includes('({ print("\\u{1e}L3"); print("a") })()'));
  assert.ok(output.includes('({ print("\\u{1e}L4"); print("b", terminator: "") })()'));
  assert.ok(output.includes('({ print("\\u{1e}L5"); print() })()'));
  assert.ok(output.includes("func print(_ value: String) { }"));
  assert.ok(output.includes('debugPrint("skip")'));
});

test("Rust instrumenter: wraps println!/print! invocations without shifting lines", () => {
  const source = [
    "fn main() {",
    '    // println!("skip");',
    '    let a = "println!(\\"skip\\")";',
    '    let b = r#"print!("skip")"#;',
    '    println!("a");',
    '    print!("b");',
    "    println!();",
    "    std::println!();",
    "    my_println!();",
    "}",
    "",
  ].join("\n");
  const output = instrumentRust(source);
  assert.equal(lineCount(output), lineCount(source));
  assert.ok(output.includes('// println!("skip");'));
  assert.ok(output.includes('let a = "println!(\\"skip\\")";'));
  assert.ok(output.includes('let b = r#"print!("skip")"#;'));
  assert.ok(output.includes('{ print!("\\x1eL5\\n"); println!("a") };'));
  assert.ok(output.includes('{ print!("\\x1eL6\\n"); print!("b") };'));
  assert.ok(output.includes('{ print!("\\x1eL7\\n"); println!() };'));
  assert.ok(output.includes('{ print!("\\x1eL8\\n"); std::println!() };'));
  assert.ok(output.includes("    my_println!();"));

  const nested = instrumentRust('fn main() {\n    println!("{}", { print!("x"); 1 });\n}\n');
  assert.equal(lineCount(nested), 4);
  assert.ok(nested.includes('{ print!("\\x1eL2\\n"); println!("{}", { print!("x"); 1 }) };'));
});

test("Bash instrumenter: prepends a prelude that leaves source lines predictable", () => {
  const source = 'echo "a"\necho "b"\n';
  const output = instrumentBash(source);
  assert.equal(lineCount(output), lineCount(source) + BASH_PRELUDE_LINES);
  assert.ok(output.endsWith(source));
  assert.ok(output.includes("exec 9>&1"));
  assert.ok(output.includes("set -T"));
  assert.ok(output.includes("BASH_SUBSHELL"));
  assert.ok(output.includes(`$((LINENO - ${BASH_PRELUDE_LINES}))`));
  assert.equal(BASH_PRELUDE_LINES, 3);
});

test("PHP instrumenter: injects a newline-free prelude without shifting lines", () => {
  const plain = instrumentPhpSource(preparePhpSource("echo 1;"));
  assert.equal(lineCount(plain), 1);
  assert.ok(plain.startsWith("<?php declare(ticks=1);function __easylog_tick()"));
  assert.ok(plain.endsWith("echo 1;"));

  const tagged = "<?php\necho \"a\\n\";\necho \"b\\n\";\n";
  const instrumented = instrumentPhpSource(tagged);
  assert.equal(lineCount(instrumented), lineCount(tagged));
  assert.ok(instrumented.startsWith("<?php declare(ticks=1);"));
  assert.ok(instrumented.endsWith("\necho \"a\\n\";\necho \"b\\n\";\n"));

  const strict = "<?php\ndeclare(strict_types=1);\necho \"x\";\n";
  const strictOut = instrumentPhpSource(strict);
  assert.equal(lineCount(strictOut), lineCount(strict));
  const strictIndex = strictOut.indexOf("declare(strict_types=1);");
  const ticksIndex = strictOut.indexOf("declare(ticks=1);");
  assert.ok(strictIndex >= 0 && ticksIndex > strictIndex, "strict_types stays the first statement");

  const shortEcho = "<?= \"value\" ?>";
  const shortOut = instrumentPhpSource(shortEcho);
  assert.equal(lineCount(shortOut), lineCount(shortEcho));
  assert.ok(shortOut.endsWith(shortEcho));
  assert.ok(shortOut.startsWith("<?php "));
});
