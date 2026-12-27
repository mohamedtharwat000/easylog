import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";

const workspaceDir = process.env.EASYLOG_TEST_WORKSPACE || "";
const pauseDir = process.env.EASYLOG_TEST_PAUSE_DIR || "";
const disabledFile = path.join(path.dirname(pauseDir), "disabled");
// The first Python run may download the pinned Pyodide runtime package.
const PYTHON_WAIT_MS = 60000;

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
  timeoutMs = 15000,
): Promise<vscode.Diagnostic[]> {
  return waitFor(label, () => {
    const diagnostics = easylogDiagnostics(uri);
    return predicate(diagnostics) ? diagnostics : null;
  }, timeoutMs);
}

async function openFile(name: string, content: string): Promise<vscode.TextDocument> {
  const filename = path.join(workspaceDir, name);
  fs.writeFileSync(filename, content, "utf8");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filename));
  await vscode.window.showTextDocument(document);
  return document;
}

/**
 * Ask the extension's hover provider for a line's rich Markdown dialog.
 * Value lines are intentionally not published as diagnostics (VS Code's native
 * marker hover would repeat them next to our dialog), so hover is the public
 * surface used to observe live output.
 */
async function easylogHoverTexts(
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
    .map((content) => (typeof content === "string" ? content : content.value))
    .filter((text) => text.includes("**EasyLog**"));
}

function waitForOutput(
  document: vscode.TextDocument,
  line: number,
  predicate: (texts: string[]) => boolean,
  label: string,
  timeoutMs = 15000,
): Promise<string[]> {
  return waitFor(label, async () => {
    const texts = await easylogHoverTexts(document, line);
    return predicate(texts) ? texts : null;
  }, timeoutMs);
}

function waitForLineOutput(
  document: vscode.TextDocument,
  line: number,
  text: string,
  label: string,
  timeoutMs = 15000,
): Promise<string[]> {
  return waitForOutput(
    document,
    line,
    (texts) => texts.some((value) => value.includes(text)),
    label,
    timeoutMs,
  );
}

async function waitForNoOutput(
  document: vscode.TextDocument,
  line: number,
  label: string,
  timeoutMs = 15000,
): Promise<void> {
  await waitFor(label, async () =>
    (await easylogHoverTexts(document, line)).length === 0 ? true : null,
  timeoutMs);
}

async function waitForCopiedOutput(
  document: vscode.TextDocument,
  line: number,
  expected: string,
  label: string,
): Promise<void> {
  await waitFor(label, async () => {
    await vscode.env.clipboard.writeText("");
    await vscode.commands.executeCommand("easylog.copyOutput", document.uri.toString(), line);
    const copied = await vscode.env.clipboard.readText();
    return copied === expected ? true : null;
  });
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

  await waitForOutput(
    document,
    1,
    (texts) =>
      texts.some(
        (text) =>
          text.includes("**EasyLog** · line 2 · `String · Array`") &&
          text.includes("```js\ndoubled: [\n  2,\n  4,\n  6\n]\n```") &&
          text.includes("[Copy full output](command:easylog.copyOutput?"),
      ),
    "structured hover dialog",
  );

  await waitForOutput(
    document,
    2,
    (texts) =>
      texts.some(
        (text) =>
          text.includes("**EasyLog** · line 3 · `String`") &&
          text.includes("```text\nmulti\nline\n```") &&
          text.includes("[Copy full output](command:easylog.copyOutput?"),
      ),
    "rich hover dialog",
  );

  assert.equal(
    easylogDiagnostics(document.uri).length,
    0,
    "value output is not published as diagnostics, so VS Code does not repeat it",
  );

  await waitForCopiedOutput(document, 1, "doubled: [\n  2,\n  4,\n  6\n]", "copy structured output");
  await waitForCopiedOutput(document, 2, "multi\nline", "copy multi-line output");

  const editor = vscode.window.activeTextEditor;
  assert.ok(editor, "active editor is available");
  assert.equal(editor.document.uri.toString(), document.uri.toString());
  await editor.edit((change) => {
    change.insert(new vscode.Position(3, 0), 'console.log("added", 42);\n');
  });
  await waitForLineOutput(document, 3, "added 42", "live update after edit");
}

