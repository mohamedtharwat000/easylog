import * as vscode from "vscode";

import { hoverMarkdown, mergeDataTypes, mergeLanguage, parseDiagnosticMessage } from "../shared/dialog";
import type { DialogLanguage } from "../shared/dialog";

export const COPY_COMMAND = "easylog.copyOutput";

const LSP_SEVERITY: Record<number, vscode.DiagnosticSeverity> = {
  1: vscode.DiagnosticSeverity.Error,
  2: vscode.DiagnosticSeverity.Warning,
  3: vscode.DiagnosticSeverity.Information,
  4: vscode.DiagnosticSeverity.Hint,
};

const AFTER_MARGIN = "0 0 0 1.5em";

interface RawPosition {
  line?: unknown;
  character?: unknown;
}

interface RawRange {
  start?: RawPosition;
  end?: RawPosition;
}

interface RawDiagnostic {
  range?: RawRange;
  message?: unknown;
  severity?: unknown;
  source?: unknown;
  code?: unknown;
  data?: unknown;
}

interface LineEntry {
  preview: string;
  detail: string;
  language: DialogLanguage;
  isError: boolean;
  dataType?: string;
}

function rawDataType(diagnostic: RawDiagnostic): string | undefined {
  const data = diagnostic.data;
  if (!data || typeof data !== "object" || !("dataType" in data)) return undefined;
  const value = (data as { dataType?: unknown }).dataType;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function clampPosition(
  document: vscode.TextDocument,
  position: RawPosition | undefined,
): vscode.Position {
  const line = Math.max(
    0,
    Math.min(document.lineCount - 1, Math.trunc(Number(position?.line) || 0)),
  );
  const maxCharacter = document.lineAt(line).text.length;
  const character = Math.max(
    0,
    Math.min(maxCharacter, Math.trunc(Number(position?.character) || 0)),
  );
  return new vscode.Position(line, character);
}

function toRange(document: vscode.TextDocument | undefined, range: RawRange | undefined): vscode.Range {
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
function convertDiagnostics(
  uriString: string,
  rawDiagnostics: unknown[],
): { diagnostics: vscode.Diagnostic[]; lines: Map<number, LineEntry> } {
  const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uriString);
  const diagnostics: vscode.Diagnostic[] = [];
  const lines = new Map<number, LineEntry>();

  for (const raw of rawDiagnostics) {
    if (!raw || typeof raw !== "object") continue;
    const diagnostic = raw as RawDiagnostic;
    const range = toRange(document, diagnostic.range);
    const { preview, detail, language } = parseDiagnosticMessage(diagnostic.message);
    const fullText = detail || preview;
    const dataType = rawDataType(diagnostic);
    const severity =
      (typeof diagnostic.severity === "number" ? LSP_SEVERITY[diagnostic.severity] : undefined) ??
      vscode.DiagnosticSeverity.Hint;

    const converted = new vscode.Diagnostic(range, fullText, severity);
    converted.source = typeof diagnostic.source === "string" && diagnostic.source ? diagnostic.source : "EasyLog";
    if (typeof diagnostic.code === "string" || typeof diagnostic.code === "number") {
      converted.code = diagnostic.code;
    }
    // Value-only lines arrive as Hint diagnostics, but VS Code renders every
    // published diagnostic as a native marker hover on top of our own hover
    // dialog, which showed each logged value twice. Publish only real
    // diagnostics (errors, warnings, info) and keep Hint lines solely in the
    // inline preview + hover provider + copy command.
    if (severity !== vscode.DiagnosticSeverity.Hint) diagnostics.push(converted);

    const line = range.start.line;
    const existing = lines.get(line);
    if (existing) {
      existing.preview += `  │  ${preview}`;
      existing.detail += `\n${fullText}`;
      existing.language = mergeLanguage(existing.language, language);
      existing.dataType = mergeDataTypes(existing.dataType, dataType);
      existing.isError = existing.isError || severity === vscode.DiagnosticSeverity.Error;
    } else {
      lines.set(line, {
        preview,
        detail: fullText,
        language,
        isError: severity === vscode.DiagnosticSeverity.Error,
        dataType,
      });
    }
  }
  return { diagnostics, lines };
}

function previewOptions(
  preview: string,
  color: string,
): vscode.DecorationInstanceRenderOptions {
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
export class EasyLogView {
  collection: vscode.DiagnosticCollection;
  linesByUri: Map<string, Map<number, LineEntry>>;
  disposed: boolean;
  hintType: vscode.TextEditorDecorationType;
  errorType: vscode.TextEditorDecorationType;
  visibleEditorsListener: vscode.Disposable;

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

  update(uriString: string, rawDiagnostics: unknown): void {
    if (this.disposed) return;
    const { diagnostics, lines } = convertDiagnostics(
      uriString,
      Array.isArray(rawDiagnostics) ? rawDiagnostics : [],
    );
    const uri = vscode.Uri.parse(uriString);
    this.collection.set(uri, diagnostics);
    if (lines.size === 0) this.linesByUri.delete(uriString);
    else this.linesByUri.set(uriString, lines);
    this.refreshUri(uriString);
  }

  clear(uriString: string): void {
    if (this.disposed) return;
    this.collection.delete(vscode.Uri.parse(uriString));
    this.linesByUri.delete(uriString);
    this.refreshUri(uriString);
  }

  clearAll(): void {
    if (this.disposed) return;
    this.collection.clear();
    this.linesByUri.clear();
    this.refreshVisibleEditors();
  }

  detail(uriString: string, line: number): string | undefined {
    return this.linesByUri.get(uriString)?.get(line)?.detail;
  }

  hover(uriString: string, line: number): vscode.Hover | null {
    if (this.disposed) return null;
    const entry = this.linesByUri.get(uriString)?.get(line);
    // Error lines are published as VS Code diagnostics, whose native marker
    // hover already shows the full error text. Returning a custom hover for
    // the same line would render the error twice, so leave errors to VS Code
    // (copying is available through the Quick Fix code action / copy command).
    if (!entry || entry.isError) return null;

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
        entry.dataType,
      ),
    );
    markdown.isTrusted = { enabledCommands: [COPY_COMMAND] };
    return new vscode.Hover(markdown);
  }

  refreshUri(uriString: string): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uriString) this.applyToEditor(editor);
    }
  }

  refreshVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) this.applyToEditor(editor);
  }

  applyToEditor(editor: vscode.TextEditor): void {
    const uriString = editor.document.uri.toString();
    const lines = this.linesByUri.get(uriString);
    const hints: vscode.DecorationOptions[] = [];
    const errors: vscode.DecorationOptions[] = [];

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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.visibleEditorsListener.dispose();
    this.hintType.dispose();
    this.errorType.dispose();
    this.collection.dispose();
    this.linesByUri.clear();
  }
}
