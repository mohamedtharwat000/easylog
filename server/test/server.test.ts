import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import {
  LspClient,
  diagnosticText,
  findDiagnostic,
  makeProject,
  requireDiagnostic,
  sleep,
} from "./helpers";
import type { InlayHintInfo, LspDiagnostic } from "./helpers";

interface WithClientOptions {
  project?: string;
  files?: Record<string, string>;
  env?: Record<string, string | undefined>;
  useServerDefaults?: boolean;
  initializationOptions?: Record<string, unknown>;
}

async function withClient(t: TestContext, options: WithClientOptions = {}) {
  const project = options.project || makeProject(options.files || {});
  const client = new LspClient({ cwd: project, env: options.env });
  t.after(async () => {
    await client.stop();
    fs.rmSync(project, { recursive: true, force: true });
  });
  // Most tests exercise the opt-in value probes, so enable showValues unless a
  // test asks for the server defaults explicitly.
  const initializationOptions = options.useServerDefaults
    ? options.initializationOptions
    : { showValues: true, ...(options.initializationOptions || {}) };
  const initResult = await client.initialize(initializationOptions);
  return { client, project, initResult };
}

function lineLength(text: string, line: number): number {
  return text.split(/\r?\n/)[line].length;
}

function lastDiagnostics(client: LspClient, uri: string): LspDiagnostic[] {
  const snapshot = client.diagnostics.get(uri);
  assert.ok(snapshot, `diagnostics snapshot present for ${uri}`);
  return snapshot.diagnostics;
}

const PAUSE_SCRIPT = path.join(__dirname, "..", "..", "bin", "easylog-toggle");

function makePauseDir(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "easylog-pause-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Sibling `disabled` marker lives next to the paused directory.
  return path.join(root, "paused");
}

function pauseCli(pauseDir: string, ...args: string[]): string {
  return execFileSync(process.execPath, [PAUSE_SCRIPT, ...args], {
    env: { ...process.env, EASYLOG_PAUSE_DIR: pauseDir },
    encoding: "utf8",
  });
}

function startFile(pauseDir: string, filePath: string): string {
  return pauseCli(pauseDir, "start-file", filePath);
}

function stopFile(pauseDir: string, filePath: string): string {
  return pauseCli(pauseDir, "stop-file", filePath);
}

function startGlobal(pauseDir: string): string {
  return pauseCli(pauseDir, "start-global");
}

function stopGlobal(pauseDir: string): string {
  return pauseCli(pauseDir, "stop-global");
}

function preview(diag: LspDiagnostic): string {
  return String(diag.message).split("\n")[0];
}

function childPids(pid: number | undefined): number[] {
  if (pid === undefined) return [];
  try {
    const output = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim();
    return output ? output.split(/\s+/).map(Number) : [];
  } catch {
    return [];
  }
}

test("initialize advertises full sync and server info", async (t) => {
  const { initResult } = await withClient(t);
  assert.equal(initResult.serverInfo.name, "easylog");
  assert.equal(initResult.capabilities.hoverProvider, undefined);
  assert.equal(initResult.capabilities.inlayHintProvider, undefined);
  assert.equal(initResult.capabilities.textDocumentSync.openClose, true);
  assert.equal(initResult.capabilities.textDocumentSync.change, 1);
});

test("inlay-hint presentation exposes value output as hoverable hints with Markdown tooltips", async (t) => {
  const { client, project, initResult } = await withClient(t, {
    initializationOptions: { inlineHints: true, debounceMs: 20 },
  });
  assert.equal(initResult.capabilities.inlayHintProvider, true);

  const file = path.join(project, "hints.js");
  const source = [
    "const count = 2;",
    'console.log("value", count);',
    "const doubled = [1, 2, 3].map((n) => n * 2);",
    'console.log("doubled:", doubled);',
    'throw new Error("boom");',
  ].join("\n");
  const uri = client.didOpen(file, source);

  // Error lines stay diagnostics; value lines publish no value diagnostics in
  // this presentation mode.
  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && diags[0].severity === 1,
    { minVersion: 0 },
  );
  assert.equal(snapshot.diagnostics[0].code, "easylog-error");
  assert.equal(snapshot.diagnostics[0].range.start.line, 4);
  assert.ok(client.inlayRefreshCount > 0, "server asked the client to refresh inlay hints");

  let hints: InlayHintInfo[] = [];
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    hints = await client.inlayHints(uri);
    if (hints.length === 4) break;
    await sleep(25);
  }
  assert.equal(hints.length, 4);
  assert.deepEqual(
    hints.map((hint) => hint.label),
    ["count = 2", "value 2", "doubled = [ 2, 4, 6 ]", "doubled: [ 2, 4, 6 ]"],
  );

  for (let line = 0; line < 4; line += 1) {
    const hint = hints.find((item) => item.position.line === line);
    assert.ok(hint, `hint present for line ${line}`);
    assert.equal(hint.position.line, line);
    assert.equal(hint.position.character, lineLength(source, line));
    assert.equal(hint.paddingLeft, true);
    assert.equal(hint.paddingRight, false);
    assert.equal(hint.tooltip.kind, "markdown");
    assert.ok(
      hint.tooltip.value.startsWith("**EasyLog** · `") && !hint.tooltip.value.includes("[object "),
      "tooltip header shows the Object.prototype.toString type name",
    );
    assert.ok(
      !hint.tooltip.value.includes(`\`${hint.label}\``),
      "tooltip does not repeat the inline preview",
    );
  }

  const types = [
    "Number",
    "String · Number",
    "Array",
    "String · Array",
  ];
  for (let line = 0; line < 4; line += 1) {
    const hint = hints.find((item) => item.position.line === line);
    assert.ok(hint);
    assert.ok(
      hint.tooltip.value.startsWith(`**EasyLog** · \`${types[line]}\`\n\n\`\`\``),
      `line ${line} header type: ${hint.tooltip.value}`,
    );
  }

  const doubledHint = hints.find((item) => item.position.line === 2);
  assert.ok(doubledHint, "doubled hint is present");
  assert.equal(
    doubledHint.tooltip.value,
    "**EasyLog** · `Array`\n\n```json\ndoubled = [\n  2,\n  4,\n  6\n]\n```",
  );

  // A range-limited request returns only hints in that line range.
  const scoped = await client.inlayHints(uri, {
    start: { line: 1, character: 0 },
    end: { line: 2, character: 1000 },
  });
  assert.deepEqual(
    scoped.map((hint) => hint.position.line),
    [1, 2],
  );

  // Clearing a stopped document also clears its hints.
  const pauseDir = makePauseDir(t);
  const stopped = await withClient(t, {
    initializationOptions: { inlineHints: true, debounceMs: 20 },
    env: { EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_PAUSE_POLL_MS: "20" },
  });
  const file2 = path.join(stopped.project, "stop-hints.js");
  const uri2 = stopped.client.didOpen(file2, "const hidden = 1;\n");
  await stopped.client.waitForDiagnostics(uri2, () => true);
  let initialHints = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    initialHints = await stopped.client.inlayHints(uri2);
    if (initialHints.length === 1) break;
    await sleep(25);
  }
  assert.equal(initialHints.length, 1);
  stopFile(pauseDir, file2);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await stopped.client.inlayHints(uri2)).length === 0) break;
    await sleep(25);
  }
  assert.deepEqual(await stopped.client.inlayHints(uri2), []);
});