async function testRuntimeError(): Promise<void> {
  const document = await openFile(
    "error.ts",
    ['console.log("before");', 'throw new Error("boom");', ""].join("\n"),
  );

  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) => items.some((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error),
    "runtime error diagnostic",
  );
  assert.equal(diagnostics.length, 1, "only error diagnostics are published");
  const error = diagnostics.find((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error);
  assert.ok(error, "error diagnostic is present");
  assert.equal(error.source, "EasyLog");
  assert.equal(error.code, "easylog-error");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /Error: boom/);
  assert.match(error.message, /error\.ts/);

  await waitForLineOutput(document, 0, "before", "console output before the error");
  // Error lines are shown by VS Code's native marker hover (the diagnostic
  // itself), so the extension hover provider stays out of the way.
  assert.deepEqual(
    await easylogHoverTexts(document, 1),
    [],
    "error line is not duplicated by a custom hover",
  );
  await waitForCopiedOutput(document, 1, error.message, "copy error output");
}

async function testAsyncOutput(): Promise<void> {
  const document = await openFile(
    "async.ts",
    'setTimeout(() => console.log("later", 42), 20);\n',
  );
  await waitForLineOutput(document, 0, "later 42", "async timer output");
  assert.equal(easylogDiagnostics(document.uri).length, 0);
}

async function testStartStopCurrentFile(): Promise<void> {
  const document = await openFile("startstop.ts", 'console.log("start-stop-visible");\n');
  await waitForLineOutput(document, 0, "start-stop-visible", "initial current-file output");

  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForNoOutput(document, 0, "stop current file");
  assert.ok(fs.existsSync(pauseDir), "pause directory exists after stopping a file");

  // Repeating stop is idempotent.
  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await sleep(150);
  assert.equal((await easylogHoverTexts(document, 0)).length, 0);

  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForLineOutput(document, 0, "start-stop-visible", "start current file");

  // Repeating start leaves the output in place.
  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await sleep(150);
  assert.ok(
    (await easylogHoverTexts(document, 0)).some((text) => text.includes("start-stop-visible")),
  );
}

async function testGlobalStartStopAndPerFileOverrides(): Promise<void> {
  const otherDoc = vscode.workspace.textDocuments.find((doc) => doc.uri.fsPath.endsWith("startstop.ts"));
  assert.ok(otherDoc, "startstop.ts is open");
  const globalDoc = await openFile("global.ts", 'console.log("global-visible");\n');
  await waitForLineOutput(globalDoc, 0, "global-visible", "global file output");

  await vscode.commands.executeCommand("easylog.stopGlobal");
  await waitForNoOutput(globalDoc, 0, "stop globally");
  await waitForNoOutput(otherDoc, 0, "clear other file globally");
  assert.ok(fs.existsSync(disabledFile), "global stopped marker exists");

  // Repeating stop-global is idempotent.
  await vscode.commands.executeCommand("easylog.stopGlobal");
  await sleep(150);
  assert.equal((await easylogHoverTexts(globalDoc, 0)).length, 0);
  assert.equal((await easylogHoverTexts(otherDoc, 0)).length, 0);

  // Starting the current file works even while globally stopped.
  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForLineOutput(globalDoc, 0, "global-visible", "start current file while global is stopped");
  await sleep(150);
  assert.equal((await easylogHoverTexts(otherDoc, 0)).length, 0, "other file stays stopped");
  assert.ok(fs.existsSync(disabledFile), "global stop remains set under the file override");

  // Stop globally clears the override and clears all output.
  await vscode.commands.executeCommand("easylog.stopGlobal");
  await waitForNoOutput(globalDoc, 0, "stop override globally");
  assert.ok(!fs.existsSync(pauseDir), "stop-global clears per-file overrides");

  // Start globally runs every file and clears the global stop.
  await vscode.commands.executeCommand("easylog.startGlobal");
  await waitForLineOutput(globalDoc, 0, "global-visible", "start globally restores current file");
  await waitForLineOutput(otherDoc, 0, "start-stop-visible", "start globally restores the other file");
  assert.ok(!fs.existsSync(disabledFile), "global stopped marker removed");

  // A per-file stop does not lock the file out of the next start-global.
  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForNoOutput(globalDoc, 0, "stop current before start-global");
  await vscode.commands.executeCommand("easylog.startGlobal");
  await waitForLineOutput(globalDoc, 0, "global-visible", "start-global clears per-file stop");
  assert.ok(!fs.existsSync(pauseDir), "start-global clears per-file overrides");
}

