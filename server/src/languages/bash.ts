import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Bash scripts run in the pinned bashkit-wasm package inside the worker. */
function createBashTransport(): RunnerTransport {
  return new WorkerTransport("bash");
}

/** Bash runtime family backed by the pinned `@everruns/bashkit-wasm` package. */
export class BashLanguageAdapter implements LanguageAdapter {
  readonly id = "bash";
  readonly displayName = "Bash";
  readonly languageIds = ["shellscript"] as const;
  readonly extensions = [".sh", ".bash"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createBashTransport);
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

export function createBashLanguageAdapter(): LanguageAdapter {
  return new BashLanguageAdapter();
}
