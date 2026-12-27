import {
  diagnosticMessage,
  dialogTooltipMarkdown,
  mergeDataTypes,
  mergeLanguage,
} from "../../shared/dialog";
import type { DialogLanguage, DiagnosticMarkup } from "../../shared/dialog";
import { capText, logPrefix } from "./format";

const MAX_INLINE_ITEMS = 5;
const MAX_DETAIL_LENGTH = 60000;

export interface DiagnosticEvent {
  kind: "error" | "info" | "log" | "value" | string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  preview: string;
  text: string;
  method?: string;
  name?: string;
  textLanguage?: string;
  dataType?: string;
}

export interface DiagnosticDocument {
  lines: string[];
  lineLength(line: number): number;
}

export interface DiagnosticRun {
  eventsByLine: Map<number, DiagnosticEvent[]>;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  severity: number;
  source: string;
  code: string;
  message: DiagnosticMarkup;
  data?: { dataType?: string };
}

export interface InlayHint {
  position: LspPosition;
  label: string;
  tooltip: { kind: "markdown"; value: string };
  paddingLeft: boolean;
  paddingRight: boolean;
}

interface DetailPart {
  text: string;
  language: DialogLanguage;
}

/** Collapse a value to a single short line for the inline preview. */
function sanitizePreview(value: unknown): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .trim();
}

function normalizeText(value: unknown): string {
  return String(value ?? "").replace(/\r\n?/g, "\n").trimEnd();
}

/** Full, multi-line text for the diagnostic dialog. */
function formatEventDetail(event: DiagnosticEvent): string {
  if (event.kind === "value") {
    const expanded = normalizeText(event.text ?? event.preview) || "(undefined)";
    return event.name ? `${event.name} = ${expanded}` : expanded;
  }
  if (event.kind === "log") return logPrefix(event.method) + normalizeText(event.text ?? event.preview);
  if (event.kind === "info") return `[EasyLog] ${normalizeText(event.text ?? event.preview)}`;
  return normalizeText(event.text ?? event.preview);
}

function eventLanguage(event: DiagnosticEvent): DialogLanguage {
  if (event.kind === "log" || event.kind === "value") {
    switch (event.textLanguage) {
      case "json":
      case "js":
      case "python":
      case "lua":
      case "c":
      case "cpp":
        return event.textLanguage;
      default:
        break;
    }
  }
  return "text";
}

/** Pick one fence language for all events shown on a line. */
function combinedLanguage(parts: DetailPart[]): DialogLanguage {
  let language: DialogLanguage = "text";
  for (const part of parts) language = mergeLanguage(language, part.language);
  return language;
}

function clampPosition(
  lines: string[],
  line: unknown,
  character: unknown,
): { line: number; character: number } {
  const safeLine = Math.max(0, Math.min(lines.length - 1, Math.trunc(Number(line) || 0)));
  const maxCharacter = lines[safeLine] ? lines[safeLine].length : 0;
  const safeCharacter = Math.max(0, Math.min(maxCharacter, Math.trunc(Number(character) || 0)));
  return { line: safeLine, character: safeCharacter };
}

function buildErrorRange(lines: string[], event: DiagnosticEvent): LspRange {
  const start = clampPosition(lines, event.line, event.column);
  let end = clampPosition(
    lines,
    event.endLine ?? event.line,
    event.endColumn ?? (Number(event.column) || 0) + 1,
  );
  if (end.line < start.line || (end.line === start.line && end.character < start.character)) {
    end = { line: start.line, character: start.character };
  }
  if (end.line === start.line && end.character === start.character) {
    const lineLength = lines[start.line] ? lines[start.line].length : 0;
    if (start.character < lineLength) {
      end = { line: start.line, character: start.character + 1 };
    } else if (start.character > 0) {
      start.character -= 1;
    }
  }
  return {
    start: { line: start.line, character: start.character },
    end: { line: end.line, character: end.character },
  };
}

function buildInlayHint(
  doc: DiagnosticDocument,
  lineNumber: number,
  previewLine: string,
  detail: string,
  language: DialogLanguage,
  dataType: string | undefined,
): InlayHint {
  return {
    position: { line: lineNumber, character: doc.lineLength(lineNumber) },
    label: previewLine,
    // The hint label is already the compact inline preview, so the dialog
    // contains only the header type and full, pretty-printed block.
    tooltip: { kind: "markdown", value: dialogTooltipMarkdown(detail, language, dataType) },
    paddingLeft: true,
    paddingRight: false,
  };
}

