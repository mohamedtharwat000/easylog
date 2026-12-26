import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";

const workspaceDir = process.env.EASYLOG_TEST_WORKSPACE || "";
const pauseDir = process.env.EASYLOG_TEST_PAUSE_DIR || "";
const disabledFile = path.join(path.dirname(pauseDir), "disabled");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  label: string,
  check: () => T | null | undefined | Promise<T | null | undefined>,
  timeoutMs = 15000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // Keep polling until the timeout so transient API states are harmless.
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function easylogDiagnostics(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(uri).filter((diagnostic) => diagnostic.source === "EasyLog");
}

function waitForDiagnostics(
  uri: vscode.Uri,
  predicate: (diagnostics: vscode.Diagnostic[]) => boolean,
  label: string,
): Promise<vscode.Diagnostic[]> {
  return waitFor(label, () => {
    const diagnostics = easylogDiagnostics(uri);
    return predicate(diagnostics) ? diagnostics : null;
  });
}

async function openFile(name: string, content: string): Promise<vscode.TextDocument> {
  const filename = path.join(workspaceDir, name);
  fs.writeFileSync(filename, content, "utf8");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filename));
  await vscode.window.showTextDocument(document);
  return document;
}

async function testLiveOutputHoverAndCopy(): Promise<void> {
  const document = await openFile(
    "demo.ts",
    [
      "const doubled = [1, 2, 3].map((n) => n * 2);",
      'console.log("doubled:", doubled);',
      'console.log("multi\\nline");',
      "",
    ].join("\n"),
  );

  const first = await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.length === 2,
    "two console-only diagnostics",
  );
  assert.equal(first[0].message, "doubled: [\n  2,\n  4,\n  6\n]");
  assert.equal(first[1].message, "multi\nline");
  for (const [index, diagnostic] of first.entries()) {
    assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Hint);
    assert.equal(diagnostic.code, "easylog-value");
    const line = index + 1;
    const lineLength = document.lineAt(line).text.length;
    assert.equal(diagnostic.range.start.line, line);
    assert.equal(diagnostic.range.end.line, line);
    assert.equal(diagnostic.range.start.character, lineLength);
    assert.equal(diagnostic.range.end.character, lineLength);
  }

  const structuredHovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(1, 0),
  );
  const structuredTexts = (structuredHovers || [])
    .flatMap((hover) => hover.contents)
    .map((content) => (typeof content === "string" ? content : content.value));
  assert.ok(
    structuredTexts.some(
      (text) =>
        text.includes("**EasyLog** · line 2 · `[object String] · [object Array]`") &&
        text.includes("```js\ndoubled: [\n  2,\n  4,\n  6\n]\n```") &&
        text.includes("[Copy full output](command:easylog.copyOutput?"),
    ),
    `expected syntax-highlighted hover dialog, got: ${JSON.stringify(structuredTexts)}`,
  );

  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(2, 0),
  );
  const hoverTexts = (hovers || [])
    .flatMap((hover) => hover.contents)
    .map((content) => (typeof content === "string" ? content : content.value));
  assert.ok(
    hoverTexts.some(
      (text) =>
        text.includes("**EasyLog** · line 3 · `[object String]`") &&
        text.includes("```text\nmulti\nline\n```") &&
        text.includes("[Copy full output](command:easylog.copyOutput?"),
    ),
    `expected rich hover dialog, got: ${JSON.stringify(hoverTexts)}`,
  );

  await vscode.commands.executeCommand("easylog.copyOutput", document.uri.toString(), 1);
  assert.equal(await vscode.env.clipboard.readText(), "doubled: [\n  2,\n  4,\n  6\n]");

  await vscode.commands.executeCommand("easylog.copyOutput", document.uri.toString(), 2);
  assert.equal(await vscode.env.clipboard.readText(), "multi\nline");

  const editor = vscode.window.activeTextEditor;
  assert.ok(editor, "active editor is available");
  assert.equal(editor.document.uri.toString(), document.uri.toString());
  await editor.edit((change) => {
    change.insert(new vscode.Position(3, 0), 'console.log("added", 42);\n');
  });
  await waitForDiagnostics(
    document.uri,
    (diagnostics) =>
      diagnostics.length === 3 && diagnostics.some((diagnostic) => diagnostic.message === "added 42"),
    "live update after edit",
  );
}

async function testRuntimeError(): Promise<void> {
  const document = await openFile(
    "error.ts",
    ['console.log("before");', 'throw new Error("boom");', ""].join("\n"),
  );

  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) =>
      items.some((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error) &&
      items.some((diagnostic) => diagnostic.message === "before"),
    "runtime error diagnostic",
  );
  const error = diagnostics.find((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.source, "EasyLog");
  assert.equal(error.code, "easylog-error");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /Error: boom/);
  assert.match(error.message, /error\.ts/);
}

