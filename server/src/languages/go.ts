import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Go runs on the Yaegi interpreter in the pinned browserrun/go package. */
function createGoTransport(): RunnerTransport {
  return new WorkerTransport("go");
}

/** Go runtime family backed by the pinned `@browserrun/go` package. */
export class GoLanguageAdapter implements LanguageAdapter {
  readonly id = "go";
  readonly displayName = "Go";
  readonly languageIds = ["go"] as const;
  readonly extensions = [".go"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createGoTransport);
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

export function createGoLanguageAdapter(): LanguageAdapter {
  return new GoLanguageAdapter();
}
