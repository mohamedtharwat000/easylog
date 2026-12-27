import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Java compiles and runs in the pinned java-wasm package inside the worker. */
function createJavaTransport(): RunnerTransport {
  return new WorkerTransport("java");
}

/** Java runtime family backed by the pinned `@live-codes/java-wasm` package. */
export class JavaLanguageAdapter implements LanguageAdapter {
  readonly id = "java";
  readonly displayName = "Java";
  readonly languageIds = ["java"] as const;
  readonly extensions = [".java"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createJavaTransport);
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

export function createJavaLanguageAdapter(): LanguageAdapter {
  return new JavaLanguageAdapter();
}
