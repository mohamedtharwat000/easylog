import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { compileErrorEvents, programEvents } from "../src/c-output";
import { instrumentC } from "../src/c-instrument";
import { cRuntimePrelude } from "../src/c-runtime-script";
import { instrumentLua } from "../src/lua-instrument";
import { ensureRuntime } from "../src/runtimes/cache";
import { probeCommand, resolveSystemTool } from "../src/runtimes/system";

function countLines(text: string): number {
  return text.split("\n").length;
}

/** The instrumented user source without the prepended runtime prelude. */
function cBody(instrumented: string, language: "c" | "cpp"): string {
  const prelude = cRuntimePrelude(language);
  assert.ok(instrumented.startsWith(prelude), "prelude is prepended verbatim");
  return instrumented.slice(prelude.length);
}

test("Lua instrumentation adds probes for declarations, assignments, and expression statements", () => {
  const source = [
    "local x = 1",
    "x = x + 1",
    "local a, b = 2, 3",
    "local _ = 9",
    'print("x", x)',
    "x + 1",
    "if x > 0 then",
    "  y = 4",
    "end",
    "local function add(p, q)",
    "  local sum = p + q",
    "  return sum",
    "end",
    "add(2, 3)",
    "",
  ].join("\n");
  const instrumented = instrumentLua(source, true);

  assert.equal(countLines(instrumented), countLines(source), "line numbers are preserved");
  assert.match(instrumented, /local x = 1; __easylog_probe\(0, "x", x\);/);
  assert.match(instrumented, /x = x \+ 1; __easylog_probe\(1, "x", x\);/);
  assert.match(
    instrumented,
    /local a, b = 2, 3; __easylog_probe\(2, "a", a\); __easylog_probe\(2, "b", b\);/,
  );
  assert.doesNotMatch(instrumented, /"_"/, "the discard variable is not probed");
  assert.doesNotMatch(instrumented, /__easylog_probe\(5, "", \(print/, "print calls are not probed");
  assert.match(instrumented, /__easylog_probe\(5, "", \(x \+ 1\)\);/);
  assert.match(instrumented, /local sum = p \+ q; __easylog_probe\(10, "sum", sum\);/);
  assert.match(instrumented, /__easylog_probe\(13, "", \(add\(2, 3\)\)\);/);
  assert.equal(instrumentLua(source, false), source, "console-only leaves the source untouched");
});

test("Lua instrumentation handles table assignments, loops, and long strings", () => {
  const source = [
    "local config = { name = 'Ada', items = { 1, 2 } }",
    "config.name = 'Grace'",
    "for i = 1, 2 do",
    "  config.items[i] = i * 10",
    "end",
    "local text = [[line one",
    "line two]]",
    'local quote = "-- not a comment"',
    "",
  ].join("\n");
  const instrumented = instrumentLua(source, true);
  assert.equal(countLines(instrumented), countLines(source));
  assert.match(
    instrumented,
    /local config = \{ name = 'Ada', items = \{ 1, 2 \} \}; __easylog_probe\(0, "config", config\);/,
  );
  assert.match(
    instrumented,
    /config\.name = 'Grace'; __easylog_probe\(1, "config\.name", config\.name\);/,
  );
  assert.match(
    instrumented,
    /config\.items\[i\] = i \* 10; __easylog_probe\(3, "config\.items\[i\]", config\.items\[i\]\);/,
  );
  assert.match(instrumented, /\]\]; __easylog_probe\(5, "text", text\);/);
  assert.match(instrumented, /__easylog_probe\(7, "quote", quote\);/);
});

