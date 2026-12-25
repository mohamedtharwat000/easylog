"use strict";

const vscode = require("vscode");

const { hoverMarkdown, mergeLanguage, parseDiagnosticMessage } = require("../shared/dialog");

const COPY_COMMAND = "easylog.copyOutput";

const LSP_SEVERITY = {
  1: vscode.DiagnosticSeverity.Error,
  2: vscode.DiagnosticSeverity.Warning,
  3: vscode.DiagnosticSeverity.Information,
  4: vscode.DiagnosticSeverity.Hint,
};

const AFTER_MARGIN = "0 0 0 1.5em";

function clampPosition(document, position) {
  const line = Math.max(0, Math.min(document.lineCount - 1, Math.trunc(Number(position?.line) || 0)));
  const maxCharacter = document.lineAt(line).text.length;
  const character = Math.max(0, Math.min(maxCharacter, Math.trunc(Number(position?.character) || 0)));
  return new vscode.Position(line, character);
}

function toRange(document, range) {
  if (!document) {
    const start = range?.start || {};
    const end = range?.end || start;
    return new vscode.Range(
      Math.max(0, Math.trunc(Number(start.line) || 0)),
      Math.max(0, Math.trunc(Number(start.character) || 0)),
      Math.max(0, Math.trunc(Number(end.line) || 0)),
      Math.max(0, Math.trunc(Number(end.character) || 0)),
    );
  }
  const start = clampPosition(document, range?.start);
  const clampedEnd = clampPosition(document, range?.end);
  return new vscode.Range(start, clampedEnd.isBefore(start) ? start : clampedEnd);
}

/**
 * Convert the server's Markdown diagnostics into VS Code diagnostics plus
 * per-line data used for inline previews, hover dialogs, and copy actions.
 */
function convertDiagnostics(uriString, rawDiagnostics) {
  const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uriString);
  const diagnostics = [];
  const lines = new Map();

  for (const raw of rawDiagnostics) {
    if (!raw) continue;
    const range = toRange(document, raw.range);
    const { preview, detail, language } = parseDiagnosticMessage(raw.message);
    const fullText = detail || preview;
    const severity = LSP_SEVERITY[raw.severity] ?? vscode.DiagnosticSeverity.Hint;

    const diagnostic = new vscode.Diagnostic(range, fullText, severity);
    diagnostic.source = raw.source || "EasyLog";
    if (typeof raw.code === "string" || typeof raw.code === "number") diagnostic.code = raw.code;
    diagnostics.push(diagnostic);

    const line = range.start.line;
    const existing = lines.get(line);
    if (existing) {
      existing.preview += `  │  ${preview}`;
      existing.detail += `\n${fullText}`;
      existing.language = mergeLanguage(existing.language, language);
      existing.isError = existing.isError || severity === vscode.DiagnosticSeverity.Error;
    } else {
      lines.set(line, {
        preview,
        detail: fullText,
        language,
        isError: severity === vscode.DiagnosticSeverity.Error,
      });
    }
  }
  return { diagnostics, lines };
}

function previewOptions(preview, color) {
  return {
    after: {
      contentText: preview,
      color: new vscode.ThemeColor(color),
      fontStyle: "normal",
      fontWeight: "normal",
      margin: AFTER_MARGIN,
    },
  };
}

/**
 * Owns everything shown in the editor: diagnostics (Problems panel and error
 * underlines), inline previews, rich hover popups, and copied full output.
 */
class EasyLogView {
  constructor() {
    this.collection = vscode.languages.createDiagnosticCollection("easylog");
    // uri -> Map<line, { preview, detail, isError }>
    this.linesByUri = new Map();
    this.disposed = false;

    this.hintType = vscode.window.createTextEditorDecorationType({
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    this.errorType = vscode.window.createTextEditorDecorationType({
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    this.visibleEditorsListener = vscode.window.onDidChangeVisibleTextEditors(() => {
      this.refreshVisibleEditors();
    });
  }

  update(uriString, rawDiagnostics) {
    if (this.disposed) return;
    const { diagnostics, lines } = convertDiagnostics(uriString, rawDiagnostics || []);
    const uri = vscode.Uri.parse(uriString);
    this.collection.set(uri, diagnostics);
    if (lines.size === 0) this.linesByUri.delete(uriString);
    else this.linesByUri.set(uriString, lines);
    this.refreshUri(uriString);
  }

  clear(uriString) {
    if (this.disposed) return;
    this.collection.delete(vscode.Uri.parse(uriString));
    this.linesByUri.delete(uriString);
    this.refreshUri(uriString);
  }

  clearAll() {
    if (this.disposed) return;
    this.collection.clear();
    this.linesByUri.clear();
    this.refreshVisibleEditors();
  }

  detail(uriString, line) {
    return this.linesByUri.get(uriString)?.get(line)?.detail;
  }

  hover(uriString, line) {
    if (this.disposed) return null;
    const entry = this.linesByUri.get(uriString)?.get(line);
    if (!entry) return null;

    const args = encodeURIComponent(JSON.stringify([uriString, line]));
    const markdown = new vscode.MarkdownString(
      hoverMarkdown(
        line,
        entry.detail,
        {
          label: "Copy full output",
          href: `command:${COPY_COMMAND}?${args}`,
        },
        entry.language,
      ),
    );
    markdown.isTrusted = { enabledCommands: [COPY_COMMAND] };
    return new vscode.Hover(markdown);
  }

  refreshUri(uriString) {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uriString) this.applyToEditor(editor);
    }
  }

  refreshVisibleEditors() {
    for (const editor of vscode.window.visibleTextEditors) this.applyToEditor(editor);
  }

  applyToEditor(editor) {
    const uriString = editor.document.uri.toString();
    const lines = this.linesByUri.get(uriString);
    const hints = [];
    const errors = [];

    if (lines) {
      for (const [lineNumber, entry] of lines) {
        if (lineNumber < 0 || lineNumber >= editor.document.lineCount) continue;
        const target = entry.isError ? errors : hints;
        const color = entry.isError ? "errorForeground" : "editorInlayHint.foreground";
        target.push({
          range: editor.document.lineAt(lineNumber).range,
          renderOptions: previewOptions(entry.preview, color),
        });
      }
    }

    editor.setDecorations(this.hintType, hints);
    editor.setDecorations(this.errorType, errors);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.visibleEditorsListener.dispose();
    this.hintType.dispose();
    this.errorType.dispose();
    this.collection.dispose();
    this.linesByUri.clear();
  }
}

module.exports = { COPY_COMMAND, EasyLogView };