function buildLine(
  doc: DiagnosticDocument,
  lineNumber: number,
  events: DiagnosticEvent[],
  inlineHints: boolean,
): { diagnostics: LspDiagnostic[]; hints: InlayHint[]; detail: string; dataType?: string } | null {
  const errors: DiagnosticEvent[] = [];
  const infoEvents: DiagnosticEvent[] = [];
  for (const event of events) {
    if (!event) continue;
    if (event.kind === "error") errors.push(event);
    else infoEvents.push(event);
  }

  // The inline preview is compact and deduplicated.
  const seen = new Set<string>();
  const items: Array<{ event: DiagnosticEvent; preview: string }> = [];
  for (const event of infoEvents) {
    const preview = sanitizePreview(event.preview);
    if (!preview || seen.has(preview)) continue;
    seen.add(preview);
    items.push({ event, preview });
  }
  if (errors.length === 0 && items.length === 0) return null;

  const previewParts: string[] = [];
  if (errors.length > 0) previewParts.push(sanitizePreview(errors[0].preview) || "Error");
  const shown = items.slice(0, MAX_INLINE_ITEMS);
  for (const item of shown) previewParts.push(item.preview);
  if (items.length > shown.length) previewParts.push(`… (+${items.length - shown.length} more)`);
  const previewLine = previewParts.join("  │  ");

  // The dialog always has every event in full, even when the preview is capped.
  const detailParts: DetailPart[] = errors.map((error) => ({
    text: normalizeText(error.text || error.preview || "Error"),
    language: "text",
  }));
  for (const item of items) {
    detailParts.push({ text: formatEventDetail(item.event), language: eventLanguage(item.event) });
  }
  const nonEmptyParts = detailParts.filter((part) => part.text);
  const language = combinedLanguage(nonEmptyParts);
  const detail = capText(
    nonEmptyParts.map((part) => part.text).join("\n").trimEnd(),
    MAX_DETAIL_LENGTH,
    "\n… more output truncated",
  );
  let dataType: string | undefined;
  for (const error of errors) dataType = mergeDataTypes(dataType, error.dataType);
  for (const item of items) dataType = mergeDataTypes(dataType, item.event.dataType);
  const message = diagnosticMessage(previewLine, detail, language);

  // Error lines stay diagnostics so they keep their red range and copy
  // action. Value-only lines become inlay hints for clients that request
  // them (Zed), because Zed only lets the pointer hover hints, not inline
  // diagnostic previews.
  const diagnostics: LspDiagnostic[] = [];
  const hints: InlayHint[] = [];
  if (errors.length > 0) {
    diagnostics.push({
      range: buildErrorRange(doc.lines, errors[0]),
      severity: 1,
      source: "EasyLog",
      code: "easylog-error",
      message,
      ...(dataType ? { data: { dataType } } : {}),
    });
  } else if (inlineHints) {
    hints.push(
      buildInlayHint(doc, lineNumber, previewLine, detail || previewLine, language, dataType),
    );
  } else {
    diagnostics.push({
      range: {
        start: { line: lineNumber, character: doc.lineLength(lineNumber) },
        end: { line: lineNumber, character: doc.lineLength(lineNumber) },
      },
      severity: 4,
      source: "EasyLog",
      code: "easylog-value",
      message,
      ...(dataType ? { data: { dataType } } : {}),
    });
  }
  return { diagnostics, hints, detail: detail || previewLine, dataType };
}

/**
 * Turn the events collected for one run into inline output and the per-line
 * full detail used by dialogs. In default mode value output is published as
 * hint diagnostics (VS Code reads those); in inline-hint mode value output is
 * published as LSP inlay hints, whose label itself can be hovered.
 */
export function buildDiagnostics(
  doc: DiagnosticDocument,
  run: DiagnosticRun,
  inlineHints = false,
): { diagnostics: LspDiagnostic[]; hints: InlayHint[]; lineDetails: Map<number, string> } {
  const diagnostics: LspDiagnostic[] = [];
  const hints: InlayHint[] = [];
  const lineDetails = new Map<number, string>();
  const lineNumbers = Array.from(run.eventsByLine.keys()).sort((a, b) => a - b);

  for (const lineNumber of lineNumbers) {
    if (!Number.isInteger(lineNumber) || lineNumber < 0 || lineNumber >= doc.lines.length) continue;
    const events = run.eventsByLine.get(lineNumber);
    if (!events || events.length === 0) continue;

    const built = buildLine(doc, lineNumber, events, inlineHints);
    if (!built) continue;
    diagnostics.push(...built.diagnostics);
    hints.push(...built.hints);
    lineDetails.set(lineNumber, built.detail);
  }

  return { diagnostics, hints, lineDetails };
}
