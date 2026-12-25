"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

const { resolveDocumentPath } = require("../shared/document");
const { createPauseStore } = require("../shared/pause");
const { LspClient } = require("./lsp-client");
const { COPY_COMMAND, EasyLogView } = require("./view");

const SERVER_PATH = path.join(__dirname, "..", "server", "dist", "easylog-server.cjs");
const RESTART_DELAY_MS = 1000;

const LANGUAGE_IDS = new Set(["javascript", "typescript", "javascriptreact", "typescriptreact"]);
const LANGUAGE_SELECTOR = Array.from(LANGUAGE_IDS, (language) => ({ language }));

const SETTING_KEYS = [
  "debounceMs",
  "timeoutMs",
  "syncTimeoutMs",
  "showValues",
  "maxFileSizeBytes",
  "maxRunners",
];

function isSupportedDocument(document) {
  return Boolean(document && LANGUAGE_IDS.has(document.languageId));
}

function workspaceFolders() {
  return vscode.workspace.workspaceFolders || [];
}

/** Root used exactly like the server: first existing folder, else home. */
function workspaceRoot() {
  for (const folder of workspaceFolders()) {
    if (folder.uri.scheme === "file" && fs.existsSync(folder.uri.fsPath)) return folder.uri.fsPath;
  }
  return os.homedir();
}

function readSettings() {
  const config = vscode.workspace.getConfiguration("easylog");
  const settings = {};
  for (const key of SETTING_KEYS) {
    const value = config.get(key);
    if (value !== undefined) settings[key] = value;
  }
  return settings;
}