async function testAsyncOutput(): Promise<void> {
  const document = await openFile(
    "async.ts",
    'setTimeout(() => console.log("later", 42), 20);\n',
  );
  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) => items.length === 1 && items[0].message === "later 42",
    "async timer output",
  );
  assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Hint);
  assert.equal(diagnostics[0].range.start.line, 0);
}

async function testStartStopCurrentFile(): Promise<void> {
  const document = await openFile("startstop.ts", 'console.log("start-stop-visible");\n');
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "start-stop-visible"),
    "initial current-file output",
  );

  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForDiagnostics(document.uri, (diagnostics) => diagnostics.length === 0, "stop current file");
  assert.ok(fs.existsSync(pauseDir), "pause directory exists after stopping a file");

  // Repeating stop is idempotent.
  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await sleep(150);
  assert.equal(easylogDiagnostics(document.uri).length, 0);

  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "start-stop-visible"),
    "start current file",
  );

  // Repeating start leaves the output in place.
  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await sleep(150);
  assert.ok(
    easylogDiagnostics(document.uri).some((diagnostic) => diagnostic.message === "start-stop-visible"),
  );
}

async function testGlobalStartStopAndPerFileOverrides(): Promise<void> {
  const otherDoc = vscode.workspace.textDocuments.find((doc) => doc.uri.fsPath.endsWith("startstop.ts"));
  assert.ok(otherDoc, "startstop.ts is open");
  const globalDoc = await openFile("global.ts", 'console.log("global-visible");\n');
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "global file output",
  );

  await vscode.commands.executeCommand("easylog.stopGlobal");
  await waitForDiagnostics(globalDoc.uri, (diagnostics) => diagnostics.length === 0, "stop globally");
  await waitForDiagnostics(otherDoc.uri, (diagnostics) => diagnostics.length === 0, "clear other file globally");
  assert.ok(fs.existsSync(disabledFile), "global stopped marker exists");

  // Repeating stop-global is idempotent.
  await vscode.commands.executeCommand("easylog.stopGlobal");
  await sleep(150);
  assert.equal(easylogDiagnostics(globalDoc.uri).length, 0);
  assert.equal(easylogDiagnostics(otherDoc.uri).length, 0);

  // Starting the current file works even while globally stopped.
  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "start current file while global is stopped",
  );
  await sleep(150);
  assert.equal(easylogDiagnostics(otherDoc.uri).length, 0, "other file stays stopped");
  assert.ok(fs.existsSync(disabledFile), "global stop remains set under the file override");

  // Stop globally clears the override and clears all output.
  await vscode.commands.executeCommand("easylog.stopGlobal");
  await waitForDiagnostics(globalDoc.uri, (diagnostics) => diagnostics.length === 0, "stop override globally");
  assert.ok(!fs.existsSync(pauseDir), "stop-global clears per-file overrides");

  // Start globally runs every file and clears the global stop.
  await vscode.commands.executeCommand("easylog.startGlobal");
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "start globally restores current file",
  );
  await waitForDiagnostics(
    otherDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "start-stop-visible"),
    "start globally restores the other file",
  );
  assert.ok(!fs.existsSync(disabledFile), "global stopped marker removed");

  // A per-file stop does not lock the file out of the next start-global.
  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForDiagnostics(globalDoc.uri, (diagnostics) => diagnostics.length === 0, "stop current before start-global");
  await vscode.commands.executeCommand("easylog.startGlobal");
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "start-global clears per-file stop",
  );
  assert.ok(!fs.existsSync(pauseDir), "start-global clears per-file overrides");
}

async function testConfigurationChange(): Promise<void> {
  const document = await openFile(
    "config.ts",
    ["const secret = 7;", 'console.log("visible", secret);', ""].join("\n"),
  );
  await waitForDiagnostics(
    document.uri,
    (diagnostics) =>
      diagnostics.length === 1 && diagnostics[0].message === "visible 7",
    "console-only default",
  );

  const config = vscode.workspace.getConfiguration("easylog");
  await config.update("showValues", true, vscode.ConfigurationTarget.Global);
  await waitForDiagnostics(
    document.uri,
    (diagnostics) =>
      diagnostics.length === 2 && diagnostics.some((diagnostic) => diagnostic.message === "secret = 7"),
    "showValues enabled at runtime",
  );

  await config.update("showValues", false, vscode.ConfigurationTarget.Global);
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.length === 1 && diagnostics[0].message === "visible 7",
    "showValues disabled at runtime",
  );
}

async function pythonHoverTexts(
  document: vscode.TextDocument,
  line: number,
): Promise<string[]> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(line, 0),
  );
  return (hovers || [])
    .flatMap((hover) => hover.contents)
    .map((content) => (typeof content === "string" ? content : content.value));
}

