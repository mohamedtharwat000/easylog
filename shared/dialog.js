"use strict";

/** Fenced code block long enough to survive backticks in the output. */
function toMarkdownCodeBlock(text) {
  const runs = String(text).match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** Plain text of a diagnostic message (string or MarkupContent). */
function messageText(message) {
  if (typeof message === "string") return message;
  return message && typeof message.value === "string" ? message.value : "";
}

/**
 * Zed renders diagnostic messages as Markdown and shows only the first line
 * inline. The first line stays the compact preview; the fenced block below it
 * is the scrollable dialog with the full output.
 */
function diagnosticMessage(preview, detail) {
  if (!detail || detail === preview) return { kind: "markdown", value: preview };
  return { kind: "markdown", value: `${preview}\n\n${toMarkdownCodeBlock(detail)}` };
}

/** Split a diagnostic message back into its inline preview and full detail. */
function parseDiagnosticMessage(message) {
  const text = messageText(message);
  const newline = text.indexOf("\n");
  if (newline === -1) {
    const preview = text.trim();
    return { preview, detail: preview };
  }
  const preview = text.slice(0, newline).trim();
  const body = text.slice(newline + 1).trim();
  const match = /^(`{3,})text\n([\s\S]*)\n\1$/.exec(body);
  return { preview, detail: match ? match[2] : preview };
}

function hoverMarkdown(line, detail, action) {
  const title = action
    ? `**EasyLog** · line ${line + 1} · [${action.label}](${action.href})`
    : `**EasyLog** · line ${line + 1}`;
  return `${title}\n\n${toMarkdownCodeBlock(detail)}`;
}

module.exports = {
  diagnosticMessage,
  hoverMarkdown,
  messageText,
  parseDiagnosticMessage,
  toMarkdownCodeBlock,
};
