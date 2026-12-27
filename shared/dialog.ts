export type DialogLanguage = "text" | "json" | "js" | "python" | "lua" | "c" | "cpp";

const CODE_LANGUAGES = new Set<DialogLanguage>(["text", "json", "js", "python", "lua", "c", "cpp"]);

// When events with different fence languages share a line, the richest
// language wins so the dialog still syntax-highlights meaningfully.
const LANGUAGE_PRIORITY: Record<DialogLanguage, number> = {
  text: 0,
  json: 1,
  python: 2,
  lua: 3,
  c: 4,
  cpp: 5,
  js: 6,
};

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
  return typeof language === "string" && CODE_LANGUAGES.has(language as DialogLanguage)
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

function inlineCode(text: string): string {
  const runs = text.match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(longest + 1);
  return fence.length === 1 ? `${fence}${text}${fence}` : `${fence} ${text} ${fence}`;
}

function normalizeHeaderType(dataType: unknown): string | null {
  if (typeof dataType !== "string") return null;
  const text = dataType.replace(/\s*\n\s*/g, " ").trim();
  return text.length > 0 ? text : null;
}

/** Merge unique `Object.prototype.toString` types for a line's dialog header. */
export function mergeDataTypes(...values: unknown[]): string | undefined {
  const types: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    for (const raw of value.split(" · ")) {
      const part = raw.trim();
      if (part && !types.includes(part)) types.push(part);
    }
  }
  return types.length > 0 ? types.join(" · ") : undefined;
}

/** Inlay hint dialog: header with the data type plus the full fenced block. */
export function dialogTooltipMarkdown(
  detail: string,
  language: unknown = "text",
  dataType?: unknown,
): string {
  const block = toMarkdownCodeBlock(detail, language);
  const type = normalizeHeaderType(dataType);
  return type ? `**EasyLog** · ${inlineCode(type)}\n\n${block}` : block;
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
  return LANGUAGE_PRIORITY[a] >= LANGUAGE_PRIORITY[b] ? a : b;
}

export function hoverMarkdown(
  line: number,
  detail: string,
  action: HoverAction | null | undefined,
  language: unknown = "text",
  dataType?: unknown,
): string {
  const type = normalizeHeaderType(dataType);
  const typePart = type ? ` · ${inlineCode(type)}` : "";
  const title = action
    ? `**EasyLog** · line ${line + 1}${typePart} · [${action.label}](${action.href})`
    : `**EasyLog** · line ${line + 1}${typePart}`;
  return `${title}\n\n${toMarkdownCodeBlock(detail, language)}`;
}
