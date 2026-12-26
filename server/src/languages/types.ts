import type { RunnerClient, RunnerDocument, RunnerHost } from "../runner-client";

/** Snapshot used by language-specific skip rules. The size limit is enforced by the server. */
export interface LanguageDocumentInfo {
  filename: string;
  languageId: string;
  text: string;
}

/** Language-neutral run request before adapters map it onto a runner protocol. */
export interface LanguageRunRequest {
  id: number;
  code: string;
  filename: string;
  showValues: boolean;
  timeoutMs: number;
}

/**
 * A language adapter is the single seam between the language server and a
 * runtime family. The server depends only on this interface; JavaScript/
 * TypeScript and Python provide implementations and are injected through a
 * LanguageRegistry at the composition root.
 */
export interface LanguageAdapter {
  /** Stable runtime family id. */
  readonly id: string;
  readonly displayName: string;
  /** LSP language ids handled by this adapter. */
  readonly languageIds: readonly string[];
  /** File extensions handled by this adapter. */
  readonly extensions: readonly string[];
  /** Language-specific reason not to evaluate a document, or null. */
  skipReason(doc: LanguageDocumentInfo): string | null;
  /** Create the per-document runner client wired to this adapter's transport. */
  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient;
  /** Build the runner protocol message for one run. */
  createRunMessage(request: LanguageRunRequest): Record<string, unknown>;
}
