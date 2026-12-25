"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const workspaceDir = process.env.EASYLOG_TEST_WORKSPACE;
const pauseDir = process.env.EASYLOG_TEST_PAUSE_DIR;
const disabledFile = path.join(path.dirname(pauseDir), "disabled");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label, check, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      // Keep polling until the timeout so transient API states are harmless.
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function easylogDiagnostics(uri) {
  return vscode.languages.getDiagnostics(uri).filter((diagnostic) => diagnostic.source === "EasyLog");
}

function waitForDiagnostics(uri, predicate, label) {
  return waitFor(label, () => {
    const diagnostics = easylogDiagnostics(uri);
    return predicate(diagnostics) ? diagnostics : null;
  });
}

async function openFile(name, content) {
  const filename = path.join(workspaceDir, name);
  fs.writeFileSync(filename, content, "utf8");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filename));
  await vscode.window.showTextDocument(document);
  return document;
}

async function testLiveOutputHoverAndCopy() {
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

  const structuredHovers = await vscode.commands.executeCommand(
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
        text.includes("```js\ndoubled: [\n  2,\n  4,\n  6\n]\n```") &&
        text.includes("[Copy full output](command:easylog.copyOutput?"),
    ),
    `expected syntax-highlighted hover dialog, got: ${JSON.stringify(structuredTexts)}`,
  );

  const hovers = await vscode.commands.executeCommand(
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
        text.includes("**EasyLog** · line 3") &&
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

async function testRuntimeError() {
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
  assert.equal(error.source, "EasyLog");
  assert.equal(error.code, "easylog-error");
  assert.equal(error.range.start.line, 1);
  assert.match(error.message, /Error: boom/);
  assert.match(error.message, /error\.ts/);
}

async function testAsyncOutput() {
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

async function testToggleCurrentFile() {
  const document = await openFile("toggle.ts", 'console.log("toggle-visible");\n');
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "toggle-visible"),
    "initial toggle file output",
  );

  await vscode.commands.executeCommand("easylog.toggleCurrentFile");
  await waitForDiagnostics(document.uri, (diagnostics) => diagnostics.length === 0, "pause current file");
  assert.ok(fs.existsSync(pauseDir), "pause directory exists after pausing a file");

  await vscode.commands.executeCommand("easylog.toggleCurrentFile");
  await waitForDiagnostics(
    document.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "toggle-visible"),
    "resume current file",
  );
}

async function testGlobalToggleAndResumeAll() {
  const toggleDoc = vscode.workspace.textDocuments.find((doc) => doc.uri.fsPath.endsWith("toggle.ts"));
  const globalDoc = await openFile("global.ts", 'console.log("global-visible");\n');
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "global file output",
  );

  await vscode.commands.executeCommand("easylog.toggleGlobal");
  await waitForDiagnostics(globalDoc.uri, (diagnostics) => diagnostics.length === 0, "disable globally");
  await waitForDiagnostics(toggleDoc.uri, (diagnostics) => diagnostics.length === 0, "clear other file globally");
  assert.ok(fs.existsSync(disabledFile), "global disabled marker exists");

  await vscode.commands.executeCommand("easylog.toggleGlobal");
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "enable globally",
  );
  assert.ok(!fs.existsSync(disabledFile), "global disabled marker removed");

  // Per-file pause + global disable are independent; resume-all clears both.
  await vscode.commands.executeCommand("easylog.toggleCurrentFile");
  await waitForDiagnostics(globalDoc.uri, (diagnostics) => diagnostics.length === 0, "pause current before resume-all");
  await vscode.commands.executeCommand("easylog.toggleGlobal");
  await waitForDiagnostics(toggleDoc.uri, (diagnostics) => diagnostics.length === 0, "disable globally before resume-all");
  assert.ok(fs.existsSync(disabledFile), "both pause switches are active");

  await vscode.commands.executeCommand("easylog.resumeAllFiles");
  await waitForDiagnostics(
    globalDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "global-visible"),
    "resume-all restores the paused file",
  );
  await waitForDiagnostics(
    toggleDoc.uri,
    (diagnostics) => diagnostics.some((diagnostic) => diagnostic.message === "toggle-visible"),
    "resume-all restores all files",
  );
  assert.ok(!fs.existsSync(disabledFile), "resume-all clears global disable");
  assert.ok(!fs.existsSync(pauseDir), "resume-all clears per-file pauses");
}

async function testConfigurationChange() {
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

async function run() {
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
    testToggleCurrentFile,
    testGlobalToggleAndResumeAll,
    testConfigurationChange,
  ];
  for (const test of tests) {
    console.log(`EasyLog VS Code test: ${test.name}`);
    await test();
  }
  console.log(`EasyLog VS Code tests passed (${tests.length})`);
}

module.exports = { run };