async function testPythonLiveOutputHoverAndCopy(): Promise<void> {
  const document = await openFile(
    "demo.py",
    ['name = "Ada"', 'print("hello", name)', 'print({"ok": True})', ""].join("\n"),
  );

  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) => items.length === 2,
    "two Python console diagnostics",
  );
  assert.equal(diagnostics[0].message, "hello Ada");
  assert.equal(diagnostics[1].message, '{\n  "ok": true\n}');
  for (const [index, diagnostic] of diagnostics.entries()) {
    assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Hint);
    assert.equal(diagnostic.code, "easylog-value");
    const line = index + 1;
    const lineLength = document.lineAt(line).text.length;
    assert.equal(diagnostic.range.start.line, line);
    assert.equal(diagnostic.range.end.line, line);
    assert.equal(diagnostic.range.start.character, lineLength);
    assert.equal(diagnostic.range.end.character, lineLength);
  }

  const printed = await pythonHoverTexts(document, 1);
  assert.ok(
    printed.some(
      (text) =>
        text.includes("**EasyLog** · line 2 · `str`") &&
        text.includes("```python\nhello Ada\n```") &&
        text.includes("[Copy full output](command:easylog.copyOutput?"),
    ),
    `expected Python hover dialog, got: ${JSON.stringify(printed)}`,
  );

  const structured = await pythonHoverTexts(document, 2);
  assert.ok(
    structured.some(
      (text) =>
        text.includes("**EasyLog** · line 3 · `dict`") &&
        text.includes('```json\n{\n  "ok": true\n}\n```') &&
        text.includes("[Copy full output](command:easylog.copyOutput?"),
    ),
    `expected Python JSON hover dialog, got: ${JSON.stringify(structured)}`,
  );

  await vscode.commands.executeCommand("easylog.copyOutput", document.uri.toString(), 1);
  assert.equal(await vscode.env.clipboard.readText(), "hello Ada");
}

async function testPythonRuntimeError(): Promise<void> {
  const document = await openFile(
    "py-error.py",
    ['print("before")', 'raise RuntimeError("python boom")', ""].join("\n"),
  );

  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) =>
      items.some((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error) &&
      items.some((diagnostic) => diagnostic.message === "before"),
    "Python runtime error diagnostic",
  );
  const error = diagnostics.find(
    (diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error,
  );
  assert.ok(error, "Python error diagnostic is present");
  assert.equal(error.source, "EasyLog");
  assert.equal(error.code, "easylog-error");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /RuntimeError: python boom/);
  assert.match(error.message, /py-error\.py/);
}

async function testPythonShowValues(): Promise<void> {
  const document = await openFile("py-values.py", "secret = 7\nprint('visible')\n");
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.length === 1 && diagnostics[0].message === "visible",
    "Python console-only default",
  );

  const config = vscode.workspace.getConfiguration("easylog");
  await config.update("showValues", true, vscode.ConfigurationTarget.Global);
  await waitForDiagnostics(
    document.uri,
    (diagnostics) =>
      diagnostics.length === 2 &&
      diagnostics.some((diagnostic) => diagnostic.message === "secret = 7"),
    "Python showValues enabled at runtime",
  );

  await config.update("showValues", false, vscode.ConfigurationTarget.Global);
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.length === 1 && diagnostics[0].message === "visible",
    "Python showValues disabled at runtime",
  );
}

async function testPythonStartStopCurrentFile(): Promise<void> {
  const document = await openFile("py-startstop.py", 'print("python start-stop")\n');
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "python start-stop"),
    "initial Python output",
  );

  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForDiagnostics(document.uri, (diagnostics) => diagnostics.length === 0, "stop Python file");

  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "python start-stop"),
    "restart Python file",
  );
}

export async function run(): Promise<void> {
  if (!workspaceDir || !pauseDir) {
    throw new Error("Missing EASYLOG_TEST_WORKSPACE or EASYLOG_TEST_PAUSE_DIR");
  }

  // Ensure the other open test documents keep their runners so output from
  // earlier tests does not compete with later ones for the default limit.
  await vscode.workspace.getConfiguration("easylog").update("maxRunners", 8, vscode.ConfigurationTarget.Global);

  const extension = vscode.extensions.getExtension("mohamedtharwat000.easylog");
  assert.ok(extension, "EasyLog extension is installed");
  await extension.activate();

  const tests = [
    testLiveOutputHoverAndCopy,
    testRuntimeError,
    testAsyncOutput,
    testStartStopCurrentFile,
    testGlobalStartStopAndPerFileOverrides,
    testConfigurationChange,
    testPythonLiveOutputHoverAndCopy,
    testPythonRuntimeError,
    testPythonShowValues,
    testPythonStartStopCurrentFile,
  ];
  for (const test of tests) {
    console.log(`EasyLog VS Code test: ${test.name}`);
    await test();
  }
  console.log(`EasyLog VS Code tests passed (${tests.length})`);
}