async function testConfigurationChange(): Promise<void> {
  const document = await openFile(
    "config.ts",
    ["const secret = 7;", 'console.log("visible", secret);', ""].join("\n"),
  );
  await waitForLineOutput(document, 1, "visible 7", "console-only default");
  assert.equal((await easylogHoverTexts(document, 0)).length, 0, "no probe by default");

  const config = vscode.workspace.getConfiguration("easylog");
  await config.update("showValues", true, vscode.ConfigurationTarget.Global);
  await waitForLineOutput(document, 0, "secret = 7", "showValues enabled at runtime");
  await waitForLineOutput(document, 1, "visible 7", "console output after enabling showValues");

  await config.update("showValues", false, vscode.ConfigurationTarget.Global);
  await waitForNoOutput(document, 0, "showValues disabled at runtime");
  await waitForLineOutput(document, 1, "visible 7", "console output after disabling showValues");
}

async function testPythonLiveOutputHoverAndCopy(): Promise<void> {
  const document = await openFile(
    "demo.py",
    ['name = "Ada"', 'print("hello", name)', 'print({"ok": True})', ""].join("\n"),
  );

  await waitForOutput(
    document,
    1,
    (texts) =>
      texts.some(
        (text) =>
          text.includes("**EasyLog** · line 2 · `str`") &&
          text.includes("```python\nhello Ada\n```") &&
          text.includes("[Copy full output](command:easylog.copyOutput?"),
      ),
    "Python hover dialog",
    PYTHON_WAIT_MS,
  );

  await waitForOutput(
    document,
    2,
    (texts) =>
      texts.some(
        (text) =>
          text.includes("**EasyLog** · line 3 · `dict`") &&
          text.includes('```json\n{\n  "ok": true\n}\n```') &&
          text.includes("[Copy full output](command:easylog.copyOutput?"),
      ),
    "Python JSON hover dialog",
    PYTHON_WAIT_MS,
  );
  assert.equal(easylogDiagnostics(document.uri).length, 0);

  await waitForCopiedOutput(document, 1, "hello Ada", "copy Python output");
}

async function testPythonRuntimeError(): Promise<void> {
  const document = await openFile(
    "py-error.py",
    ['print("before")', 'raise RuntimeError("python boom")', ""].join("\n"),
  );

  const diagnostics = await waitForDiagnostics(
    document.uri,
    (items) => items.some((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error),
    "Python runtime error diagnostic",
    PYTHON_WAIT_MS,
  );
  assert.equal(diagnostics.length, 1, "only the Python error diagnostic is published");
  const error = diagnostics[0];
  assert.equal(error.source, "EasyLog");
  assert.equal(error.code, "easylog-error");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /RuntimeError: python boom/);
  assert.match(error.message, /py-error\.py/);

  await waitForLineOutput(document, 0, "before", "Python console output before the error", PYTHON_WAIT_MS);
  assert.deepEqual(
    await easylogHoverTexts(document, 1),
    [],
    "Python error line is not duplicated by a custom hover",
  );
}

async function testPythonShowValues(): Promise<void> {
  const document = await openFile("py-values.py", "secret = 7\nprint('visible')\n");
  await waitForLineOutput(document, 1, "visible", "Python console-only default", PYTHON_WAIT_MS);
  assert.equal((await easylogHoverTexts(document, 0)).length, 0, "no probe by default");

  const config = vscode.workspace.getConfiguration("easylog");
  await config.update("showValues", true, vscode.ConfigurationTarget.Global);
  await waitForLineOutput(document, 0, "secret = 7", "Python showValues enabled at runtime", PYTHON_WAIT_MS);
  await waitForLineOutput(document, 1, "visible", "Python console output after enabling showValues", PYTHON_WAIT_MS);

  await config.update("showValues", false, vscode.ConfigurationTarget.Global);
  await waitForNoOutput(document, 0, "Python showValues disabled at runtime", PYTHON_WAIT_MS);
  await waitForLineOutput(document, 1, "visible", "Python console output after disabling showValues", PYTHON_WAIT_MS);
}

async function testPythonStartStopCurrentFile(): Promise<void> {
  const document = await openFile("py-startstop.py", 'print("python start-stop")\n');
  await waitForLineOutput(document, 0, "python start-stop", "initial Python output", PYTHON_WAIT_MS);

  await vscode.commands.executeCommand("easylog.stopCurrentFile");
  await waitForNoOutput(document, 0, "stop Python file", PYTHON_WAIT_MS);

  await vscode.commands.executeCommand("easylog.startCurrentFile");
  await waitForLineOutput(document, 0, "python start-stop", "restart Python file", PYTHON_WAIT_MS);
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