test("shows values and console output as inline hint diagnostics", async (t) => {
  const { client, project } = await withClient(t);
  const file = path.join(project, "basic.js");
  const source = [
    "const count = 2;",
    "const items = [1, 2, 3];",
    "const doubled = items.map((n) => n * count);",
    'console.log("doubled", doubled);',
    "const total = doubled.reduce((a, b) => a + b, 0); console.log(total);",
    "items.length;",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 6, {
    minVersion: 1,
  });
  const diags = snapshot.diagnostics;

  assert.equal(diags.length, 6);
  for (const diag of diags) {
    assert.equal(diag.severity, 4, "hints use severity 4");
    assert.equal(diag.source, "EasyLog");
  }

  const firstLines = diags.map((diag) => diag.message.split("\n")[0]);
  assert.deepEqual(firstLines, [
    "count = 2",
    "items = [ 1, 2, 3 ]",
    "doubled = [ 2, 4, 6 ]",
    "doubled [ 2, 4, 6 ]",
    "total = 12  │  12",
    "3",
  ]);

  for (let line = 0; line < 6; line += 1) {
    const diag = requireDiagnostic(snapshot, line);
    assert.ok(diag, `diagnostic present for line ${line}`);
    assert.equal(diag.range.start.line, line);
    assert.equal(diag.range.end.line, line);
    assert.equal(diag.range.start.character, lineLength(source, line));
    assert.equal(diag.range.end.character, lineLength(source, line));
    assert.equal(diag.range.start.character, diag.range.end.character, "hint range is zero-width");
  }

  // The diagnostic message is MarkdownContent: inline shows the first line,
  // while the diagnostic dialog renders the full detail block.
  const grouped = requireDiagnostic(snapshot, 4);
  assert.equal((grouped.rawMessage as { kind?: string }).kind, "markdown");
  const detailLines = grouped.message.split("\n");
  assert.equal(detailLines[0], "total = 12  │  12");
  assert.ok(detailLines.includes("total = 12"));
  assert.ok(detailLines.includes("12"));
});

test("dialog headers report Object.prototype.toString types for logged values", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "types.js");
  const source = [
    "console.log([1, 2, 3]);",
    "console.log(new Map());",
    "console.log(new Date(0));",
    "console.log(null, 7n);",
    'class Tagged { get [Symbol.toStringTag]() { return "Custom"; } }',
    "console.log(new Tagged());",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 5);
  assert.equal(requireDiagnostic(snapshot, 0).data?.dataType, "Array");
  assert.equal(requireDiagnostic(snapshot, 1).data?.dataType, "Map");
  assert.equal(requireDiagnostic(snapshot, 2).data?.dataType, "Date");
  assert.equal(requireDiagnostic(snapshot, 3).data?.dataType, "Null · BigInt");
  assert.equal(requireDiagnostic(snapshot, 5).data?.dataType, "Custom");
});

test("defaults to console-only output and can opt into value probes", async (t) => {
  const { client, project } = await withClient(t, { useServerDefaults: true });
  const file = path.join(project, "console-only.js");
  const source = [
    'const hidden = "secret";',
    "const doubled = [1, 2].map((n) => n * 2);",
    'console.log("doubled:", doubled);',
    'console.warn("careful");',
    "hidden;",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const first = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.length === 2 &&
      diags.some((diag) => preview(diag) === "doubled: [ 2, 4 ]") &&
      diags.some((diag) => preview(diag) === "[warn] careful"),
    { minVersion: 1 },
  );
  assert.deepEqual(first.diagnostics.map((diag) => diag.range.start.line), [2, 3]);

  // Opting in at runtime brings the automatic value probes back.
  client.didChangeConfiguration({ showValues: true });
  const shown = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.length === 5 &&
      diags.some((diag) => preview(diag) === "hidden = 'secret'") &&
      diags.some((diag) => preview(diag) === "doubled = [ 2, 4 ]"),
    { afterSeq: first.seq },
  );
  assert.equal(requireDiagnostic(shown, 0).message.split("\n")[0], "hidden = 'secret'");
  assert.equal(requireDiagnostic(shown, 1).message.split("\n")[0], "doubled = [ 2, 4 ]");
  assert.equal(requireDiagnostic(shown, 2).message.split("\n")[0], "doubled: [ 2, 4 ]");
  assert.equal(requireDiagnostic(shown, 3).message.split("\n")[0], "[warn] careful");
  assert.equal(requireDiagnostic(shown, 4).message.split("\n")[0], "'secret'");
});

test("console-only default shows async TypeScript logs at their call line", async (t) => {
  const { client, project } = await withClient(t, { useServerDefaults: true });
  const file = path.join(project, "console-async.ts");
  const source = [
    "const secret: number = 41;",
    "setTimeout(() => {",
    '  console.log("later", secret + 1);',
    "}, 30);",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "later 42"),
    { minVersion: 1 },
  );
  assert.equal(snapshot.diagnostics.length, 1);
  assert.equal(requireDiagnostic(snapshot, 2).message.split("\n")[0], "later 42");
  assert.equal(findDiagnostic(snapshot, 0), undefined);
  assert.equal(findDiagnostic(snapshot, 1), undefined);
});

test("caps inline items and numbers overflow on busy lines", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "busy.js");
  const source = [
    "let a = 1, b = 2, c = 3, d = 4, e = 5, f = 6, g = 7;",
    'console.log("one"); console.log("two"); console.log("three");',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 2);
  const line0 = requireDiagnostic(snapshot, 0);
  const firstLine = line0.message.split("\n")[0];
  assert.match(firstLine, /a = 1  │  b = 2  │  c = 3  │  d = 4  │  e = 5  │  … \(\+2 more\)/);
  assert.ok(line0.message.split("\n").includes("f = 6"));
  assert.ok(line0.message.split("\n").includes("g = 7"));

  const line1 = requireDiagnostic(snapshot, 1);
  assert.equal(
    line1.message.split("\n")[0],
    "one  │  two  │  three",
  );
  assert.deepEqual(
    line1.message.split("\n").slice(1),
    ["", "```text", "one", "two", "three", "```"],
  );
});