function activate(context) {
  const output = vscode.window.createOutputChannel("EasyLog");
  const view = new EasyLogView();
  const pauseStore = createPauseStore();
  const rootDir = workspaceRoot();

  let client = null;
  let starting = null;
  let restartTimer = null;
  let disposed = false;
  let disposePromise = null;
  let errorShown = false;
  const openedUris = new Set();

  // -- Server lifecycle -----------------------------------------------------

  async function startClient() {
    if (!fs.existsSync(SERVER_PATH)) {
      throw new Error(`EasyLog server bundle not found at ${SERVER_PATH}. Run "npm run build" first.`);
    }

    let candidate;
    candidate = new LspClient({
      serverPath: SERVER_PATH,
      cwd: rootDir,
      onDiagnostics: (uri, diagnostics) => view.update(uri, diagnostics),
      onLog: (text) => output.append(text),
      onExit: (info) => handleServerExit(candidate, info),
    });

    const folders = workspaceFolders();
    try {
      await candidate.start({
        rootUri: folders.length > 0 ? folders[0].uri.toString() : null,
        workspaceFolders: folders.map((folder) => ({
          uri: folder.uri.toString(),
          name: folder.name,
        })),
        initializationOptions: readSettings(),
      });
    } catch (error) {
      await candidate.stop();
      throw error;
    }

    if (disposed) {
      await candidate.stop();
      return null;
    }

    client = candidate;
    errorShown = false;
    openedUris.clear();
    for (const document of vscode.workspace.textDocuments) {
      if (isSupportedDocument(document)) sendOpen(candidate, document);
    }
    output.appendLine(`EasyLog ready (${rootDir})`);
    return candidate;
  }

  function ensureClient() {
    if (disposed) return Promise.resolve(null);
    if (client) return Promise.resolve(client);
    if (starting) return starting;

    starting = startClient()
      .catch((error) => {
        const message = error && error.message ? error.message : String(error);
        output.appendLine(`EasyLog server failed to start: ${message}`);
        if (!errorShown) {
          errorShown = true;
          vscode.window.showErrorMessage("EasyLog failed to start. See the EasyLog output for details.");
        }
        throw error;
      })
      .finally(() => {
        starting = null;
      });
    return starting;
  }

  function withClient(action) {
    ensureClient()
      .then((active) => {
        if (active) action(active);
      })
      .catch(() => {
        // Startup errors are already reported by ensureClient.
      });
  }

  function handleServerExit(dead, info) {
    if (dead !== client) return;
    client = null;
    openedUris.clear();
    view.clearAll();
    if (disposed) return;

    const reason = info && info.error ? info.error.message : (info && info.signal) || `code ${info && info.code}`;
    output.appendLine(`EasyLog server stopped unexpectedly (${reason}).`);
    scheduleRestart();
  }

  function scheduleRestart() {
    if (disposed || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      withClient(() => {});
    }, RESTART_DELAY_MS);
  }

  // -- Document synchronization --------------------------------------------

  function sendOpen(active, document) {
    const uri = document.uri.toString();
    if (openedUris.has(uri)) return;
    openedUris.add(uri);
    active.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: document.languageId,
        version: document.version,
        text: document.getText(),
      },
    });
  }

  function sendChange(active, document) {
    const uri = document.uri.toString();
    if (!openedUris.has(uri)) {
      sendOpen(active, document);
      return;
    }
    active.notify("textDocument/didChange", {
      textDocument: { uri, version: document.version },
      contentChanges: [{ text: document.getText() }],
    });
  }

  function sendClose(active, uri) {
    if (!openedUris.delete(uri)) return;
    active.notify("textDocument/didClose", { textDocument: { uri } });
  }

  function sendSave(active, uri) {
    if (openedUris.has(uri)) active.notify("textDocument/didSave", { textDocument: { uri } });
  }

  // -- Commands -------------------------------------------------------------

  function currentFilename() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isSupportedDocument(editor.document)) {
      vscode.window.showWarningMessage("Open a JavaScript or TypeScript file first.");
      return null;
    }
    return resolveDocumentPath(editor.document.uri.toString(), editor.document.languageId, rootDir);
  }

  function startCurrentFile() {
    const filename = currentFilename();
    if (!filename) return;
    pauseStore.startFile(filename);
    vscode.window.setStatusBarMessage(`EasyLog started for ${path.basename(filename)}`, 3000);
  }

  function stopCurrentFile() {
    const filename = currentFilename();
    if (!filename) return;
    pauseStore.stopFile(filename);
    vscode.window.setStatusBarMessage(`EasyLog stopped for ${path.basename(filename)}`, 3000);
  }

  function startGlobal() {
    pauseStore.startGlobal();
    vscode.window.setStatusBarMessage("EasyLog started globally", 3000);
  }

  function stopGlobal() {
    pauseStore.stopGlobal();
    vscode.window.setStatusBarMessage("EasyLog stopped globally", 3000);
  }

  async function copyOutput(uriString, line) {
    const detail = view.detail(uriString, line);
    if (detail === undefined) return;
    await vscode.env.clipboard.writeText(detail);
    vscode.window.setStatusBarMessage("EasyLog output copied", 2000);
  }

  // -- Wiring ---------------------------------------------------------------

  const disposables = [
    output,
    view,
    vscode.commands.registerCommand("easylog.startCurrentFile", startCurrentFile),
    vscode.commands.registerCommand("easylog.stopCurrentFile", stopCurrentFile),
    vscode.commands.registerCommand("easylog.startGlobal", startGlobal),
    vscode.commands.registerCommand("easylog.stopGlobal", stopGlobal),
    vscode.commands.registerCommand(COPY_COMMAND, copyOutput),
    vscode.languages.registerHoverProvider(LANGUAGE_SELECTOR, {
      provideHover: (document, position) => view.hover(document.uri.toString(), position.line),
    }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (isSupportedDocument(document)) withClient((active) => sendOpen(active, document));
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (isSupportedDocument(event.document)) withClient((active) => sendChange(active, event.document));
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const uri = document.uri.toString();
      view.clear(uri);
      if (isSupportedDocument(document)) withClient((active) => sendClose(active, uri));
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!isSupportedDocument(document)) return;
      const uri = document.uri.toString();
      withClient((active) => sendSave(active, uri));
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("easylog")) return;
      withClient((active) => {
        active.notify("workspace/didChangeConfiguration", { settings: readSettings() });
      });
    }),
    { dispose: () => void disposeSession() },
  ];
  context.subscriptions.push(...disposables);

  async function disposeSession() {
    if (disposePromise) return disposePromise;
    disposed = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    disposePromise = (async () => {
      if (starting) {
        try {
          await starting;
        } catch (error) {
          // Startup failure was already reported.
        }
      }
      const active = client;
      client = null;
      openedUris.clear();
      if (active) await active.stop();
    })();
    return disposePromise;
  }

  sessionDispose = disposeSession;
  withClient(() => {});
}

let sessionDispose = null;

async function deactivate() {
  const dispose = sessionDispose;
  sessionDispose = null;
  if (dispose) await dispose();
}

module.exports = { activate, deactivate };