test("C instrumentation keeps line numbers and inserts markers plus probes", () => {
  const source = [
    "#include <stdio.h>",
    "",
    "int main(void) {",
    "  int x = 5, y = 7;",
    '  const char *name = "Ada";',
    "  x = x + 1;",
    "  x++;",
    '  printf("%d\\n", x);',
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const body = cBody(instrumentC(source, "c", true), "c");
  assert.equal(countLines(body), countLines(source), "line numbers are preserved");

  assert.match(body, /__easylog_line\(4\); int x = 5, y = 7; __easylog_probe\(4, "x", \(x\)\); __easylog_probe\(4, "y", \(y\)\);/);
  assert.match(body, /__easylog_line\(5\); const char \*name = "Ada"; __easylog_probe_ptr\(5, "name", \(name\)\);/);
  assert.match(body, /__easylog_line\(6\); x = x \+ 1; __easylog_probe\(6, "x", \(x\)\);/);
  assert.match(body, /__easylog_line\(7\); x\+\+; __easylog_probe\(7, "x", \(x\)\);/);
  assert.doesNotMatch(body, /__easylog_probe\w*\(8, "printf"/);
  assert.match(body, /__easylog_line\(9\); return 0;/);

  const consoleOnly = cBody(instrumentC(source, "c", false), "c");
  assert.equal(countLines(consoleOnly), countLines(source));
  assert.doesNotMatch(consoleOnly, /__easylog_probe/);
  assert.match(consoleOnly, /__easylog_line\(4\);/);
});

test("C instrumentation wraps single-statement control bodies and handles structs, arrays, and pointers", () => {
  const source = [
    "int main(void) {",
    "  int total = 0;",
    "  int arr[3] = {1, 2, 3};",
    "  int *ptr = &total;",
    "  if (total == 0) total = 1; else total = 2;",
    "  for (int i = 0; i < 3; i++) total += arr[i];",
    "  while (total > 100) total--;",
    "  struct Point { int x; int y; } point = {1, 2};",
    "  switch (total) { case 1: total = 2; break; default: break; }",
    "  return total;",
    "}",
    "",
  ].join("\n");
  const body = cBody(instrumentC(source, "c", true), "c");
  assert.equal(countLines(body), countLines(source));

  assert.match(
    body,
    /__easylog_line\(5\); if \(total == 0\) \{ __easylog_line\(5\); total = 1; __easylog_probe\(5, "total", \(total\)\); \} else \{ __easylog_line\(5\); total = 2; __easylog_probe\(5, "total", \(total\)\); \}/,
  );
  assert.match(
    body,
    /for \(int i = 0; i < 3; i\+\+\) \{ __easylog_line\(6\); total \+= arr\[i\]; __easylog_probe\(6, "total", \(total\)\); \}/,
  );
  assert.match(
    body,
    /while \(total > 100\) \{ __easylog_line\(7\); total--; __easylog_probe\(7, "total", \(total\)\); \}/,
  );
  assert.match(body, /__easylog_probe\(8, "point", \(point\)\);/);
  assert.match(body, /__easylog_line\(9\); switch \(total\) \{ case 1: __easylog_line\(9\); total = 2;/);
  assert.match(body, /__easylog_probe_array\(3, "arr", arr\);/);
  assert.match(body, /__easylog_probe_ptr\(4, "ptr", \(ptr\)\);/);
});

test("C++ instrumentation probes values, arrays, and references without breaking lambdas", () => {
  const source = [
    "#include <iostream>",
    "#include <string>",
    "#include <vector>",
    "",
    "int main() {",
    "  int x = 5;",
    '  std::string name = "Ada";',
    "  std::vector<int> nums = {1, 2, 3};",
    "  int arr[3] = {1, 2, 3};",
    "  int &ref = x;",
    "  auto lambda = [](int value) { return value + 1; };",
    "  if (x == 5) {",
    "    x = lambda(x);",
    "  }",
    "  std::cout << name << x << std::endl;",
    "  return 0;",
    "}",
    "",
  ].join("\n");
  const body = cBody(instrumentC(source, "cpp", true), "cpp");
  assert.equal(countLines(body), countLines(source));
  assert.match(body, /__easylog_probe\(6, "x", \(x\)\);/);
  assert.match(body, /__easylog_probe\(7, "name", \(name\)\);/);
  assert.match(body, /__easylog_probe\(8, "nums", \(nums\)\);/);
  assert.match(body, /__easylog_probe\(9, "arr", \(arr\)\);/);
  assert.match(body, /__easylog_probe\(10, "ref", \(ref\)\);/);
  assert.doesNotMatch(body, /__easylog_probe\(11, "lambda"/);
  assert.match(body, /__easylog_probe\(13, "x", \(x\)\);/);
  assert.doesNotMatch(body, /"value"/, "lambda parameters are not probed");
});

test("programEvents parses line markers, probes, stdout, stderr, and exit status", () => {
  const stdout = [
    "\x1eL4",
    "before\n",
    "\x1eL6",
    "a\tb\n",
    "\x1eV6\tname\tAda\tAda",
    "\x1eV7\titems\t[1, 2]\t[1, 2]",
    "\x1eV8\ttext\tline1\\nline2\tline1\\nline2\\tend",
    "",
  ].join("\n");
  const events = programEvents({
    stdout,
    stderr: "warning: something\n",
    exitCode: 2,
    language: "c",
  });

  const logs = events.filter((event) => event.kind === "log");
  assert.deepEqual(
    logs.map((event) => [event.line, event.text]),
    [
      [3, "before"],
      [5, "a\tb"],
    ],
  );
  const values = events.filter((event) => event.kind === "value");
  assert.deepEqual(
    values.map((event) => [event.line, event.name, event.preview, event.text, event.textLanguage]),
    [
      [5, "name", "name = Ada", "Ada", "c"],
      [6, "items", "items = [1, 2]", "[1, 2]", "c"],
      [7, "text", "text = line1 ⏎ line2", "line1\nline2\tend", "c"],
    ],
  );
  const errors = events.filter((event) => event.kind === "error");
  assert.equal(errors.length, 2);
  assert.equal(errors[0].line, 5);
  assert.equal(errors[0].preview, "warning: something");
  assert.equal(errors[1].line, 5);
  assert.match(errors[1].preview, /exited with code 2/);

  const signaled = programEvents({
    stdout: "\x1eL2\n",
    stderr: "",
    exitCode: null,
    signal: "SIGSEGV",
    language: "cpp",
  });
  assert.equal(signaled.length, 1);
  assert.equal(signaled[0].line, 1);
  assert.match(signaled[0].preview, /SIGSEGV/);
});

test("programEvents caps noisy output like the JavaScript and Python runners", () => {
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n") + "\n";
  const events = programEvents({ stdout: `\x1eL1\n${lines}`, stderr: "", exitCode: 0, language: "c" });
  const logs = events.filter((event) => event.kind === "log");
  const notices = events.filter((event) => event.kind === "info");
  assert.equal(logs.length, 40);
  assert.equal(notices.length, 1);
  assert.match(notices[0].preview, /suppressed/);
});

test("compileErrorEvents groups diagnostics, strips instrumentation, and maps to 0-based lines", () => {
  const diagnostics = [
    "/tmp/main.c:3:31: error: expected ';' at end of declaration",
    "    3 |   __easylog_line(3); int x = 5 __easylog_probe(3, \"x\", (x));",
    "      |                               ^",
    "      |                               ;",
    "/tmp/main.c:3:31: note: to match this '('",
    "/tmp/main.c:5:3: warning: unused variable 'y' [-Wunused-variable]",
    "/tmp/main.c:7:5: fatal error: 'missing.h' file not found",
    "    7 |     __easylog_line(7); #include <missing.h>",
    "      |     ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~",
    "2 errors generated.",
    "",
  ].join("\n");
  const events = compileErrorEvents(diagnostics);
  assert.equal(events.length, 2);
  assert.equal(events[0].line, 2);
  assert.equal(events[0].preview, "error: expected ';' at end of declaration");
  assert.doesNotMatch(events[0].text, /__easylog_line|__easylog_probe/);
  assert.match(events[0].text, /int x = 5/);
  assert.match(events[0].text, /expected ';'/);
  assert.equal(events[1].line, 6);
  assert.equal(events[1].preview, "error: 'missing.h' file not found");

  const ansi = compileErrorEvents("\u001b[1m/tmp/a.cpp:1:1: \u001b[31merror: \u001b[0mbad\u001b[0m\n");
  assert.equal(ansi.length, 1);
  assert.equal(ansi[0].line, 0);
  assert.equal(ansi[0].preview, "error: bad");

  // Clang and GCC on Windows emit drive-letter paths; the drive colon must not
  // be mistaken for the line-number separator.
  const windows = compileErrorEvents(
    "C:\\Users\\Ada\\AppData\\Local\\Temp\\easylog-c-1\\main.c:4:9: error: use of undeclared identifier 'x'\r\n" +
      "    4 |   int y = x;\r\n" +
      "      |           ^\r\n" +
      "1 error generated.\r\n",
  );
  assert.equal(windows.length, 1);
  assert.equal(windows[0].line, 3);
  assert.equal(windows[0].preview, "error: use of undeclared identifier 'x'");
  assert.match(windows[0].text, /^C:\\Users\\Ada\\AppData/);

  const fallback = compileErrorEvents("linker exploded");
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].preview, "Compilation failed");
  assert.match(fallback[0].text, /linker exploded/);
});

function makeExecutable(dir: string, name: string, script: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

test("resolveSystemTool validates candidates, reports broken overrides, and never caches overrides", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-tool-"));
  try {
    makeExecutable(dir, "good-tool", "#!/bin/sh\necho tool 1.0\n");
    makeExecutable(dir, "bad-tool", "#!/bin/sh\nexit 3\n");
    const validate = (command: string) => probeCommand(command, ["--version"]).ok;

    const missing = resolveSystemTool({
      envName: "EASYLOG_TEST_TOOL",
      names: ["missing-tool", "good-tool"],
      label: "test tool",
      missingMessage: "no test tool",
      validate,
      env: { PATH: dir },
      platform: "linux",
    });
    assert.deepEqual(missing, { ok: true, command: path.join(dir, "good-tool") });

    const nothing = resolveSystemTool({
      envName: "EASYLOG_TEST_TOOL",
      names: ["bad-tool"],
      label: "test tool",
      missingMessage: "no test tool",
      validate,
      env: { PATH: dir },
      platform: "linux",
    });
    assert.deepEqual(nothing, { ok: false, configured: false, error: "no test tool" });

    const missingOverride = resolveSystemTool({
      envName: "EASYLOG_TEST_TOOL",
      names: ["good-tool"],
      label: "test tool",
      missingMessage: "no test tool",
      validate,
      env: { PATH: dir, EASYLOG_TEST_TOOL: path.join(dir, "does-not-exist") },
      platform: "linux",
    });
    assert.equal(missingOverride.ok, false);
    assert.equal(missingOverride.configured, true);
    assert.match(missingOverride.error, /not an executable file/);

    const invalidOverride = resolveSystemTool({
      envName: "EASYLOG_TEST_TOOL",
      names: ["good-tool"],
      label: "test tool",
      missingMessage: "no test tool",
      validate,
      env: { PATH: dir, EASYLOG_TEST_TOOL: path.join(dir, "bad-tool") },
      platform: "linux",
    });
    assert.equal(invalidOverride.ok, false);
    assert.equal(invalidOverride.configured, true);
    assert.match(invalidOverride.error, /not a working test tool/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSystemTool appends .exe on Windows for PATH discovery and overrides", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-tool-win-"));
  try {
    const clang = makeExecutable(dir, "clang.exe", "#!/bin/sh\necho clang 1.0\n");
    const validate = () => true;
    const base = {
      envName: "EASYLOG_CC",
      label: "C compiler",
      missingMessage: "no C compiler",
      validate,
      platform: "win32" as const,
    };

    const discovered = resolveSystemTool({
      ...base,
      names: ["clang", "gcc", "cc"],
      env: { PATH: dir },
    });
    assert.deepEqual(discovered, { ok: true, command: clang });

    const alreadySuffixed = resolveSystemTool({
      ...base,
      names: ["clang.exe", "gcc.exe"],
      env: { PATH: dir },
    });
    assert.deepEqual(alreadySuffixed, { ok: true, command: clang }, "names ending in .exe are not doubled");

    const overrideWithoutExtension = resolveSystemTool({
      ...base,
      names: ["clang"],
      env: { PATH: "", EASYLOG_CC: path.join(dir, "clang") },
    });
    assert.deepEqual(overrideWithoutExtension, { ok: true, command: clang });

    const missing = resolveSystemTool({
      ...base,
      names: ["gcc", "cc"],
      env: { PATH: dir },
    });
    assert.equal(missing.ok, false);

    const posix = resolveSystemTool({
      ...base,
      platform: "linux",
      names: ["clang"],
      env: { PATH: dir },
      // Ignore system compilers in the extra macOS/Linux search directories.
      validate: (command) => command.startsWith(dir + path.sep),
    });
    assert.equal(posix.ok, false, "Windows .exe files are not picked up on POSIX");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTarGz(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write("0000644\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header.write("0", 156, 1, "ascii");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

test("runtime cache extracts verified archives, reuses completed installs, and rejects corrupt downloads", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-cache-"));
  try {
    const archive = makeTarGz({
      "package/package.json": '{"name":"demo"}\n',
      "package/index.js": "module.exports = 1;\n",
    });
    const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
    const definition = {
      id: "demo" as never,
      version: "1.0.0",
      label: "Demo",
      downloadBytes: archive.length,
      packages: [
        { name: "demo", version: "1.0.0", tarball: "https://example.invalid/demo.tgz", integrity },
      ],
    };

    let fetches = 0;
    const fakeFetch = (async () => {
      fetches += 1;
      return new Response(archive, { status: 200 });
    }) as unknown as typeof fetch;

    const target = await ensureRuntime(definition, { root, fetchImpl: fakeFetch });
    assert.equal(fetches, 1);
    assert.equal(target, path.join(root, "demo", "1.0.0"));
    assert.equal(
      fs.readFileSync(path.join(target, "node_modules", "demo", "index.js"), "utf8"),
      "module.exports = 1;\n",
    );
    assert.ok(fs.existsSync(path.join(target, "runtime.json")));

    const again = await ensureRuntime(definition, { root, fetchImpl: fakeFetch });
    assert.equal(again, target);
    assert.equal(fetches, 1, "completed cache is reused without downloading");

    const broken = {
      ...definition,
      version: "2.0.0",
      packages: [
        { ...definition.packages[0], version: "2.0.0", integrity: "sha512-AAAA" },
      ],
    };
    await assert.rejects(() => ensureRuntime(broken, { root, fetchImpl: fakeFetch }), /checksum mismatch/);
    assert.equal(fs.existsSync(path.join(root, "demo", "2.0.0")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
