import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Rust is interpreted by Miri from the pinned wasm-rustc package in the worker. */
function createRustTransport(): RunnerTransport {
  return new WorkerTransport("rust");
}

/** Rust runtime family backed by the pinned `@live-codes/wasm-rustc` package. */
export class RustLanguageAdapter implements LanguageAdapter {
  readonly id = "rust";
  readonly displayName = "Rust";
  readonly languageIds = ["rust"] as const;
  readonly extensions = [".rs"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createRustTransport);
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    return {
      id: request.id,
      code: request.code,
      filename: request.filename,
      showValues: request.showValues,
      timeoutMs: request.timeoutMs,
      asyncTimeoutMs: request.timeoutMs,
    };
  }
}

export function createRustLanguageAdapter(): LanguageAdapter {
  return new RustLanguageAdapter();
}
