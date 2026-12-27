/**
 * Output caps shared by language backends that build events themselves
 * (C/C++, Lua). Mirrors the limits enforced by the JavaScript and Python
 * runners: 240-character previews, 50,000-character details, 40 events per
 * line, and 5,000 events per run.
 */

export interface RunnerEvent {
  kind: string;
  line: number;
  column: number;
  preview: string;
  text: string;
  endLine?: number;
  endColumn?: number;
  method?: string;
  name?: string;
  textLanguage?: string;
  dataType?: string;
}

export const MAX_EVENTS_PER_LINE = 40;
export const MAX_EVENTS_PER_RUN = 5000;
export const MAX_PREVIEW_LENGTH = 240;
export const MAX_EVENT_TEXT_LENGTH = 50_000;
const TRUNCATED_TEXT_SUFFIX = "\n… output truncated";

/** Collapse a value to one compact line for an inline preview. */
export function singleLinePreview(value: unknown, maxLength = MAX_PREVIEW_LENGTH): string {
  const text = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ⏎ ")
    .replace(/\t/g, "  ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/** Cap expanded detail text, keeping the truncation notice. */
export function capEventText(value: unknown, maxLength = MAX_EVENT_TEXT_LENGTH): string {
  const text = String(value ?? "");
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - TRUNCATED_TEXT_SUFFIX.length) + TRUNCATED_TEXT_SUFFIX;
}

function normalize(event: RunnerEvent): RunnerEvent {
  const line = Number.isFinite(event.line) ? Math.max(0, Math.trunc(event.line)) : 0;
  const column = Number.isFinite(event.column) ? Math.max(0, Math.trunc(event.column)) : 0;
  const preview = singleLinePreview(event.preview) || "(empty)";
  const normalized: RunnerEvent = {
    kind: event.kind || "log",
    line,
    column,
    preview,
    text: capEventText(event.text || ""),
  };
  if (event.endLine !== undefined) normalized.endLine = event.endLine;
  if (event.endColumn !== undefined) normalized.endColumn = event.endColumn;
  if (event.method !== undefined) normalized.method = event.method;
  if (event.name !== undefined) normalized.name = event.name;
  if (event.textLanguage !== undefined) normalized.textLanguage = event.textLanguage;
  if (event.dataType !== undefined) normalized.dataType = event.dataType;
  return normalized;
}

/**
 * Stateful event gate for a single run. Feed it raw events in execution order;
 * it returns the event(s) to forward (none once capped, plus one notice when
 * a cap is first reached).
 */
export class EventLimiter {
  private readonly lineCounts = new Map<number, number>();
  private readonly lineOverflow = new Set<number>();
  private total = 0;
  private totalOverflow = false;

  process(event: RunnerEvent): RunnerEvent[] {
    if (event.kind !== "info") {
      if (this.total >= MAX_EVENTS_PER_RUN) {
        if (this.totalOverflow) return [];
        this.totalOverflow = true;
        return [
          normalize({
            kind: "info",
            line: 0,
            column: 0,
            preview: "EasyLog: too much output — remaining output was suppressed",
            text: `EasyLog stopped recording output after ${MAX_EVENTS_PER_RUN} entries to keep the editor responsive. Remaining output was suppressed.`,
          }),
        ];
      }
      const line = Math.max(0, Math.trunc(event.line) || 0);
      const count = this.lineCounts.get(line) || 0;
      if (count >= MAX_EVENTS_PER_LINE) {
        if (this.lineOverflow.has(line)) return [];
        this.lineOverflow.add(line);
        this.total += 1;
        return [
          normalize({
            kind: "info",
            line,
            column: Math.max(0, Math.trunc(event.column) || 0),
            preview: "… more output on this line was suppressed",
            text: `Only the first ${MAX_EVENTS_PER_LINE} outputs on a line are shown. Remaining output on this line was suppressed.`,
          }),
        ];
      }
      this.lineCounts.set(line, count + 1);
      this.total += 1;
    }
    return [normalize(event)];
  }
}
