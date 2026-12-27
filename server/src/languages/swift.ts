import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Swift compiles and runs in the pinned swift-wasm package inside the worker. */
function createSwiftTransport(): RunnerTransport {
  return new WorkerTransport("swift");
}

/** Swift runtime family backed by the pinned `@live-codes/swift-wasm` package. */
export class SwiftLanguageAdapter implements LanguageAdapter {
  readonly id = "swift";
  readonly displayName = "Swift";
  readonly languageIds = ["swift"] as const;
  readonly extensions = [".swift"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createSwiftTransport);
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

export function createSwiftLanguageAdapter(): LanguageAdapter {
  return new SwiftLanguageAdapter();
}
