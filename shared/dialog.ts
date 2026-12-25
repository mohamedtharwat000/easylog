const CODE_LANGUAGES = new Set(["text", "json", "js"]);

export type DialogLanguage = "text" | "json" | "js";

export interface DiagnosticMarkup {
  kind: "markdown";
  value: string;
}

export interface ParsedDiagnosticMessage {
  preview: string;
  detail: string;
  language: DialogLanguage;
}

export interface HoverAction {
  label: string;
  href: string;
}

function normalizeLanguage(language: unknown): DialogLanguage {
  return typeof language === "string" && CODE_LANGUAGES.has(language)
    ? (language as DialogLanguage)
    : "text";
}

/** Fenced code block long enough to survive backticks in the output. */
export function toMarkdownCodeBlock(text: unknown, language: unknown = "text"): string {
  const runs = String(text).match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${normalizeLanguage(language)}\n${text}\n${fence}`;
}

/** Plain text of a diagnostic message (string or MarkupContent). */
export function messageText(message: unknown): string {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "value" in message) {
    const value = (message as { value?: unknown }).value;
    if (typeof value === "string") return value;
  }
  return "";
}

/**
 * Zed renders diagnostic messages and inlay hint tooltips as Markdown and
 * shows only the first line inline. The first line stays the compact preview;
 * the fenced block below it is the scrollable, syntax-highlighted dialog with
 * the full output.
 */
export function dialogMarkdown(
  preview: string,
  detail: string | null | undefined,
  language: unknown = "text",
): string {
  if (!detail) return preview;
  if (detail === preview && normalizeLanguage(language) === "text") return preview;
  return `${preview}\n\n${toMarkdownCodeBlock(detail, language)}`;
}

export function diagnosticMessage(
  preview: string,
  detail: string | null | undefined,
  language: unknown = "text",
): DiagnosticMarkup {
  return { kind: "markdown", value: dialogMarkdown(preview, detail, language) };
}

/** Split a diagnostic message back into its inline preview and full detail. */
export function parseDiagnosticMessage(message: unknown): ParsedDiagnosticMessage {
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
export function mergeLanguage(first: unknown, second: unknown): DialogLanguage {
  const a = normalizeLanguage(first);
  const b = normalizeLanguage(second);
  if (a === "js" || b === "js") return "js";
  if (a === "json" || b === "json") return "json";
  return "text";
}

export function hoverMarkdown(
  line: number,
  detail: string,
  action: HoverAction | null | undefined,
  language: unknown = "text",
): string {
  const title = action
    ? `**EasyLog** · line ${line + 1} · [${action.label}](${action.href})`
    : `**EasyLog** · line ${line + 1}`;
  return `${title}\n\n${toMarkdownCodeBlock(detail, language)}`;
}
