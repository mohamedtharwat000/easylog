import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";

import { resolveDocumentPath } from "../shared/document";
import {
  supportedLanguageDisplayList,
  supportedLanguageIds,
} from "../shared/languages";
import { createPauseStore } from "../shared/pause";
import { LspClient } from "./lsp-client";
import type { LspExitInfo } from "./lsp-client";
import { COPY_COMMAND, EasyLogView } from "./view";

const SERVER_PATH = path.join(__dirname, "..", "server", "dist", "easylog-server.cjs");
const RESTART_DELAY_MS = 1000;

const LANGUAGE_IDS = new Set(supportedLanguageIds());
const LANGUAGE_SELECTOR = Array.from(LANGUAGE_IDS, (language) => ({ language }));

const SETTING_KEYS = [
  "debounceMs",
  "timeoutMs",
  "syncTimeoutMs",
  "showValues",
  "maxFileSizeBytes",
  "maxRunners",
] as const;

function isSupportedDocument(document: vscode.TextDocument | undefined): document is vscode.TextDocument {
  return Boolean(document && LANGUAGE_IDS.has(document.languageId));
}

function workspaceFolders(): readonly vscode.WorkspaceFolder[] {
  return vscode.workspace.workspaceFolders || [];
}

/** Root used exactly like the server: first existing folder, else home. */
function workspaceRoot(): string {
  for (const folder of workspaceFolders()) {
    if (folder.uri.scheme === "file" && fs.existsSync(folder.uri.fsPath)) return folder.uri.fsPath;
  }
  return os.homedir();
}

function readSettings(): Record<string, unknown> {
  const config = vscode.workspace.getConfiguration("easylog");
  const settings: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const value = config.get<unknown>(key);
    if (value !== undefined) settings[key] = value;
  }
  return settings;
}

let sessionDispose: (() => Promise<void>) | null = null;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("EasyLog");
  const view = new EasyLogView();
  const pauseStore = createPauseStore();
  const rootDir = workspaceRoot();

  let client: LspClient | null = null;
  let starting: Promise<LspClient | null> | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  let errorShown = false;
  const openedUris = new Set<string>();

  // -- Server lifecycle -----------------------------------------------------

  async function startClient(): Promise<LspClient | null> {
    if (!fs.existsSync(SERVER_PATH)) {
      throw new Error(`EasyLog server bundle not found at ${SERVER_PATH}. Run "npm run build" first.`);
    }

    let candidate: LspClient | null = null;
    candidate = new LspClient({
      serverPath: SERVER_PATH,
      cwd: rootDir,
      onDiagnostics: (uri, diagnostics) => view.update(uri, diagnostics),
      onLog: (text) => output.append(text),
      onExit: (info) => {
        if (candidate) handleServerExit(candidate, info);
      },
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

  function ensureClient(): Promise<LspClient | null> {
    if (disposed) return Promise.resolve(null);
    if (client) return Promise.resolve(client);
    if (starting) return starting;

    starting = startClient()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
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

  function withClient(action: (active: LspClient) => void): void {
    ensureClient()
      .then((active) => {
        if (active) action(active);
      })
      .catch(() => {
        // Startup errors are already reported by ensureClient.
      });
  }

  function handleServerExit(dead: LspClient, info: LspExitInfo): void {
    if (dead !== client) return;
    client = null;
    openedUris.clear();
    view.clearAll();
    if (disposed) return;

    const reason = info && info.error ? info.error.message : (info && info.signal) || `code ${info && info.code}`;
    output.appendLine(`EasyLog server stopped unexpectedly (${reason}).`);
    scheduleRestart();
  }

  function scheduleRestart(): void {
    if (disposed || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      withClient(() => {});
    }, RESTART_DELAY_MS);
  }

  // -- Document synchronization --------------------------------------------

  function sendOpen(active: LspClient, document: vscode.TextDocument): void {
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

  function sendChange(active: LspClient, document: vscode.TextDocument): void {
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

  function sendClose(active: LspClient, uri: string): void {
    if (!openedUris.delete(uri)) return;
    active.notify("textDocument/didClose", { textDocument: { uri } });
  }

  function sendSave(active: LspClient, uri: string): void {
    if (openedUris.has(uri)) active.notify("textDocument/didSave", { textDocument: { uri } });
  }

  // -- Commands -------------------------------------------------------------

  function currentFilename(): string | null {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isSupportedDocument(editor.document)) {
      vscode.window.showWarningMessage(`Open a ${supportedLanguageDisplayList()} file first.`);
      return null;
    }
    return resolveDocumentPath(editor.document.uri.toString(), editor.document.languageId, rootDir);
  }

  function startCurrentFile(): void {
    const filename = currentFilename();
    if (!filename) return;
    pauseStore.startFile(filename);
    vscode.window.setStatusBarMessage(`EasyLog started for ${path.basename(filename)}`, 3000);
  }

  function stopCurrentFile(): void {
    const filename = currentFilename();
    if (!filename) return;
    pauseStore.stopFile(filename);
    vscode.window.setStatusBarMessage(`EasyLog stopped for ${path.basename(filename)}`, 3000);
  }

  function startGlobal(): void {
    pauseStore.startGlobal();
    vscode.window.setStatusBarMessage("EasyLog started globally", 3000);
  }

  function stopGlobal(): void {
    pauseStore.stopGlobal();
    vscode.window.setStatusBarMessage("EasyLog stopped globally", 3000);
  }

  async function copyOutput(uriString: string, line: number): Promise<void> {
    const detail = view.detail(uriString, line);
    if (detail === undefined) return;
    await vscode.env.clipboard.writeText(detail);
    vscode.window.setStatusBarMessage("EasyLog output copied", 2000);
  }

  // -- Wiring ---------------------------------------------------------------

  const disposables: vscode.Disposable[] = [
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
    vscode.languages.registerCodeActionsProvider(LANGUAGE_SELECTOR, {
      provideCodeActions: (document, _range, context) => {
        const actions: vscode.CodeAction[] = [];
        const seen = new Set<number>();
        for (const diagnostic of context.diagnostics) {
          if (
            diagnostic.source !== "EasyLog" ||
            diagnostic.severity !== vscode.DiagnosticSeverity.Error
          ) {
            continue;
          }
          const line = diagnostic.range.start.line;
          if (seen.has(line)) continue;
          seen.add(line);
          const action = new vscode.CodeAction(
            "EasyLog: Copy full output",
            vscode.CodeActionKind.QuickFix,
          );
          action.command = {
            command: COPY_COMMAND,
            title: "Copy full output",
            arguments: [document.uri.toString(), line],
          };
          actions.push(action);
        }
        return actions;
      },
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

  async function disposeSession(): Promise<void> {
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
        } catch {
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

export async function deactivate(): Promise<void> {
  const dispose = sessionDispose;
  sessionDispose = null;
  if (dispose) await dispose();
}
