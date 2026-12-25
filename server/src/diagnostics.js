"use strict";

const { diagnosticMessage, dialogMarkdown } = require("../../shared/dialog");
const { capText, logPrefix } = require("./format");

const MAX_INLINE_ITEMS = 5;
const MAX_DETAIL_LENGTH = 60000;

/** Collapse a value to a single short line for the inline preview. */
function sanitizePreview(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .trim();
}

function normalizeText(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trimEnd();
}

/** Full, multi-line text for the diagnostic dialog. */
function formatEventDetail(event) {
  if (event.kind === "value") {
    const expanded = normalizeText(event.text ?? event.preview) || "(undefined)";
    return event.name ? `${event.name} = ${expanded}` : expanded;
  }
  if (event.kind === "log") return logPrefix(event.method) + normalizeText(event.text ?? event.preview);
  if (event.kind === "info") return `[EasyLog] ${normalizeText(event.text ?? event.preview)}`;
  return normalizeText(event.text ?? event.preview);
}

function eventLanguage(event) {
  if (event.kind === "log" || event.kind === "value") {
    if (event.textLanguage === "json" || event.textLanguage === "js") return event.textLanguage;
  }
  return "text";
}

/** Pick one fence language for all events shown on a line. */
function combinedLanguage(parts) {
  let language = "text";
  for (const part of parts) {
    if (part.language === "js") return "js";
    if (part.language === "json") language = "json";
  }
  return language;
}

function clampPosition(lines, line, character) {
  const safeLine = Math.max(0, Math.min(lines.length - 1, Math.trunc(Number(line) || 0)));
  const maxCharacter = lines[safeLine] ? lines[safeLine].length : 0;
  const safeCharacter = Math.max(0, Math.min(maxCharacter, Math.trunc(Number(character) || 0)));
  return { line: safeLine, character: safeCharacter };
}

function buildErrorRange(lines, event) {
  const start = clampPosition(lines, event.line, event.column);
  let end = clampPosition(lines, event.endLine ?? event.line, event.endColumn ?? (Number(event.column) || 0) + 1);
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

function buildInlayHint(doc, lineNumber, previewLine, detail, language) {
  return {
    position: { line: lineNumber, character: doc.lineLength(lineNumber) },
    label: previewLine,
    tooltip: { kind: "markdown", value: dialogMarkdown(previewLine, detail, language) },
    paddingLeft: true,
    paddingRight: false,
  };
}

function buildLine(doc, lineNumber, events, inlineHints) {
  const errors = [];
  const infoEvents = [];
  for (const event of events) {
    if (!event) continue;
    if (event.kind === "error") errors.push(event);
    else infoEvents.push(event);
  }

  // The inline preview is compact and deduplicated.
  const seen = new Set();
  const items = [];
  for (const event of infoEvents) {
    const preview = sanitizePreview(event.preview);
    if (!preview || seen.has(preview)) continue;
    seen.add(preview);
    items.push({ event, preview });
  }
  if (errors.length === 0 && items.length === 0) return null;

  const previewParts = [];
  if (errors.length > 0) previewParts.push(sanitizePreview(errors[0].preview) || "Error");
  const shown = items.slice(0, MAX_INLINE_ITEMS);
  for (const item of shown) previewParts.push(item.preview);
  if (items.length > shown.length) previewParts.push(`… (+${items.length - shown.length} more)`);
  const previewLine = previewParts.join("  │  ");

  // The dialog always has every event in full, even when the preview is capped.
  const detailParts = errors.map((error) => ({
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
  const message = diagnosticMessage(previewLine, detail, language);

  // Error lines stay diagnostics so they keep their red range and copy
  // action. Value-only lines become inlay hints for clients that request
  // them (Zed), because Zed only lets the pointer hover hints, not inline
  // diagnostic previews.
  const diagnostics = [];
  const hints = [];
  if (errors.length > 0) {
    diagnostics.push({
      range: buildErrorRange(doc.lines, errors[0]),
      severity: 1,
      source: "EasyLog",
      code: "easylog-error",
      message,
    });
  } else if (inlineHints) {
    hints.push(buildInlayHint(doc, lineNumber, previewLine, detail || previewLine, language));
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
    });
  }
  return { diagnostics, hints, detail: detail || previewLine };
}

/**
 * Turn the events collected for one run into inline output and the per-line
 * full detail used by dialogs. In default mode value output is published as
 * hint diagnostics (VS Code reads those); in inline-hint mode value output is
 * published as LSP inlay hints, whose label itself can be hovered.
 */
function buildDiagnostics(doc, run, inlineHints = false) {
  const diagnostics = [];
  const hints = [];
  const lineDetails = new Map();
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

module.exports = { buildDiagnostics };