test("diagnostic dialog shows the full expanded output as Markdown", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const longText = "x".repeat(300);
  const file = path.join(project, "dialog.js");
  const source = [
    'console.log("first line\\nsecond line");',
    `console.log(${JSON.stringify(longText)});`,
    'for (let n = 1; n <= 7; n += 1) console.log("n", n);',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 3);

  // Inline preview stays one collapsed line; the dialog has every line.
  const multiline = requireDiagnostic(snapshot, 0);
  assert.equal(preview(multiline), "first line ⏎ second line");
  assert.equal((multiline.rawMessage as { kind?: string }).kind, "markdown");
  assert.match(multiline.message, /```text\nfirst line\nsecond line\n```/);

  // Long output is truncated inline but complete in the dialog.
  const long = requireDiagnostic(snapshot, 1);
  assert.ok(preview(long).endsWith("…"));
  assert.ok(long.message.includes(longText));

  // Even when the inline preview caps at 5 items, the dialog lists all of them.
  const capped = requireDiagnostic(snapshot, 2);
  assert.match(preview(capped), /… \(\+2 more\)/);
  assert.ok(capped.message.includes("n 6"));
  assert.ok(capped.message.includes("n 7"));
});

test("dialog shows complete, pretty-printed arrays and JSON", async (t) => {
  const { client, project } = await withClient(t, {
    useServerDefaults: true,
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "pretty.js");
  const source = [
    "const numbers = Array.from({ length: 120 }, (_, i) => i + 1);",
    "console.log(numbers);",
    'console.log(JSON.stringify({ user: { name: "Ada", roles: ["admin", "editor"] }, entries: Array.from({ length: 80 }, (_, i) => ({ id: i, ok: true })) }));',
    'console.log("label", { a: 1, b: [1, 2, 3] });',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 3);

  // Compact inline preview stays capped, but the dialog has every array item.
  const arrayDiag = requireDiagnostic(snapshot, 1);
  assert.ok(preview(arrayDiag).length < 250);
  assert.match(arrayDiag.message, /```json\n\[\n  1,\n  2,\n/);
  assert.ok(arrayDiag.message.includes("\n  119,\n  120\n]"));
  assert.ok(!arrayDiag.message.includes("more items"));

  // JSON.stringify output is detected and beautified with every entry kept.
  const jsonDiag = requireDiagnostic(snapshot, 2);
  assert.match(jsonDiag.message, /```json\n\{\n  "user": \{\n    "name": "Ada",/);
  assert.ok(jsonDiag.message.includes('"entries": ['));
  assert.ok(jsonDiag.message.includes('"id": 79,'));
  assert.ok(jsonDiag.message.includes('"ok": true'));
  assert.ok(!jsonDiag.message.includes('\\"user\\"'));

  // Mixed console arguments use the JS highlighter and expand objects too.
  const mixedDiag = requireDiagnostic(snapshot, 3);
  assert.match(mixedDiag.message, /```js\nlabel \{\n  a: 1,\n  b: \[\n    1,\n    2,\n    3\n  \]\n\}/);
});

test("dialog falls back to JS inspection for non-JSON values and caps huge text", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, showValues: false },
  });
  const file = path.join(project, "exotic.js");
  const huge = "x".repeat(60000);
  const source = [
    'const cyclic = { name: "loop" }; cyclic.self = cyclic;',
    "console.log(cyclic);",
    'console.log({ when: new Date(0), map: new Map([["a", 1]]), big: 10n });',
    `console.log(${JSON.stringify(huge)});`,
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 3);

  const cyclic = requireDiagnostic(snapshot, 1);
  assert.match(
    cyclic.message,
    /```js\n<ref \*1> \{\n  name: 'loop',\n  self: \[Circular \*1\]\n\}/,
  );

  const exotic = requireDiagnostic(snapshot, 2);
  assert.match(exotic.message, /```js\n\{\n  when: 1970-01-01T00:00:00\.000Z,/);
  assert.ok(exotic.message.includes("Map(1)"));
  assert.ok(exotic.message.includes("10n"));

  // Extremely long output is bounded in the event/dialog with a clear notice.
  const capped = requireDiagnostic(snapshot, 3);
  assert.ok(preview(capped).endsWith("…"));
  assert.ok(capped.message.includes("\n… output truncated\n```"));
  assert.ok(capped.message.length < 51000);
});

test("value probe dialogs expand big values instead of using the preview", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "probe-dialog.js");
  const uri = client.didOpen(file, "const big = Array.from({ length: 90 }, (_, i) => i + 1);\n");

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 1);
  const diag = requireDiagnostic(snapshot, 0);
  assert.ok(preview(diag).endsWith("…"));
  assert.match(diag.message, /```json\nbig = \[\n  1,\n  2,\n/);
  assert.ok(diag.message.includes("\n  89,\n  90\n]"));
  assert.ok(!diag.message.includes("more items"));
});

test("dedupes identical inline output on the same line", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "dedupe.js");
  const source = 'console.log("same"); console.log("same"); console.log("other");';
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 1);
  assert.equal(snapshot.diagnostics[0].message.split("\n")[0], "same  │  other");
});

test("supports TypeScript syntax, classes, enums and generics", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "typed.ts");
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
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 4);
  assert.deepEqual(
    snapshot.diagnostics.map((diag) => diag.message.split("\n")[0]),
    [
      "user = { name: 'Ada', age: 36 }",
      "pair = [ 1, 2 ]",
      "greeting = 'Hello, Ada!'",
      "Hello, Ada! 1 [ 1, 2 ]",
    ],
  );
  assert.equal(findDiagnostic(snapshot, 0), undefined, "type-only lines produce no diagnostics");
});

test("transforms and runs TSX with a JSX runtime", async (t) => {
  const files = {
    "node_modules/react/package.json": JSON.stringify({
      name: "react",
      version: "0.0.0",
      main: "index.js",
    }),
    "node_modules/react/index.js":
      'module.exports = { createElement: () => { throw new Error("classic runtime should not be used"); } };\n',
    "node_modules/react/jsx-runtime.js":
      'function jsx(type, props) { return { type, props }; }\nmodule.exports = { jsx, jsxs: jsx, Fragment: Symbol.for("react.fragment") };\n',
  };
  const { client, project } = await withClient(t, {
    files,
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "component.tsx");
  const source = [
    'const name: string = "Zed";',
    'const element = <h1 className="title">Hello {name}</h1>;',
    'console.log(element.type, element.props.className, element.props.children);',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 3);
  const element = requireDiagnostic(snapshot, 1);
  assert.equal(
    element.message.split("\n")[0],
    "element = { type: 'h1', props: { className: 'title', children: [ 'Hello ', 'Zed' ] } }",
  );
  const log = requireDiagnostic(snapshot, 2);
  assert.equal(log.message.split("\n")[0], "h1 title [ 'Hello ', 'Zed' ]");
});

test("transforms and runs JSX (.jsx / javascriptreact) with a JSX runtime", async (t) => {
  const files = {
    "node_modules/react/package.json": JSON.stringify({
      name: "react",
      version: "0.0.0",
      main: "index.js",
    }),
    "node_modules/react/index.js":
      'module.exports = { createElement: () => { throw new Error("classic runtime should not be used"); } };\n',
    "node_modules/react/jsx-runtime.js":
      'function jsx(type, props) { return { type, props }; }\nmodule.exports = { jsx, jsxs: jsx, Fragment: Symbol.for("react.fragment") };\n',
  };
  const { client, project } = await withClient(t, {
    files,
    initializationOptions: { debounceMs: 30 },
  });
  const file = path.join(project, "component.jsx");
  const source = [
    'const name = "Zed";',
    'const element = <h1 className="title">Hello {name}</h1>;',
    "console.log(element.type, element.props.className, element.props.children);",
  ].join("\n");
  const uri = client.didOpen(file, source, { languageId: "javascriptreact" });

  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 3);
  const element = requireDiagnostic(snapshot, 1);
  assert.equal(
    element.message.split("\n")[0],
    "element = { type: 'h1', props: { className: 'title', children: [ 'Hello ', 'Zed' ] } }",
  );
  const log = requireDiagnostic(snapshot, 2);
  assert.equal(log.message.split("\n")[0], "h1 title [ 'Hello ', 'Zed' ]");
});

test("reports runtime errors as error diagnostics with a range and stack", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "boom.js");
  const source = [
    "const a = 1;",
    "const b = 2;",
    "const obj = null;",
    "obj.missing();",
    'console.log("unreachable");',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.severity === 1),
  );
  const hints = snapshot.diagnostics.filter((diag) => diag.severity === 4);
  assert.deepEqual(
    hints.map((diag) => diag.message.split("\n")[0]),
    ["a = 1", "b = 2", "obj = null"],
  );

  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.source, "EasyLog");
  assert.equal(error.range.start.line, 3);
  assert.ok(
    error.range.end.line > error.range.start.line || error.range.end.character > error.range.start.character,
    "error diagnostic has a non-empty range for the squiggle",
  );
  const firstLine = error.message.split("\n")[0];
  assert.match(firstLine, /^TypeError: Cannot read properties of null/);
  assert.match(error.message, /boom\.js/);
  assert.ok(!diagnosticText(snapshot).includes("unreachable"), "code after the throw did not run");
});

test("preserves multiline error messages before stack frames", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "multiline.js");
  const source = [
    'class MultilineError extends Error {',
    '  constructor() { super("first line\\nsecond line detail"); this.name = "MultilineError"; }',
    "}",
    "throw new MultilineError();",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.severity === 1),
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.range.start.line, 3);
  assert.match(error.message, /^MultilineError: first line/);
  assert.match(error.message, /second line detail/);
});

test("attributes errors to the right line when probes and logs share lines", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "line-map.js");
  const source = [
    'console.log("first"); console.log("second");',
    "const obj = {};",
    'console.log("value", obj.missing.deep);',
    "const after = 1;",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.severity === 1),
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.range.start.line, 2);
  assert.match(
    error.message.split("\n")[0],
    /^TypeError: Cannot read properties of undefined \(reading 'deep'\)/,
  );
  assert.ok(requireDiagnostic(snapshot, 0).message.includes("first"));
  assert.equal(requireDiagnostic(snapshot, 1).message.split("\n")[0], "obj = {}");
  assert.equal(requireDiagnostic(snapshot, 2).severity, 1);
  assert.equal(findDiagnostic(snapshot, 3), undefined, "statements after the error do not run");
});

test("reports syntax errors with a code frame", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "syntax.js");
  const source = ["const ok = 1;", "const broken = ;", "const after = 2;"].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.severity === 1 && /^SyntaxError:/.test(diag.message)),
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "syntax error diagnostic is present");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /^SyntaxError:/);
  assert.match(error.message, /const broken = ;/);
  assert.equal(findDiagnostic(snapshot, 0), undefined, "no code executes when parsing fails");
});

test("streams async output including timers and top-level await", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "async.js");
  const source = [
    'const start = "go";',
    'console.log("sync");',
    "setTimeout(() => {",
    '  console.log("timer fired");',
    "}, 60);",
    "async function work() {",
    "  await new Promise((resolve) => setTimeout(resolve, 80));",
    '  console.log("awaited");',
    "  return 42;",
    "}",
    "const answer = await work();",
    'console.log("answer", answer);',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => {
      const last = diags.find((diag) => diag.range.start.line === 11);
      return Boolean(last && last.message.includes("answer 42"));
    },
    { timeoutMs: 8000 },
  );

  assert.equal(requireDiagnostic(snapshot, 0).message.split("\n")[0], "start = 'go'");
  assert.equal(requireDiagnostic(snapshot, 1).message.split("\n")[0], "sync");
  assert.equal(requireDiagnostic(snapshot, 3).message.split("\n")[0], "timer fired");
  assert.equal(requireDiagnostic(snapshot, 7).message.split("\n")[0], "awaited");
  assert.equal(requireDiagnostic(snapshot, 10).message.split("\n")[0], "answer = 42");
  assert.equal(requireDiagnostic(snapshot, 11).message.split("\n")[0], "answer 42");
  assert.equal(
    snapshot.diagnostics.some((diag) => diag.severity === 1),
    false,
    "async run completes without error",
  );

  // Give the runner time to settle; nothing else (like a timeout notice) should appear.
  await sleep(150);
  const final = client.diagnostics.get(uri);
  assert.ok(final, "final diagnostics snapshot is available");
  assert.ok(!diagnosticText(final).includes("timed out"));
  assert.ok(!diagnosticText(final).includes("stopped waiting"));
});

test("kills stuck synchronous code after syncTimeoutMs and recovers on edit", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, syncTimeoutMs: 350, timeoutMs: 2000 },
  });
  const file = path.join(project, "loop.js");
  const uri = client.didOpen(file, "const before = 1;\nwhile (true) {}\n");

  const timedOut = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1 && diag.message.includes("Execution timed out after 350ms")),
    { timeoutMs: 5000 },
  );
  const error = timedOut.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.match(error.message.split("\n")[0], /Execution timed out after 350ms/);
  assert.match(error.message, /infinite loop|blocking/i);

  const previousSeq = timedOut.seq;
  client.didChange(uri, "const after = 123;", 2);
  const recovered = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && diags[0].severity === 4 && diags[0].message.startsWith("after = 123"),
    { minVersion: 2, afterSeq: previousSeq, timeoutMs: 6000 },
  );
  assert.equal(recovered.version, 2);
  assert.equal(recovered.diagnostics.length, 1);
});

test("times out a never-resolving top-level await with timeoutMs", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 30, timeoutMs: 400, syncTimeoutMs: 1500 },
  });
  const file = path.join(project, "hang.js");
  const source = [
    "const started = 1;",
    "await new Promise(() => {});",
    'console.log("never");',
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.severity === 1 && diag.message.includes("top-level code did not finish")),
    { timeoutMs: 5000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timeout diagnostic is present");
  assert.equal(error.range.start.line, 0);
  assert.match(error.message.split("\n")[0], /Execution timed out after 400ms/);
  assert.match(error.message, /started = 1/);
  assert.ok(!diagnosticText(snapshot).includes("never"));
});

test("debounces rapid edits so only the final version is evaluated", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 220 },
  });
  const file = path.join(project, "debounce.js");
  const uri = client.didOpen(file, "const value = 1;\n");

  for (let version = 2; version <= 5; version += 1) {
    await sleep(35);
    client.didChange(uri, `const value = ${version};\n`, version);
  }

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 1 && diags[0].message.split("\n")[0] === "value = 5",
    { minVersion: 5, timeoutMs: 6000 },
  );
  assert.equal(snapshot.version, 5);

  await sleep(120);
  const evaluatedTexts = client.history
    .filter((snap) => snap.uri === uri && snap.diagnostics.length > 0)
    .map(diagnosticText);
  assert.ok(evaluatedTexts.length >= 1);
  for (const text of evaluatedTexts) {
    assert.ok(text.includes("value = 5"), `unexpected intermediate evaluation output: ${text}`);
  }
  assert.ok(!evaluatedTexts.some((text) => /value = [1-4]/.test(text)));
});

test("resolves local TypeScript imports and suppresses module top-level logs", async (t) => {
  const files = {
    "math.ts": [
      'console.log("math module loaded");',
      "export interface Point { x: number; y: number }",
      "export function distance(a: Point, b: Point): number {",
      "  return Math.hypot(a.x - b.x, a.y - b.y);",
      "}",
      "export function shout(msg: string): string {",
      '  console.log("shouting", msg);',
      "  return msg.toUpperCase();",
      "}",
      "export const unit = 5;",
    ].join("\n"),
    "main.ts": [
      'import { distance, unit, shout } from "./math";',
      "const p = { x: 0, y: 0 };",
      "const q = { x: 3, y: 4 };",
      "const d = distance(p, q);",
      'const loud = shout("hi");',
      'console.log("distance", d, unit);',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "main.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) => {
    const last = diags.find((diag) => diag.range.start.line === 5);
    return Boolean(last && last.message.includes("distance 5 5"));
  });
  const text = diagnosticText(snapshot);
  assert.ok(!text.includes("math module loaded"), "top-level logs in imported modules are suppressed");
  assert.equal(findDiagnostic(snapshot, 0), undefined);
  assert.equal(requireDiagnostic(snapshot, 1).message.split("\n")[0], "p = { x: 0, y: 0 }");
  assert.equal(requireDiagnostic(snapshot, 2).message.split("\n")[0], "q = { x: 3, y: 4 }");
  assert.equal(requireDiagnostic(snapshot, 3).message.split("\n")[0], "d = 5");
  assert.equal(
    requireDiagnostic(snapshot, 4).message.split("\n")[0],
    "shouting hi  │  loud = 'HI'",
  );
  assert.equal(requireDiagnostic(snapshot, 5).message.split("\n")[0], "distance 5 5");
});

test("resolves tsconfig path aliases without baseUrl", async (t) => {
  const files = {
    "tsconfig.json": [
      "{",
      "  // JSONC comments and trailing commas are allowed in tsconfig files.",
      '  "compilerOptions": {',
      '    "paths": {',
      '      "@/*": ["./src/*"],',
      '      "@exact": ["./src/exact.ts"],',
      "    },",
      "  },",
      "}",
    ].join("\n"),
    "src/database/prisma.ts": [
      'export const label = "prisma";',
      "export default { count: 3 };",
    ].join("\n"),
    "src/exact.ts": 'export const exact = "exact-value";\n',
    "src/utils/index.ts": 'export const joined = (parts: string[]) => parts.join("-");\n',
    "src/services/user.ts": [
      'import prisma, { label } from "@/database/prisma";',
      'import { joined } from "@/utils";',
      'import { exact } from "@exact";',
      'const summary = `${label}:${prisma.count}:${joined(["a", "b"])}:${exact}`;',
      'console.log("summary", summary);',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "src", "services", "user.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.range.start.line === 4),
  );
  assert.equal(requireDiagnostic(snapshot, 4).severity, 4);
  assert.equal(requireDiagnostic(snapshot, 4).message.split("\n")[0], "summary prisma:3:a-b:exact-value");
});

test("resolves baseUrl imports and extended tsconfig paths", async (t) => {
  const files = {
    "tsconfig.base.json": [
      "{",
      '  "compilerOptions": {',
      '    "paths": {',
      '      "@shared/*": ["./src/shared/*"]',
      "    }",
      "  }",
      "}",
    ].join("\n"),
    "tsconfig.json": [
      "{",
      '  "extends": "./tsconfig.base",',
      '  "compilerOptions": {',
      '    "baseUrl": "./src"',
      "  }",
      "}",
    ].join("\n"),
    "src/shared/format.ts": 'export function wrap(value: string): string {\n  return `[${value}]`;\n}\n',
    "src/lib/helper.ts": "export const twice = (value: number) => value * 2;\n",
    "src/main.ts": [
      'import { wrap } from "@shared/format";',
      'import { twice } from "lib/helper";',
      'console.log(wrap("ok"), twice(21));',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "src", "main.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.range.start.line === 2),
  );
  assert.equal(requireDiagnostic(snapshot, 2).severity, 4);
  assert.equal(requireDiagnostic(snapshot, 2).message.split("\n")[0], "[ok] 42");
});

test("supports export * as namespaces and import.meta in local modules", async (t) => {
  const files = {
    "mod.ts": "export const value = 5;\n",
    "ns.ts": 'export * as helpers from "./mod";\n',
    "main.ts": [
      'import { pathToFileURL } from "node:url";',
      'import { helpers } from "./ns";',
      'const self = import.meta.url;',
      'console.log("meta", helpers.value, self === pathToFileURL(__filename).href, import.meta.dirname === __dirname, import.meta.filename === __filename);',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "main.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.range.start.line === 3),
  );
  assert.equal(requireDiagnostic(snapshot, 3).severity, 4);
  assert.equal(requireDiagnostic(snapshot, 3).message.split("\n")[0], "meta 5 true true true");
});

test("supports dynamic import of aliases, local modules, builtins, and packages", async (t) => {
  const files = {
    "tsconfig.json": [
      "{",
      '  "compilerOptions": {',
      '    "paths": {',
      '      "@/*": ["./src/*"]',
      "    }",
      "  }",
      "}",
    ].join("\n"),
    "node_modules/fake-esm/package.json": [
      "{",
      '  "name": "fake-esm",',
      '  "type": "module",',
      '  "exports": { "./feature": "./feature.mjs" }',
      "}",
    ].join("\n"),
    "node_modules/fake-esm/feature.mjs": "export const answer = 42;\n",
    "src/math.ts": [
      'console.log("math module loaded");',
      "export default function triple(n: number): number {",
      "  return n * 3;",
      "}",
      "export const base = 7;",
    ].join("\n"),
    "src/lazy.ts": [
      "export async function loadExtra(): Promise<number> {",
      '  const math = await import("@/math");',
      "  return math.base + math.default(2);",
      "}",
    ].join("\n"),
    "src/main.ts": [
      'const math = await import("@/math");',
      'const lazy = await import("./lazy");',
      'const path = await import("node:path");',
      'const pkg = await import("fake-esm/feature");',
      'console.log("dyn", math.default(2), math.base, await lazy.loadExtra(), path.basename("/a/b.txt"), pkg.answer);',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "src", "main.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.range.start.line === 4),
  );
  const text = diagnosticText(snapshot);
  assert.ok(!text.includes("math module loaded"), "module top-level logs are suppressed");
  assert.equal(requireDiagnostic(snapshot, 4).severity, 4);
  assert.equal(requireDiagnostic(snapshot, 4).message.split("\n")[0], "dyn 6 7 13 b.txt 42");
});

test("resolves ESM package subpaths inside installed dependencies without extensions", async (t) => {
  const files = {
    // Mirrors packages like Next.js: no `exports` map, so Node's native ESM
    // resolver rejects `import "inner-dep/sub"` unless extension probing runs.
    "node_modules/inner-dep/package.json": JSON.stringify({
      name: "inner-dep",
      main: "./sub.js",
    }),
    "node_modules/inner-dep/sub.js": "exports.answer = 42;\n",
    "node_modules/esm-wrapper/package.json": JSON.stringify({
      name: "esm-wrapper",
      type: "module",
      exports: { ".": "./index.js" },
    }),
    "node_modules/esm-wrapper/index.js": [
      'import { answer } from "inner-dep/sub";',
      "export const result = answer + 1;",
    ].join("\n"),
    // A package exposing only an `import` export condition cannot be resolved
    // through createRequire; the runner resolves it from the user's file.
    "node_modules/import-only/package.json": JSON.stringify({
      name: "import-only",
      type: "module",
      exports: { ".": { import: "./index.mjs" } },
    }),
    "node_modules/import-only/index.mjs": [
      'import { answer } from "inner-dep/sub";',
      "export const doubled = answer * 2;",
    ].join("\n"),
    "src/main.ts": [
      'const wrapper = await import("esm-wrapper");',
      'const only = await import("import-only");',
      'console.log("esm", wrapper.result, only.doubled);',
    ].join("\n"),
  };
  const { client, project } = await withClient(t, { files, initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "src", "main.ts");
  const uri = client.didOpen(file, fs.readFileSync(file, "utf8"));

  const snapshot = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.range.start.line === 2),
  );
  assert.equal(requireDiagnostic(snapshot, 2).severity, 4);
  assert.equal(requireDiagnostic(snapshot, 2).message.split("\n")[0], "esm 43 84");
});

test("supports incremental content changes", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "incremental.js");
  const source = "const a = 1;\nconst b = 2;\n";
  const uri = client.didOpen(file, source);
  const first = await client.waitForDiagnostics(uri, (diags) => diags.length === 2);

  client.didChangeIncremental(
    uri,
    { start: { line: 1, character: 10 }, end: { line: 1, character: 11 } },
    "42",
    2,
  );
  const second = await client.waitForDiagnostics(
    uri,
    (diags) => Boolean(findDiagnostic({ diagnostics: diags }, 1)?.message.startsWith("b = 42")),
    { minVersion: 2, afterSeq: first.seq },
  );
  assert.equal(requireDiagnostic(second, 1).message.split("\n")[0], "b = 42");
});

test("honors showValues and updates configuration at runtime", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { "easylog": { showValues: false }, debounceMs: 30 },
  });
  const file = path.join(project, "config.js");
  const uri = client.didOpen(file, 'const hidden = 1;\nconsole.log("visible");\n');

  const hidden = await client.waitForDiagnostics(uri, (diags) => diags.length === 1);
  assert.equal(hidden.diagnostics[0].message.split("\n")[0], "visible");

  client.didChangeConfiguration({ "easylog": { showValues: true, debounceMs: 30 } });
  const shown = await client.waitForDiagnostics(
    uri,
    (diags) => diags.length === 2 && diags.some((diag) => diag.message.startsWith("hidden = 1")),
    { afterSeq: hidden.seq },
  );
  assert.equal(requireDiagnostic(shown, 0).message.split("\n")[0], "hidden = 1");
  assert.equal(requireDiagnostic(shown, 1).message.split("\n")[0], "visible");
});

test("bounds live runner processes and restarts evicted runners on edit", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20, maxRunners: 1 },
  });
  const names = ["alpha", "beta", "gamma"];
  const files = ["a.js", "b.js", "c.js"].map((name) => path.join(project, name));
  const uris = files.map((file, index) =>
    client.didOpen(
      file,
      `const ${names[index]} = ${index + 1};\nsetTimeout(() => console.log("timer ${index}"), 800);\n`,
    ),
  );

  // Only the most recent document keeps a runner process; older runs are
  // stopped as soon as another document needs the runner slot.
  const gamma = await client.waitForDiagnostics(uris[2], (diags) =>
    diags.some((diag) => diag.message.startsWith("gamma = 3")),
  );
  assert.ok(gamma.seq > 0);
  await sleep(150);
  assert.equal(childPids(client.server.pid).length, 1);

  // Editing an evicted document starts a fresh runner and evicts another one.
  const afterSeq = client.seq;
  client.didChange(uris[0], "const alpha = 10;\nconsole.log('alpha edited');\n", 2);
  const edited = await client.waitForDiagnostics(
    uris[0],
    (diags) =>
      diags.some((diag) => diag.message.startsWith("alpha = 10")) &&
      diags.some((diag) => diag.message.startsWith("alpha edited")),
    { afterSeq },
  );
  assert.equal(requireDiagnostic(edited, 0).message.split("\n")[0], "alpha = 10");
  assert.equal(requireDiagnostic(edited, 1).message.split("\n")[0], "alpha edited");
  await sleep(150);
  assert.equal(childPids(client.server.pid).length, 1);
});

test("stops an idle runner and restarts it on the next edit", async (t) => {
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
    env: { EASYLOG_RUNNER_IDLE_MS: "120" },
  });
  const file = path.join(project, "idle.js");
  const uri = client.didOpen(file, "const first = 1;\n");
  const first = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => diag.message.startsWith("first = 1")),
  );

  await sleep(450);
  assert.equal(childPids(client.server.pid).length, 0, "idle runner process exits");

  client.didChange(uri, "const second = 2;\n", 2);
  const second = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => diag.message.startsWith("second = 2")),
    { afterSeq: first.seq },
  );
  assert.equal(requireDiagnostic(second, 0).message.split("\n")[0], "second = 2");
  assert.equal(childPids(client.server.pid).length, 1);
});

test("stop-file stops a file and start-file resumes it; repeated actions are idempotent", async (t) => {
  const pauseDir = makePauseDir(t);
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
    env: { EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_PAUSE_POLL_MS: "20" },
  });
  const file = path.join(project, "pause.js");
  const uri = client.didOpen(file, "const count = 1;\nconsole.log('hello');\n");
  const first = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => preview(diag) === "count = 1"),
  );
  assert.equal(childPids(client.server.pid).length, 1);

  assert.match(stopFile(pauseDir, file), /stopped/);
  const stopped = await client.waitForDiagnostics(uri, (diags) => diags.length === 0, {
    afterSeq: first.seq,
  });
  assert.equal(stopped.diagnostics.length, 0);
  assert.equal(childPids(client.server.pid).length, 0, "runner stops when stopped");

  // Repeating stop-file changes nothing and does not re-run anything.
  assert.match(stopFile(pauseDir, file), /stopped/);
  await sleep(100);
  assert.equal(lastDiagnostics(client, uri).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);

  // Edits while stopped produce no output and do not start a runner.
  client.didChange(uri, "const count = 2;\nconsole.log('edited while stopped');\n", 2);
  await sleep(150);
  assert.equal(lastDiagnostics(client, uri).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);

  // Starting re-runs the latest text right away.
  assert.match(startFile(pauseDir, file), /started/);
  const started = await client.waitForDiagnostics(
    uri,
    (diags) =>
      diags.some((diag) => preview(diag) === "count = 2") &&
      diags.some((diag) => preview(diag) === "edited while stopped"),
    { afterSeq: stopped.seq },
  );
  assert.equal(started.diagnostics.length, 2);
  assert.equal(childPids(client.server.pid).length, 1);

  // Repeating start-file leaves the running file and its output alone.
  assert.match(startFile(pauseDir, file), /started/);
  await sleep(100);
  assert.equal(lastDiagnostics(client, uri).length, 2);
  assert.equal(childPids(client.server.pid).length, 1);
});

test("a file stopped before opening stays silent until start-file", async (t) => {
  const pauseDir = makePauseDir(t);
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
    env: { EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_PAUSE_POLL_MS: "20" },
  });
  const file = path.join(project, "pre-stopped.js");
  const text = "const early = 1;\n";
  fs.writeFileSync(file, text, "utf8");
  stopFile(pauseDir, file);

  const uri = client.didOpen(file, text);
  const quiet = await client.waitForDiagnostics(uri, (diags) => diags.length === 0);
  await sleep(150);
  assert.equal(lastDiagnostics(client, uri).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);

  startFile(pauseDir, file);
  const started = await client.waitForDiagnostics(
    uri,
    (diags) => diags.some((diag) => preview(diag) === "early = 1"),
    { afterSeq: quiet.seq },
  );
  assert.equal(started.diagnostics.length, 1);
});

test("stopping cancels pending async output", async (t) => {
  const pauseDir = makePauseDir(t);
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
    env: { EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_PAUSE_POLL_MS: "20" },
  });
  const file = path.join(project, "async-pause.js");
  const uri = client.didOpen(
    file,
    "const started = true;\nsetTimeout(() => console.log('late timer'), 120);\n",
  );
  const first = await client.waitForDiagnostics(uri, (diags) =>
    diags.some((diag) => preview(diag) === "started = true"),
  );

  stopFile(pauseDir, file);
  const paused = await client.waitForDiagnostics(uri, (diags) => diags.length === 0, {
    afterSeq: first.seq,
  });
  const afterPauseSeq = client.seq;

  await sleep(250);
  assert.equal(lastDiagnostics(client, uri).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);
  const late = client.history
    .filter((snapshot) => snapshot.seq > paused.seq && snapshot.seq <= afterPauseSeq)
    .flatMap((snapshot) => snapshot.diagnostics)
    .filter((diag) => preview(diag).includes("late timer"));
  assert.deepEqual(late, []);
});

test("global start/stop is explicit and clears per-file overrides without locks", async (t) => {
  const pauseDir = makePauseDir(t);
  const { client, project } = await withClient(t, {
    initializationOptions: { debounceMs: 20 },
    env: { EASYLOG_PAUSE_DIR: pauseDir, EASYLOG_PAUSE_POLL_MS: "20" },
  });
  const disabledFile = path.join(path.dirname(pauseDir), "disabled");
  const fileA = path.join(project, "a.js");
  const fileB = path.join(project, "b.js");
  const uriA = client.didOpen(fileA, "const alpha = 1;\nconsole.log('a', alpha);\n");
  const uriB = client.didOpen(fileB, "const beta = 2;\nconsole.log('b', beta);\n");

  const firstA = await client.waitForDiagnostics(uriA, (diags) =>
    diags.some((diag) => preview(diag) === "alpha = 1") &&
    diags.some((diag) => preview(diag) === "a 1"),
  );
  const firstB = await client.waitForDiagnostics(uriB, (diags) =>
    diags.some((diag) => preview(diag) === "beta = 2"),
  );
  assert.equal(childPids(client.server.pid).length, 2);

  assert.match(stopGlobal(pauseDir), /stopped globally/);
  const stoppedA = await client.waitForDiagnostics(uriA, (diags) => diags.length === 0, {
    afterSeq: firstA.seq,
  });
  const stoppedB = await client.waitForDiagnostics(uriB, (diags) => diags.length === 0, {
    afterSeq: firstB.seq,
  });
  assert.equal(childPids(client.server.pid).length, 0, "all runners stop when stopped globally");
  assert.ok(fs.existsSync(disabledFile), "global stopped marker exists");

  // Repeating stop-global is a no-op.
  assert.match(stopGlobal(pauseDir), /stopped globally/);
  await sleep(100);
  assert.equal(lastDiagnostics(client, uriA).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);

  // Edits while globally stopped are silent and do not start a runner.
  client.didChange(uriA, "console.log('edited while stopped');\n", 2);
  await sleep(150);
  assert.equal(lastDiagnostics(client, uriA).length, 0);
  assert.equal(childPids(client.server.pid).length, 0);

  // Starting one file overrides the global stop for that file only.
  assert.match(startFile(pauseDir, fileA), /started/);
  const resumedA = await client.waitForDiagnostics(
    uriA,
    (diags) => diags.some((diag) => preview(diag) === "edited while stopped"),
    { afterSeq: stoppedA.seq, minVersion: 2 },
  );
  await sleep(150);
  assert.equal(lastDiagnostics(client, uriB).length, 0);
  assert.equal(childPids(client.server.pid).length, 1);
  assert.ok(fs.existsSync(disabledFile), "global stop still set while one file overrides it");

  // Stopping that file again returns it to the global stopped state.
  stopFile(pauseDir, fileA);
  const stoppedA2 = await client.waitForDiagnostics(uriA, (diags) => diags.length === 0, {
    afterSeq: resumedA.seq,
  });
  assert.equal(childPids(client.server.pid).length, 0);

  // Stopping globally removes the start override; it is already stopped, so
  // no new output event is needed. A later start-global runs everything.
  assert.match(stopGlobal(pauseDir), /stopped globally/);
  assert.ok(!fs.existsSync(pauseDir), "global stop clears per-file overrides");
  assert.match(startGlobal(pauseDir), /started globally/);
  const globalStartedA = await client.waitForDiagnostics(
    uriA,
    (diags) => diags.some((diag) => preview(diag) === "edited while stopped"),
    { afterSeq: stoppedA2.seq },
  );
  const globalStartedB = await client.waitForDiagnostics(
    uriB,
    (diags) => diags.some((diag) => preview(diag) === "b 2"),
    { afterSeq: stoppedB.seq },
  );
  assert.ok(!fs.existsSync(disabledFile), "global started marker cleared");
  assert.equal(childPids(client.server.pid).length, 2);

  // A per-file stop does not lock the file out of the next global start.
  stopFile(pauseDir, fileB);
  const stoppedB2 = await client.waitForDiagnostics(uriB, (diags) => diags.length === 0, {
    afterSeq: globalStartedB.seq,
  });
  assert.equal(childPids(client.server.pid).length, 1);
  assert.match(startGlobal(pauseDir), /started globally/);
  await client.waitForDiagnostics(
    uriB,
    (diags) => diags.some((diag) => preview(diag) === "b 2"),
    { afterSeq: stoppedB2.seq },
  );
  await sleep(100);
  assert.ok(!fs.existsSync(pauseDir), "start-global clears per-file stop override");
  assert.equal(lastDiagnostics(client, uriA).length, 1);
  assert.equal(childPids(client.server.pid).length, 2);
  assert.ok(globalStartedA.seq <= client.seq);
});

test("skips .d.ts declaration files", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 20 } });
  const file = path.join(project, "types.d.ts");
  const uri = client.didOpen(file, "declare const x: number;\nexport {};\n");
  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 0, { minVersion: 1 });
  assert.equal(snapshot.diagnostics.length, 0);
});

test("clears diagnostics when the document closes and shuts down cleanly", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "close.js");
  const uri = client.didOpen(file, "const value = 1;\n");
  const snapshot = await client.waitForDiagnostics(uri, (diags) => diags.length === 1);
  assert.equal(snapshot.diagnostics[0].message.split("\n")[0], "value = 1");

  client.didClose(uri);
  const cleared = await client.waitForDiagnostics(uri, (diags) => diags.length === 0, {
    afterSeq: snapshot.seq,
  });
  assert.equal(cleared.diagnostics.length, 0);

  await client.stop();
  const exit = await client.exitPromise;
  assert.equal(exit.code, 0);
});

test("unknown requests return MethodNotFound", async (t) => {
  const { client } = await withClient(t);
  await assert.rejects(
    () => client.request("easylog/doesNotExist", {}),
    (error: unknown) => Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === -32601),
  );
});

test("reports a helpful error when code throws in a timer callback", async (t) => {
  const { client, project } = await withClient(t, { initializationOptions: { debounceMs: 30 } });
  const file = path.join(project, "timer-error.js");
  const source = [
    'console.log("start");',
    "setTimeout(() => {",
    '  throw new RangeError("timer boom");',
    "}, 20);",
    "setTimeout(() => {",
    '  console.log("still alive");',
    "}, 60);",
  ].join("\n");
  const uri = client.didOpen(file, source);

  const snapshot = await client.waitForDiagnostics(
    uri,
    (diags) => {
      const error = diags.find((diag) => diag.severity === 1);
      const alive = diags.find((diag) => diag.range.start.line === 5);
      return Boolean(error && alive && alive.message.includes("still alive"));
    },
    { timeoutMs: 6000 },
  );
  const error = snapshot.diagnostics.find((diag) => diag.severity === 1);
  assert.ok(error, "timer error diagnostic is present");
  assert.match(error.message.split("\n")[0], /^RangeError: timer boom/);
  assert.equal(error.range.start.line, 2, "points at the throw inside the callback");
  assert.ok(requireDiagnostic(snapshot, 0).message.includes("start"));
  assert.ok(requireDiagnostic(snapshot, 5).message.includes("still alive"), "other timers keep running");
});
