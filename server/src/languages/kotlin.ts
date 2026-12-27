import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Kotlin compiles and runs in the pinned kotlin-wasm package inside the worker. */
function createKotlinTransport(): RunnerTransport {
  return new WorkerTransport("kotlin");
}

/** Kotlin runtime family backed by the pinned `@live-codes/kotlin-wasm` package. */
export class KotlinLanguageAdapter implements LanguageAdapter {
  readonly id = "kotlin";
  readonly displayName = "Kotlin";
  readonly languageIds = ["kotlin"] as const;
  readonly extensions = [".kt"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createKotlinTransport);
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

export function createKotlinLanguageAdapter(): LanguageAdapter {
  return new KotlinLanguageAdapter();
}
