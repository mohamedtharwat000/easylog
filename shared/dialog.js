"use strict";

const CODE_LANGUAGES = new Set(["text", "json", "js"]);

function normalizeLanguage(language) {
  return typeof language === "string" && CODE_LANGUAGES.has(language) ? language : "text";
}

/** Fenced code block long enough to survive backticks in the output. */
function toMarkdownCodeBlock(text, language = "text") {
  const runs = String(text).match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${normalizeLanguage(language)}\n${text}\n${fence}`;
}

/** Plain text of a diagnostic message (string or MarkupContent). */
function messageText(message) {
  if (typeof message === "string") return message;
  return message && typeof message.value === "string" ? message.value : "";
}

/**
 * Zed renders diagnostic messages and inlay hint tooltips as Markdown and
 * shows only the first line inline. The first line stays the compact preview;
 * the fenced block below it is the scrollable, syntax-highlighted dialog with
 * the full output.
 */
function dialogMarkdown(preview, detail, language = "text") {
  if (!detail) return preview;
  if (detail === preview && normalizeLanguage(language) === "text") return preview;
  return `${preview}\n\n${toMarkdownCodeBlock(detail, language)}`;
}

function diagnosticMessage(preview, detail, language = "text") {
  return { kind: "markdown", value: dialogMarkdown(preview, detail, language) };
}

/** Split a diagnostic message back into its inline preview and full detail. */
function parseDiagnosticMessage(message) {
  const text = messageText(message);
  const newline = text.indexOf("\n");
  if (newline === -1) {
    const preview = text.trim();
    return { preview, detail: preview, language: "text" };
  }
  const preview = text.slice(0, newline).trim();
  const body = text.slice(newline + 1).trim();
  const match = /^(`{3,})([A-Za-z0-9_-]*)\n([\s\S]*)\n\1$/.exec(body);
  return {
    preview,
    detail: match ? match[3] : preview,
    language: match ? normalizeLanguage(match[2]) : "text",
  };
}

/** Combine the fence language of two diagnostics merged onto the same line. */
function mergeLanguage(first, second) {
  const a = normalizeLanguage(first);
  const b = normalizeLanguage(second);
  if (a === "js" || b === "js") return "js";
  if (a === "json" || b === "json") return "json";
  return "text";
}

function hoverMarkdown(line, detail, action, language = "text") {
  const title = action
    ? `**EasyLog** · line ${line + 1} · [${action.label}](${action.href})`
    : `**EasyLog** · line ${line + 1}`;
  return `${title}\n\n${toMarkdownCodeBlock(detail, language)}`;
}

module.exports = {
  diagnosticMessage,
  dialogMarkdown,
  hoverMarkdown,
  mergeLanguage,
  messageText,
  parseDiagnosticMessage,
  toMarkdownCodeBlock,
};
