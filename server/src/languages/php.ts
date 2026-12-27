import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** PHP runs in the pinned php-wasm package inside the worker. */
function createPhpTransport(): RunnerTransport {
  return new WorkerTransport("php");
}

/** PHP runtime family backed by the pinned `php-wasm` package (PHP 8.4). */
export class PhpLanguageAdapter implements LanguageAdapter {
  readonly id = "php";
  readonly displayName = "PHP";
  readonly languageIds = ["php"] as const;
  readonly extensions = [".php"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createPhpTransport);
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

export function createPhpLanguageAdapter(): LanguageAdapter {
  return new PhpLanguageAdapter();
}
